import type { AlreadyCollected, HandoverInput, HandoverResult, NotReady, PartStatus, ScanInput } from "@agri/api";
import { Hono } from "hono";
import { requires } from "../auth";
import { Failure } from "../errors";
import { page, readBody, requireKey, type Env, type View } from "../request";
import {
  findBuyer,
  findDelivery,
  findSale,
  move,
  partKg,
  requireStatus,
  sum,
  type State,
  type StoredDelivery,
  type StoredHandover,
  type StoredOrder,
  type StoredPart,
} from "../state";
import { handoverOf, handoverResult, handoverView, pickupRows, pickupSummary } from "../views/pickup";
import { pointRef } from "../views/sales";
import { requireFinal } from "./sales";

/** The last time staff handed over one of these parts. */
const lastHandover = (state: State, parts: StoredPart[]): StoredHandover | undefined =>
  parts.flatMap((part) => handoverOf(state, part) ?? []).sort((a, b) => b.at - a.at)[0];

function alreadyCollected(state: State, order: StoredOrder, parts: StoredPart[]): Failure {
  const details: AlreadyCollected = {
    ...handoverResult(lastHandover(state, parts)!),
    buyerName: findBuyer(state, order.buyerId).name,
  };
  return new Failure("ALREADY_COLLECTED", details);
}

/** Why there is nothing to hand over (SRS 8.5). */
function refusal(state: State, order: StoredOrder): Failure {
  const has = (status: PartStatus) => order.parts.some((part) => part.status === status);
  // What is still to come counts most, then what nobody collected. "Already used" is only right when nothing is left.
  if (has("paid")) {
    const last = lastHandover(state, order.parts);
    return new Failure("NOT_READY", last && ({ earlier: handoverResult(last) } satisfies NotReady));
  }
  if (has("not_collected")) return new Failure("PICKUP_FINISHED");
  return alreadyCollected(state, order, order.parts);
}

/** What to hand over now, or the reason there is nothing. */
function openHandover(view: View, order: StoredOrder) {
  if (!order.parts.some(({ status }) => status === "ready_for_pickup")) throw refusal(view.state, order);
  return handoverView(view, order);
}

/** A22. Also for the demo panel (MOCK-6). Staff take every ready part, so the ones on their screen must be what is ready now. */
export function handOver(view: View, order: StoredOrder, { partIds, by, key }: HandoverInput & { by: string; key: string }): HandoverResult {
  const { state } = view;
  // The same key gives the same answer, and nothing happens again.
  const repeated = state.handovers.find((one) => one.orderNumber === order.number && one.key === key);
  if (repeated) return handoverResult(repeated);

  const parts = order.parts.filter(({ id }) => partIds.includes(id));
  const collected = parts.filter(({ status }) => status === "collected");
  if (collected.length > 0) throw alreadyCollected(state, order, collected);
  const current = openHandover(view, order);
  const isSame = current.parts.length === partIds.length && current.parts.every(({ id }) => partIds.includes(id));
  if (!isSame) throw new Failure("PARTS_CHANGED", current);

  const count = state.handovers.filter(({ orderNumber }) => orderNumber === order.number).length;
  const handover: StoredHandover = {
    id: `ho_${order.number}_${count + 1}`,
    orderNumber: order.number,
    packs: sum(parts, partKg),
    at: state.clock.now(),
    by,
    key,
  };
  state.handovers.push(handover);
  for (const part of parts) {
    move("part", part, "collected");
    part.handoverId = handover.id;
  }
  return handoverResult(handover);
}

/**
 * For staff, an order that is not paid does not exist. One for another point says only which point, and nothing about the
 * order. 409, because the person may work here.
 */
function findPaidOrder(view: View, pointId: string, notFound: "NOT_FOUND" | "CODE_NOT_FOUND", isIt: (order: StoredOrder) => boolean) {
  const order = view.state.orders.find((one) => one.paidAt !== null && isIt(one));
  if (!order) throw new Failure(notFound);
  if (order.pointId !== pointId) throw new Failure("WRONG_POINT", { point: pointRef(view, order.pointId) }, 409);
  return order;
}

/** A delivery is made when the total is final. Before that, the sale has the wrong status, and nothing is missing. */
function findReadyDelivery(state: State, saleNumber: string, pointId: string): StoredDelivery {
  requireFinal(findSale(state, saleNumber));
  const delivery = findDelivery(state, saleNumber, pointId);
  requireStatus(delivery, "ready_for_pickup");
  return delivery;
}

export const pickup = new Hono<Env>()
  // A19
  .get("/deliveries/:saleNumber/:pointId/orders", requires("DELIVERY.HANDOVER", { point: true }), (c) => {
    const { saleNumber, pointId } = c.req.param();
    const search = c.req.query("search")?.trim().toLowerCase() ?? "";
    const all = pickupRows(c.var, findReadyDelivery(c.var.state, saleNumber, pointId));
    const some = all.filter(({ orderNumber, buyerName }) => `${orderNumber} ${buyerName}`.toLowerCase().includes(search));
    const { rows, nextCursor } = page(c, some, ({ orderNumber }) => Number(orderNumber));
    return c.json({ orders: rows, nextCursor });
  })
  // A20
  .post("/points/:pointId/scan", requires("DELIVERY.HANDOVER", { point: true }), async (c) => {
    const { token } = await readBody<ScanInput>(c, ["token"]);
    const order = findPaidOrder(c.var, c.req.param("pointId"), "CODE_NOT_FOUND", ({ pickupToken }) => pickupToken === token);
    return c.json(openHandover(c.var, order));
  })
  // A21
  .get("/points/:pointId/orders/:orderNumber/handover", requires("DELIVERY.HANDOVER", { point: true }), (c) => {
    const { pointId, orderNumber } = c.req.param();
    return c.json(openHandover(c.var, findPaidOrder(c.var, pointId, "NOT_FOUND", ({ number }) => number === orderNumber)));
  })
  // A22
  .post("/points/:pointId/orders/:orderNumber/handover", requires("DELIVERY.HANDOVER", { point: true }), async (c) => {
    const { pointId, orderNumber } = c.req.param();
    const key = requireKey(c);
    const { partIds } = await readBody<HandoverInput>(c, ["partIds"]);
    const isList = Array.isArray(partIds) && partIds.length > 0 && new Set(partIds).size === partIds.length;
    if (!isList) throw new Failure("INVALID_INPUT", { fields: ["partIds"] });
    const order = findPaidOrder(c.var, pointId, "NOT_FOUND", ({ number }) => number === orderNumber);
    return c.json(handOver(c.var, order, { partIds, by: c.var.staff.name, key }));
  })
  // A23
  .get("/deliveries/:saleNumber/:pointId/summary", requires("DELIVERY.HANDOVER", { point: true }), (c) => {
    const { saleNumber, pointId } = c.req.param();
    return c.json(pickupSummary(c.var, findReadyDelivery(c.var.state, saleNumber, pointId)));
  });
