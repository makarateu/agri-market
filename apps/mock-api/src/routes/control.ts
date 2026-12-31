import type { BuyerSale, DropoffPoint, IsoTime, Kg, Riel } from "@agri/api";
import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import { isoTime } from "../clock";
import { Failure, isErrorCode } from "../errors";
import { confirmPayment, endHold, isWaiting, orderKg } from "../payments";
import { SCENARIOS, type Scenario } from "../fixtures";
import { itemName, readBody, type View } from "../request";
import { photoUrl } from "../photos";
import { getSession, resetSession, type PlannedFailure } from "../sessions";
import {
  findBuyer,
  findOrder,
  findPoint,
  findSale,
  leftKg,
  partAmount,
  partKg,
  requireStatus,
  sum,
  type State,
  type StoredMessage,
  type StoredOrder,
  type StoredSale,
} from "../state";
import { buyerOrder, buyerSale, dropoffPoint } from "../views/buyer";
import { arrive } from "./deliveries";
import { handOver } from "./pickup";
import { catchUp, closeSale } from "./sales";

// Test controls. They are never in a production build of an app, see "Test controls" in the README.
// The last part is for the demo of the buyer app: what Telegram would show, and a panel that plays the staff side.

export const COOKIE = "mock-session";
const MAX_DELAY = 60_000;
/** Whose messages the demo shows. The buyer app always signs in as Dara there. */
const DEMO_BUYER = "dara";
const CAMBODIA = 7 * 60 * 60_000;
/** The requests that /__mock/next can fail. A path without its start, or with a "?", would never match one. */
const API_PATH = /^\/api\/v1\/(staff|buyer)\/[^?#]+$/;
const METHODS: unknown[] = ["GET", "POST", "PATCH", "DELETE"];

const isApiPath = (value: unknown): value is string => typeof value === "string" && API_PATH.test(value);
const isMethod = (value: unknown): value is string => METHODS.includes(value);
const isScenario = (value: string): value is Scenario => Object.hasOwn(SCENARIOS, value);

// ---------- For the demo ----------

/** A message from the bot. Only for Ready and Paid (PRD BUY-8). */
export type BotMessage = {
  /** Never the same for two messages. */
  id: string;
  at: IsoTime;
  orderNumber: string;
  buyerName: string;
  /** What was paid. In Ready, for the goods of this sale. */
  amount: Riel;
  kg: Kg;
} & (
  | {
      type: "ready";
      saleNumber: string;
      saleName: string;
      dropoffPoint: DropoffPoint;
      lines: { name: string; photoUrl: string | null; kg: Kg }[];
    }
  | { type: "paid" }
);

/** The same as c.var on an API request, which these addresses do not have. */
function viewOf(c: Context): View {
  const { state } = getSession(getCookie(c, COOKIE) ?? "");
  const locale = /^\s*en\b/i.test(c.req.header("Accept-Language") ?? "") ? "en" : "km";
  catchUp(state);
  return { state, text: (value) => value[locale] };
}

function botMessage(view: View, { key, type, orderNumber, buyerId, at }: StoredMessage): BotMessage {
  const { state, text } = view;
  const order = findOrder(state, orderNumber);
  const id = key.slice(type.length + 1);
  const about = { id: key, at: isoTime(at), orderNumber, buyerName: findBuyer(state, buyerId).name };
  if (type === "paid") {
    return { ...about, type, amount: sum(order.parts, partAmount), kg: orderKg(order) };
  }
  const part = order.parts.find((one) => one.id === id)!;
  const sale = findSale(state, part.saleNumber);
  return {
    ...about,
    type,
    saleNumber: sale.number,
    saleName: text(sale.name),
    dropoffPoint: dropoffPoint(view, findPoint(state, order.pointId)),
    amount: partAmount(part),
    kg: partKg(part),
    lines: part.lines.map(({ saleItemId, kg }) => {
      const { name, photoKey } = sale.items.find((item) => item.id === saleItemId)!;
      return { name: itemName(view, name), photoUrl: photoUrl(photoKey), kg };
    }),
  };
}

/** The time in Cambodia, such as "15:00". */
const localTime = (ms: number) => isoTime(ms + CAMBODIA).slice(11, 16);

/** The person who would press the button at this drop-off point. */
const staffAt = (state: State, pointId: string) =>
  Object.values(state.staff).find(({ pointIds }) => pointIds.includes(pointId))?.name ?? "Demo";

/** Another buyer pays for everything that is left, so the kg, the orders and the packs still add up. */
function sellOut(state: State, sale: StoredSale, saleItemId: string): void {
  const item = sale.items.find(({ id }) => id === saleItemId)!;
  const buyer = state.buyers.find(({ id }) => id !== DEMO_BUYER)!;
  const number = String(state.next.order++).padStart(4, "0");
  state.orders.push({
    number,
    buyerId: buyer.id,
    pointId: state.points[0].id,
    phone: buyer.phone ?? "",
    placedAt: state.clock.now(),
    paidAt: state.clock.now(),
    expiresAt: state.clock.now(),
    needsHelp: false,
    pickupToken: `mock-pickup-${number}`,
    key: null,
    parts: [
      {
        id: `op_${number}_${sale.number.slice(3)}`,
        saleNumber: sale.number,
        status: "paid",
        lines: [{ saleItemId, kg: leftKg(item), pricePerKg: item.pricePerKg }],
        readyAt: null,
        handoverId: null,
      },
    ],
  });
  item.orderedKg += leftKg(item);
}

function checkoutPage(order: StoredOrder): string {
  const amount = `${sum(order.parts, partAmount).toLocaleString("en-US")} ៛`;
  const body = isWaiting(order)
    ? `<p>Order ${order.number}</p><p class="amount">${amount}</p><form method="post"><button>Pay</button></form>`
    : `<p class="amount">${order.paidAt === null ? "The time is over" : "Paid"}</p><p>Go back to the app.</p>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Test payment</title>
<style>body{font:18px/1.5 sans-serif;max-width:20rem;margin:3rem auto;padding:0 1rem;text-align:center}
.amount{font-size:2rem;font-weight:700}.test{color:#b00020}button{font:inherit;padding:.8rem 2rem;width:100%}</style>
<h1>Test payment</h1><p class="test">This is a test. No money moves.</p>${body}</html>`;
}

export const control = new Hono()
  /** Says what is loaded. The browser tests also use it to see that the server has started. */
  .get("/", (c) => {
    const { scenario, state } = getSession(getCookie(c, COOKIE) ?? "");
    return c.json({ scenario, time: isoTime(state.clock.now()) });
  })
  .post("/reset", async (c) => {
    const { scenario } = await readBody<{ scenario: string }>(c, ["scenario"]);
    if (!isScenario(scenario)) throw new Failure("INVALID_INPUT", { fields: ["scenario"], scenarios: Object.keys(SCENARIOS) });
    const { state } = resetSession(getCookie(c, COOKIE) ?? "", scenario);
    return c.json({ scenario, time: isoTime(state.clock.now()) });
  })
  .post("/next", async (c) => {
    const { status, code, details, path, method } = await readBody<Record<keyof PlannedFailure, unknown> & { status: number }>(c, ["status"]);
    if (!Number.isInteger(status) || status < 400 || status > 599) throw new Failure("INVALID_INPUT", { fields: ["status"] });
    // Without a code it looks like a broken proxy, which the client calls UNKNOWN.
    if (code !== undefined && !isErrorCode(code)) throw new Failure("INVALID_INPUT", { fields: ["code"] });
    if (path !== undefined && !isApiPath(path)) throw new Failure("INVALID_INPUT", { fields: ["path"] });
    if (method !== undefined && !isMethod(method)) throw new Failure("INVALID_INPUT", { fields: ["method"] });
    getSession(getCookie(c, COOKIE) ?? "").fail = { status, code, details, path, method };
    return c.body(null, 204);
  })
  .post("/delay", async (c) => {
    const { ms } = await readBody<{ ms: number }>(c, ["ms"]);
    if (!(ms >= 0 && ms <= MAX_DELAY)) throw new Failure("INVALID_INPUT", { fields: ["ms"] });
    getSession(getCookie(c, COOKIE) ?? "").delay = ms;
    return c.body(null, 204);
  })
  /** The posts in the channel, newest first. A closed sale keeps its post, with isOpen false. */
  .get("/channel", (c) => {
    const view = viewOf(c);
    const posted = view.state.sales.filter(({ channelPost }) => channelPost === "sent");
    const posts: BuyerSale[] = posted.sort((a, b) => b.number.localeCompare(a.number)).map((sale) => buyerSale(view, sale));
    return c.json(posts);
  })
  /** The messages in one buyer's chat with the bot, oldest first. "?buyer=mealea" shows another buyer's. */
  .get("/bot", (c) => {
    const view = viewOf(c);
    const buyer = findBuyer(view.state, c.req.query("buyer") ?? DEMO_BUYER);
    const messages: BotMessage[] = view.state.messages
      // A message that failed never reached the chat.
      .filter(({ buyerId, failed }) => buyerId === buyer.id && !failed)
      .sort((a, b) => a.at - b.at)
      .map((message) => botMessage(view, message));
    return c.json(messages);
  })
  /** Closes the sale now. The closing time becomes now too, or a closed sale would still count down. */
  .post("/close-sale", async (c) => {
    const { saleNumber } = await readBody<{ saleNumber: string }>(c, ["saleNumber"]);
    const view = viewOf(c);
    const sale = findSale(view.state, saleNumber);
    requireStatus(sale, "open");
    sale.closingTime = localTime(view.state.clock.now());
    closeSale(view.state, sale);
    return c.json(buyerSale(view, sale));
  })
  /** Telegram did not take the post of this sale. For the warning on the screen of an open sale. */
  .post("/fail-post", async (c) => {
    const { saleNumber } = await readBody<{ saleNumber: string }>(c, ["saleNumber"]);
    const sale = findSale(viewOf(c).state, saleNumber);
    // A draft has no post yet.
    requireStatus(sale, "open", "closed", "completed");
    sale.channelPost = "failed";
    return c.body(null, 204);
  })
  /** Without a saleItemId it takes the first item that has something left. The answer says which one. */
  .post("/sell-out", async (c) => {
    const { saleNumber, saleItemId } = await readBody<{ saleNumber: string; saleItemId?: string }>(c, ["saleNumber"]);
    const view = viewOf(c);
    const sale = findSale(view.state, saleNumber);
    requireStatus(sale, "open");
    if (saleItemId !== undefined && !sale.items.some(({ id }) => id === saleItemId)) {
      throw new Failure("INVALID_INPUT", { fields: ["saleItemId"] });
    }
    const item = sale.items.find((one) => (saleItemId ?? one.id) === one.id && leftKg(one) > 0);
    // Nothing is left to sell out.
    if (!item) return c.json(null);
    sellOut(view.state, sale, item.id);
    return c.json({ saleItemId: item.id, name: itemName(view, item.name) });
  })
  /** Presses Arrived with every pack there, at one drop-off point or at every one that still waits. */
  .post("/arrive", async (c) => {
    const { saleNumber, pointId } = await readBody<{ saleNumber: string; pointId?: string }>(c, ["saleNumber"]);
    const { state } = viewOf(c);
    const sale = findSale(state, saleNumber);
    // Before it closes there is nothing to deliver.
    requireStatus(sale, "closed");
    if (pointId !== undefined) findPoint(state, pointId);
    const waiting = state.deliveries.filter(
      (one) => one.saleNumber === saleNumber && (pointId ?? one.pointId) === one.pointId && one.status === "waiting_goods",
    );
    const results = waiting.map((delivery) => arrive(state, delivery, delivery.expectedPacks, staffAt(state, delivery.pointId)));
    return c.json({ buyersNotified: sum(results, ({ buyersNotified }) => buyersNotified) });
  })
  /** The payment arrives. After the time is over it is a late payment, which needs help when the goods are gone. */
  .post("/pay", async (c) => {
    const { orderNumber } = await readBody<{ orderNumber: string }>(c, ["orderNumber"]);
    const view = viewOf(c);
    const order = findOrder(view.state, orderNumber);
    requireStatus(order.parts[0], "awaiting_payment", "expired");
    confirmPayment(view.state, order);
    return c.json({ ...buyerOrder(view, order), needsHelp: order.needsHelp });
  })
  /** The 10 minutes are over. */
  .post("/expire", async (c) => {
    const { orderNumber } = await readBody<{ orderNumber: string }>(c, ["orderNumber"]);
    const view = viewOf(c);
    const order = findOrder(view.state, orderNumber);
    requireStatus(order.parts[0], "awaiting_payment");
    endHold(view.state, order);
    return c.json(buyerOrder(view, order));
  })
  /** Hands over everything in the order that is ready. */
  .post("/hand-over", async (c) => {
    const { orderNumber } = await readBody<{ orderNumber: string }>(c, ["orderNumber"]);
    const view = viewOf(c);
    const order = findOrder(view.state, orderNumber);
    const partIds = order.parts.filter(({ status }) => status === "ready_for_pickup").map(({ id }) => id);
    return c.json(handOver(view, order, { partIds, by: staffAt(view.state, order.pointId), key: crypto.randomUUID() }));
  })
  /** Where payment.checkoutUrl goes: a page that looks like nothing of a real bank. */
  .get("/checkout/:number", (c) => {
    const view = viewOf(c);
    return c.html(checkoutPage(findOrder(view.state, c.req.param("number"))));
  })
  .post("/checkout/:number", (c) => {
    const { state } = viewOf(c);
    const order = findOrder(state, c.req.param("number"));
    if (isWaiting(order)) confirmPayment(state, order);
    return c.redirect(c.req.path, 303);
  });
