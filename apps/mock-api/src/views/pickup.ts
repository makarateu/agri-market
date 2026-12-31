import type { Handover, HandoverPart, HandoverResult, PickupRow, PickupSummary } from "@agri/api";
import { isoTime } from "../clock";
import { itemName, type View } from "../request";
import {
  findBuyer,
  findSale,
  partKg,
  partsOfSale,
  sum,
  type State,
  type StoredDelivery,
  type StoredHandover,
  type StoredOrder,
  type StoredPart,
} from "../state";

export const handoverOf = (state: State, part: StoredPart) => state.handovers.find(({ id }) => id === part.handoverId);

export const handoverResult = ({ orderNumber, packs, at, by }: StoredHandover): HandoverResult => ({
  orderNumber,
  packs,
  collectedAt: isoTime(at),
  collectedBy: by,
});

/** Orders still to collect first, by number. Then the others, last handed over first. */
export function pickupRows({ state }: View, { saleNumber, pointId }: StoredDelivery): PickupRow[] {
  const failed = new Set(state.messages.filter((message) => message.failed).map(({ key }) => key));
  return partsOfSale(state, saleNumber, pointId)
    .map(({ order, part }) => ({ order, part, handover: handoverOf(state, part) }))
    .sort((a, b) => {
      const waiting = Number(b.part.status === "ready_for_pickup") - Number(a.part.status === "ready_for_pickup");
      const newest = (b.handover?.at ?? 0) - (a.handover?.at ?? 0);
      return waiting || newest || a.order.number.localeCompare(b.order.number);
    })
    .map(({ order, part, handover }) => {
      // Once the goods are handed over, nobody needs to call.
      const messageFailed = part.status === "ready_for_pickup" && failed.has(`ready:${part.id}`);
      return {
        orderNumber: order.number,
        buyerName: findBuyer(state, order.buyerId).name,
        packs: partKg(part),
        status: part.status,
        collectedAt: handover ? isoTime(handover.at) : null,
        messageFailed,
        phone: messageFailed ? order.phone : null,
      };
    });
}

function handoverPart(view: View, part: StoredPart): HandoverPart {
  const { state, text } = view;
  const sale = findSale(state, part.saleNumber);
  return {
    id: part.id,
    saleNumber: sale.number,
    saleName: text(sale.name),
    status: part.status,
    packs: partKg(part),
    lines: part.lines.map(({ saleItemId, kg }) => {
      const { name } = sale.items.find(({ id }) => id === saleItemId)!;
      return { name: itemName(view, name), kg };
    }),
  };
}

/** The packs count only the parts that are ready. */
export function handoverView(view: View, order: StoredOrder): Handover {
  const ready = order.parts.filter((part) => part.status === "ready_for_pickup");
  const later = order.parts.filter((part) => part.status === "paid");
  return {
    orderNumber: order.number,
    buyerName: findBuyer(view.state, order.buyerId).name,
    paidAt: isoTime(order.paidAt!),
    packs: sum(ready, partKg),
    parts: ready.map((part) => handoverPart(view, part)),
    laterParts: later.map((part) => handoverPart(view, part)),
  };
}

export function pickupSummary({ state }: View, { saleNumber, pointId }: StoredDelivery): PickupSummary {
  const parts = partsOfSale(state, saleNumber, pointId);
  return {
    ordersCollected: parts.filter(({ part }) => part.status === "collected").length,
    ordersLeft: parts
      .filter(({ part }) => part.status === "ready_for_pickup")
      .map(({ order, part }) => ({
        orderNumber: order.number,
        buyerName: findBuyer(state, order.buyerId).name,
        phone: order.phone,
        packs: partKg(part),
      })),
  };
}
