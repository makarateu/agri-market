// @vitest-environment happy-dom
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement as h, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiError, BuyerOrder, BuyerSale, PlaceOrderInput } from "@agri/api";
import { AccessProvider } from "@/access";
import { ordersQuery, usePlaceOrder } from "./orders";
import { openSalesQuery } from "./sales";
import { startSession } from "./session";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const KEYS = "agri-order-keys";

const item = (id: string, name: string, pricePerKg: number) => ({ id, name, pricePerKg, photoUrl: null, offeredKg: 99, leftKg: 99 });
const sale = (number: string, ...items: BuyerSale["items"]): BuyerSale =>
  ({ number, name: number, province: "", sellingDate: "2026-12-28", pickupDate: "2026-12-29", closesAt: "2026-12-28T08:00:00Z", isOpen: true, items });
const SALES = [
  sale("SO-0031", item("si_1", "Morning glory", 3000), item("si_2", "Long beans", 4500)),
  sale("SO-0032", item("si_7", "Cucumber", 2600), item("si_8", "Pumpkin", 2100)),
];

type Goods = Record<string, number>;
/** What the buyer sends, from the kg of each item. */
function order(goods: Goods, dropoffPointId = "sen_sok", phone = "012 345 678"): PlaceOrderInput {
  const sales = SALES.map(({ number, items }) => ({
    saleNumber: number,
    items: items.filter(({ id }) => goods[id]).map(({ id }) => ({ saleItemId: id, kg: goods[id] })),
  }));
  return { dropoffPointId, phone, sales: sales.filter(({ items }) => items.length > 0) };
}
const basket = order({ si_1: 2, si_7: 1 });

// ---------- A server that follows SRS 8.2: the key alone decides ----------

interface Made { number: string; buyer: string; key: string; input: PlaceOrderInput; at: number }
let made: Made[];
/** What the network does with POST /orders. The server does its work in `reach`. */
let network: (reach: () => Response) => Response | Promise<Response>;
/** Everything else, such as a sale or the list of orders. */
let others: (answer: () => Response) => Response;
let keys: (string | null)[];

const failure = (status: number, code: string) => Response.json({ code, message: "", requestId: "1" }, { status });
const serverTime = () => Date.now(); // eslint-disable-line no-restricted-properties -- this is the server

function toOrder({ number, input, at }: Made): BuyerOrder {
  return {
    number, status: "awaiting_payment", dropoffPoint: { id: input.dropoffPointId, name: "", address: "", hours: "", mapUrl: null },
    phone: input.phone.replace(/^0/, "+855").replace(/ /g, ""), placedAt: new Date(at).toISOString(), totalKg: 0, totalAmount: 0, readyKg: 0, paidAt: null,
    payment: { status: "waiting", amount: 0, checkoutUrl: null, expiresAt: new Date(at + 10 * MINUTE).toISOString() },
    parts: input.sales.map(({ saleNumber, items }) => ({
      saleNumber, saleName: "", pickupDate: "2026-12-29", status: "awaiting_payment", amount: 0, totalKg: 0, readyAt: null, collectedAt: null,
      lines: items.map(({ saleItemId, kg }) => {
        const { name, pricePerKg } = SALES.flatMap(({ items }) => items).find(({ id }) => id === saleItemId)!;
        return { saleItemId, name, photoUrl: null, kg, pricePerKg, amount: kg * pricePerKg };
      }),
    })),
  };
}

function answer(call: string, init: RequestInit): Response {
  const headers = new Headers(init.headers);
  const buyer = headers.get("Authorization")?.replace("Bearer ", "") ?? "";
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  if (call === "POST /session") {
    const name = body.initData.replace("mock:", "");
    return Response.json({ token: name, expiresAt: "2026-12-29T08:00:00Z", buyer: { name, username: null, phone: null, defaultPointId: null, locale: "km", canMessage: true } });
  }
  if (call === "GET /sales") return Response.json({ sales: SALES });
  if (call.startsWith("GET /sales/")) return Response.json(SALES.find(({ number }) => call.endsWith(number)));
  if (call === "GET /orders") return Response.json({ orders: made.filter((one) => one.buyer === buyer).map(toOrder).reverse(), nextCursor: null });
  const key = headers.get("Idempotency-Key")!;
  let one = made.find((one) => one.buyer === buyer && one.key === key);
  if (!one) {
    if ((body as PlaceOrderInput).sales.some(({ items }) => items.some(({ kg }) => kg > 99))) return failure(409, "BASKET_CHANGED");
    one = { number: String(201 + made.length).padStart(4, "0"), buyer, key, input: body, at: serverTime() };
    made.push(one);
  }
  return Response.json(toOrder(one));
}

async function server(url: string, init: RequestInit): Promise<Response> {
  const call = `${init.method} ${url.replace("/api/v1/buyer", "")}`;
  if (call === "POST /orders") keys.push(new Headers(init.headers).get("Idempotency-Key"));
  const response = await (call === "POST /orders" ? network(() => answer(call, init)) : others(() => answer(call, init)));
  response.headers.set("X-Server-Time", new Date(serverTime()).toISOString());
  return response;
}

const lost = (): never => { throw new TypeError("Failed to fetch"); };
const good: typeof network = (reach) => reach();
/** The server makes the order, but its answer gets lost. */
const answerLost: typeof network = (reach) => { reach(); return lost(); };
/** Nothing arrives. */
const down: typeof network = () => lost();
/** Only the first request goes wrong. */
const once = (wrong: typeof network): typeof network => (reach) => { network = good; return wrong(reach); };

// ---------- The app ----------

let client: QueryClient;
let root: Root;
const text = () => document.body.textContent;
const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms + 1));

const form = {} as ReturnType<typeof usePlaceOrder>;
function Form() {
  const place = usePlaceOrder();
  useEffect(() => { Object.assign(form, place); });
  if (place.error) return (place.error as ApiError).code ?? place.error.message;
  return place.data?.number ?? place.status;
}
const Elsewhere = () => "elsewhere";

function open(screen: ReactNode) {
  const grant = { signedIn: true, permissions: {}, pointIds: [] };
  act(() => root.render(h(QueryClientProvider, { client }, h(AccessProvider, { grant, children: screen }))));
}
/** Long enough for the app to send three times. */
async function press(input = basket) {
  act(() => form.mutate(input));
  await pass(4 * SECOND);
}
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
/** The app closes and opens again. Only what is on the phone is left. */
function reload() {
  open(null);
  client.clear();
  client = newClient();
  open(h(Form));
}
function leaveAndComeBack() {
  open(h(Elsewhere));
  open(h(Form));
}
async function signIn(buyer: string) {
  vi.stubGlobal("Telegram", { WebApp: { platform: "ios", initData: `mock:${buyer}` } });
  await startSession();
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", server);
  localStorage.clear();
  made = [];
  keys = [];
  network = good;
  others = (answer) => answer();
  client = newClient();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await signIn("dara");
  open(h(Form));
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  onlineManager.setOnline(true);
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a form makes one order", () => {
  it("when Pay is pressed again after the success, and a new one after the form went away", async () => {
    await press();
    expect(text()).toBe("0201");
    // The next screen takes a moment. Nothing is sent, so this also works without a signal.
    network = down;
    await press();
    expect(text()).toBe("0201");
    expect(keys).toHaveLength(1);

    network = good;
    leaveAndComeBack();
    await press();
    expect(text()).toBe("0202");
    expect(new Set(keys).size).toBe(2);
  });

  it("from a double tap", async () => {
    act(() => { form.mutate(basket); form.mutate(basket); });
    await pass();
    expect(text()).toBe("0201");
    expect(keys).toHaveLength(1);
  });

  it("and one press at a time is sent, also after leaving the form", async () => {
    let arrive = () => {};
    network = once((reach) => new Promise((resolve) => { arrive = () => resolve(reach()); }));
    await press();
    leaveAndComeBack();
    await press(order({ si_1: 5 }));
    expect(keys).toHaveLength(1);
    arrive();
    await pass();
    // The server ends the first one, so its goods are not kept twice.
    expect(text()).toBe("0202");
    expect(new Set(keys).size).toBe(2);
  });
});

describe("after a lost answer", () => {
  it.each<[string, typeof network]>([
    ["the server made the order", answerLost],
    ["the server got nothing", down],
    ["a server in between broke", (reach) => { reach(); return new Response("Bad gateway", { status: 502 }); }],
  ])("the app sends the same again by itself, when %s", async (_what, wrong) => {
    network = once(wrong);
    act(() => form.mutate(basket));
    await pass();
    expect(text()).toBe("pending");
    await pass(SECOND);
    expect(text()).toBe("0201");
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
    expect(made).toHaveLength(1);
  });

  it("it is NETWORK after three times", async () => {
    network = answerLost;
    await press();
    expect(text()).toBe("NETWORK");
    await pass(MINUTE);
    expect(keys).toHaveLength(3);
  });

  it.each<[string, () => unknown]>([
    ["presses again", () => {}],
    ["leaves the form and comes back", leaveAndComeBack],
    ["opens the app again", reload],
    ["is told to wait a moment", () => { network = () => failure(429, "TOO_MANY_REQUESTS"); return press(); }],
  ])("the same press gives the first order when the buyer %s", async (_what, happens) => {
    network = answerLost;
    await press();
    await happens();
    network = good;
    await press();
    expect(text()).toBe("0201");
    expect(made).toHaveLength(1);
    expect(new Set(keys).size).toBe(1);
  });

  it.each<[string, PlaceOrderInput]>([
    ["goods", order({ si_1: 2, si_7: 2 })],
    ["pickup point", { ...basket, dropoffPointId: "phnom_penh" }],
    ["phone number", { ...basket, phone: "099 999 999" }],
  ])("another %s is a new order, because the same key would give the old one", async (_what, changed) => {
    network = answerLost;
    await press();
    network = good;
    await press(changed);
    expect(text()).toBe("0202");
    expect(made[1].input).toEqual(changed);
  });

  it("the time of the first order is over after 10 minutes, so the next press is a new one", async () => {
    network = answerLost;
    await press();
    network = good;
    await pass(10 * MINUTE);
    await press();
    expect(text()).toBe("0202");
  });

  it("an offline phone says so at once, and sends nothing later", async () => {
    act(() => onlineManager.setOnline(false));
    network = down;
    act(() => form.mutate(basket));
    await pass();
    expect(text()).toBe("NETWORK");
    network = good;
    act(() => onlineManager.setOnline(true));
    await pass(MINUTE);
    expect(made).toHaveLength(0);
  });
});

it.each([
  [409, "BASKET_CHANGED"],
  [409, "ORDER_PAID"],
  // A 503, but not one of a broken server: it says that there is no order.
  [503, "PAYMENT_UNAVAILABLE"],
])("after a refusal nothing is sent by itself, and the next press has a new key: %s %s", async (status, code) => {
  network = () => failure(status, code);
  await press();
  expect(text()).toBe(code);
  expect(keys).toHaveLength(1);
  network = good;
  await press();
  expect(text()).toBe("0201");
  expect(new Set(keys).size).toBe(2);
});

describe("on the phone", () => {
  it("each buyer has a key of their own, and finds it again", async () => {
    network = answerLost;
    await press();
    reload();
    network = good;
    await signIn("sokha");
    await press();
    expect(text()).toBe("0202");
    reload();
    await signIn("dara");
    await press();
    expect(text()).toBe("0201");
    expect(made.map(({ buyer }) => buyer)).toEqual(["dara", "sokha"]);
  });

  it.each(["{", "null", "[null]", '"text"', '{"dara":5}', '{"dara":{"key":"x"}}', '{"dara":{"key":"x","sent":[null]}}'])("works with %s there", async (broken) => {
    localStorage.setItem(KEYS, broken);
    await press();
    expect(text()).toBe("0201");
  });

  it("works when storage is blocked", async () => {
    const blocked = () => { throw new Error("blocked"); };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    network = answerLost;
    await press();
    leaveAndComeBack();
    network = good;
    await press();
    expect(text()).toBe("0201");
    expect(made).toHaveLength(1);
  });
});

it("puts the order in the cache, and refreshes orders and sales, also after an error", async () => {
  const load = () => Promise.all([client.fetchInfiniteQuery(ordersQuery), client.fetchQuery(openSalesQuery)]);
  const areOld = () => [["orders"], ["sales"]].map((key) => client.getQueryState(key)?.isInvalidated);
  const listed = () => client.getQueryData(ordersQuery.queryKey)?.pages.flatMap(({ orders }) => orders).map(({ number }) => number);
  await press();
  // Also before the list has loaded, and without the order that the server ended for the new one.
  expect(listed()).toEqual(["0201"]);
  leaveAndComeBack();
  await load();
  await press();
  expect(client.getQueryData(["orders", "0202"])).toMatchObject({ number: "0202" });
  expect(listed()).toEqual(["0202"]);
  expect(areOld()).toEqual([true, true]);

  leaveAndComeBack();
  await load();
  await press(order({ si_1: 100 }));
  expect(text()).toBe("BASKET_CHANGED");
  expect(areOld()).toEqual([true, true]);
});
