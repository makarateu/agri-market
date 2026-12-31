// @vitest-environment happy-dom
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement as h, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuyerOrder, BuyerSale, OrderStatus } from "@agri/api";
import { safeStorage } from "@agri/shared";
import { AccessProvider, Can } from "@/access";
import { useBasket } from "@/features/basket/store";
import { LIVE, LIVE_PAYMENT } from "./live";
import { ordersQuery, useOrder, useOrders, useOwnHold, usePickupCode } from "./orders";

const MINUTE = 60_000;
const PAGE = 3;
const CODES = "agri-pickup-codes";

const point = { id: "sen_sok", name: "Sen Sok", address: "", hours: "", mapUrl: null };
const order = (number: string, status: OrderStatus): BuyerOrder => ({
  number, status, dropoffPoint: point, phone: "+85512345678", placedAt: "2026-12-28T04:40:00Z", totalKg: 8, totalAmount: 22_300, readyKg: 0, parts: [], paidAt: null,
  payment: { status: "waiting", amount: 22_300, checkoutUrl: null, expiresAt: "2026-12-28T04:50:00Z" },
});

/** What the server has for the buyer who is signed in. */
let orders: BuyerOrder[];
let calls: string[];
const failure = (status: number, code: string) => Response.json({ code, message: "", requestId: "1" }, { status });
const lost = () => { throw new TypeError("Failed to fetch"); };

async function server(url: string): Promise<Response> {
  const path = url.replace("/api/v1/buyer/", "");
  calls.push(path);
  if (!onlineManager.isOnline()) return lost();
  if (path === "orders" || path.startsWith("orders?")) {
    const cursor = /cursor=(\d+)/.exec(path)?.[1];
    const start = cursor ? orders.findIndex((one) => Number(one.number) === Number(cursor)) + 1 : 0;
    const some = orders.slice(start, start + PAGE);
    return Response.json({ orders: some, nextCursor: start + PAGE < orders.length ? Number(some[PAGE - 1].number) : null });
  }
  const [, number, code] = path.split("/");
  const found = orders.find((one) => one.number === number);
  if (!found) return failure(404, "NOT_FOUND");
  if (!code) return Response.json(found);
  if (!["partly_ready", "ready_for_pickup"].includes(found.status)) return failure(409, "NOT_READY");
  return Response.json({ token: `token-${number}`, orderNumber: number });
}

let client: QueryClient;
let root: Root;
const text = () => document.body.textContent;
/** One ms more, because React Query tells the screen a moment after the answer. */
const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms + 1));

const shown = <T,>(query: { data?: T; isError: boolean }, show: (data: T) => ReactNode) =>
  query.data !== undefined ? show(query.data) : query.isError ? "error" : "loading";

const Orders = () => shown(useOrders(), (all) => all.map(({ number, status }) => `${number} ${status}`).join(", "));
const Order = () => shown(useOrder("0147"), ({ status }) => status);
/** Built like PickupScreen. */
const Pickup = () => shown(useOrder("0147"), (data) => h(Can, { action: "order.pickupCode", status: data.status, fallback: data.status, children: h(Code, { order: data }) }));
const Code = (props: { order: BuyerOrder }) => shown(usePickupCode(props.order), ({ token }) => token);
const Elsewhere = () => "elsewhere";

function open(screen: ReactNode) {
  const grant = { signedIn: true, permissions: {}, pointIds: [] };
  act(() => root.render(h(QueryClientProvider, { client }, h(AccessProvider, { grant, children: screen }))));
  return text();
}
/** The app closes and opens again. Only what is on the phone is left. */
function reload() {
  act(() => root.render(null));
  client.clear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
}
/** As in some webviews. safeStorage then keeps things in memory. */
function blockStorage() {
  const blocked = () => { throw new Error("blocked"); };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
}
const setOnline = (online: boolean) => act(() => onlineManager.setOnline(online));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", server);
  localStorage.clear();
  orders = [order("0147", "partly_ready"), order("0072", "collected")];
  calls = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  onlineManager.setOnline(true);
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the pickup code", () => {
  it("still shows in flight mode after it was opened once, however long the queue is", async () => {
    open(h(Pickup));
    await pass();
    expect(text()).toBe("token-0147");
    setOnline(false);
    await pass(30 * MINUTE);
    expect(text()).toBe("token-0147");
    // Also when the buyer looks at something else for longer than React Query normally keeps data.
    open(h(Elsewhere));
    await pass(30 * MINUTE);
    expect(open(h(Pickup))).toBe("token-0147");
  });

  it("is on the phone before the buyer opens it, when only the list was loaded", async () => {
    await client.fetchInfiniteQuery(ordersQuery);
    await pass();
    setOnline(false);
    expect(open(h(Pickup))).toBe("token-0147");
    await pass(30 * MINUTE);
    expect(text()).toBe("token-0147");
  });

  it("stays on a weak signal, when the phone says that it is online and every request fails", async () => {
    // As in the app, which tries again before it calls it an error.
    client.setDefaultOptions({ queries: { retry: 2 } });
    await client.fetchInfiniteQuery(ordersQuery);
    await pass();
    vi.stubGlobal("fetch", lost);
    expect(open(h(Pickup))).toBe("token-0147");
    for (const time of [5_000, LIVE, 30 * MINUTE]) {
      await pass(time);
      expect(text()).toBe("token-0147");
    }
  });

  it("is there as soon as the order is, when the app was closed and has a weak signal", async () => {
    open(h(Pickup));
    await pass();
    reload();
    vi.stubGlobal("fetch", (url: string) => (url.endsWith("pickup-code") ? lost() : server(url)));
    open(h(Pickup));
    await pass();
    expect(text()).toBe("token-0147");
  });

  it("stays when other queries are old or refused", async () => {
    open(h(Pickup));
    await pass();
    // The other goods are ready too.
    orders = [order("0147", "ready_for_pickup")];
    await pass(LIVE);
    expect(text()).toBe("token-0147");
    vi.stubGlobal("fetch", async () => failure(500, "UNKNOWN"));
    await act(() => client.invalidateQueries({ queryKey: ["orders"] }));
    await pass(LIVE);
    expect(text()).toBe("token-0147");
  });

  it("is asked for once by a list that refreshes, and again when it is opened", async () => {
    open(h(Orders));
    await pass(LIVE * 3);
    const asked = () => calls.filter((path) => path.endsWith("pickup-code")).length;
    expect(asked()).toBe(1);
    open(h(Pickup));
    await pass();
    expect(asked()).toBe(2);
  });

  it.each([
    ["on the open screen", Pickup],
    ["in the list", Orders],
  ])("goes away, also from the phone, when the order is collected %s", async (_where, Screen) => {
    open(h(Pickup));
    await pass();
    expect(localStorage.getItem(CODES)).toContain("token-0147");
    open(h(Screen));
    orders = [order("0147", "collected")];
    await pass(LIVE);
    expect(text()).toContain("collected");
    expect(localStorage.getItem(CODES)).toBe("{}");
    expect(client.getQueryData(["orders", "0147", "pickup-code"])).toBeUndefined();
  });

  it("of another buyer on the same phone is never shown, and is removed", async () => {
    open(h(Pickup));
    await pass();
    reload();
    // Somebody else signs in. The server does not give them this order.
    orders = [];
    open(h(Pickup));
    await pass();
    expect(text()).toBe("error");
    await client.fetchInfiniteQuery(ordersQuery);
    expect(localStorage.getItem(CODES)).toBe("{}");
  });

  it.each(["{", "null", "[]", '"text"', '{"0147":null}', '{"0147":{"token":5}}'])("loads when the phone holds %s", async (broken) => {
    localStorage.setItem(CODES, broken);
    open(h(Pickup));
    await pass();
    expect(text()).toBe("token-0147");
    await client.fetchInfiniteQuery(ordersQuery);
  });

  it("works when storage is blocked", async () => {
    blockStorage();
    open(h(Pickup));
    await pass();
    setOnline(false);
    open(h(Elsewhere));
    await pass(30 * MINUTE);
    expect(open(h(Pickup))).toBe("token-0147");
    // Not kept for the next test.
    safeStorage.removeItem(CODES);
  });
});

it("an order shows the status of the list, not the older one of the last visit", async () => {
  orders = [order("0147", "paid")];
  open(h(Order));
  await pass();
  orders = [order("0147", "ready_for_pickup")];
  open(h(Orders));
  await pass();
  setOnline(false);
  expect(open(h(Order))).toBe("ready_for_pickup");
});

it("a slow list does not turn a collected order back into a ready one", async () => {
  open(h("p", null, h(Orders), " / ", h(Order)));
  await pass();
  let release = () => {};
  vi.stubGlobal("fetch", async (url: string) => {
    const answer = await server(url);
    if (url.endsWith("/orders")) await new Promise<void>((resolve) => { release = resolve; });
    return answer;
  });
  await pass(LIVE); // The list asks, and its answer takes long.
  orders = [order("0147", "collected"), order("0072", "collected")];
  await act(() => client.refetchQueries({ queryKey: ["orders", "0147"], exact: true }));
  release();
  await pass();
  expect(text()).toBe("0147 collected, 0072 collected / collected");
  expect(localStorage.getItem(CODES)).toBe("{}");
});

it("an order from the list is brought up to date at once", async () => {
  await client.fetchInfiniteQuery(ordersQuery);
  orders = [order("0147", "ready_for_pickup")];
  expect(open(h(Order))).toBe("partly_ready");
  await pass();
  expect(text()).toBe("ready_for_pickup");
});

describe("an order that waits for its payment", () => {
  const asked = () => calls.filter((path) => path === "orders/0147").length;
  const basket = () => useBasket.getState();
  /** The order holds 2 kg, and the buyer has added goods since. */
  const goods = (status: OrderStatus): BuyerOrder => ({
    ...order("0147", status),
    parts: [{
      saleNumber: "SO-0031", saleName: "", pickupDate: "2026-12-29", status: "awaiting_payment", totalKg: 2, amount: 6_000, readyAt: null, collectedAt: null,
      lines: [{ saleItemId: "si_1", name: "", photoUrl: null, kg: 2, pricePerKg: 3_000, amount: 6_000 }],
    }],
  });
  beforeEach(() => useBasket.setState({ "SO-0031": { si_1: 3, si_2: 1 } }, true));

  it.each<OrderStatus>(["paid", "expired"])("loads every 3 seconds, and not so often any more once it is %s", async (status) => {
    orders = [goods("awaiting_payment")];
    open(h(Order));
    await pass();
    expect(asked()).toBe(1);
    await pass(LIVE_PAYMENT * 2);
    expect(asked()).toBe(3);
    orders = [goods(status)];
    await pass(LIVE_PAYMENT);
    expect(text()).toBe(status);
    const before = asked();
    await pass(LIVE_PAYMENT * 2);
    expect(asked()).toBe(before);
  });

  it("loads at once when the buyer comes back from the banking app", async () => {
    orders = [goods("awaiting_payment")];
    open(h(Order));
    await pass();
    act(() => focusManager.setFocused(false));
    orders = [goods("paid")];
    await pass(MINUTE);
    expect(text()).toBe("awaiting_payment");
    act(() => focusManager.setFocused(true));
    await pass();
    expect(text()).toBe("paid");
    focusManager.setFocused(undefined);
  });

  it.each([["on its own screen", Order], ["in the list", Orders]])("takes only its own goods out of the basket, once, when it is paid %s", async (_where, Screen) => {
    orders = [goods("awaiting_payment")];
    open(h(Order));
    await pass();
    expect(basket()).toEqual({ "SO-0031": { si_1: 3, si_2: 1 } });
    // The app closes while the buyer pays in the banking app.
    reload();
    orders = [goods("paid")];
    open(h(Screen));
    await pass();
    expect(basket()).toEqual({ "SO-0031": { si_1: 1, si_2: 1 } });
    await pass(LIVE * 2);
    expect(basket()).toEqual({ "SO-0031": { si_1: 1, si_2: 1 } });
  });

  it("leaves the basket alone when its time is over, and still sees money that comes late", async () => {
    orders = [goods("awaiting_payment")];
    open(h(Order));
    await pass();
    orders = [goods("expired")];
    await pass(LIVE_PAYMENT);
    expect(basket()).toEqual({ "SO-0031": { si_1: 3, si_2: 1 } });
    orders = [goods("paid")];
    await pass(LIVE);
    expect(basket()).toEqual({ "SO-0031": { si_1: 1, si_2: 1 } });
  });

  it("an older order that was paid before says nothing about the basket", async () => {
    orders = [goods("paid")];
    open(h(Order));
    await pass();
    expect(basket()).toEqual({ "SO-0031": { si_1: 3, si_2: 1 } });
  });

  it("the buyer can choose the kg that it keeps, but only of that sale", async () => {
    const sale = (number: string): BuyerSale => ({
      number, name: "", province: "", sellingDate: "", pickupDate: "", closesAt: "2026-12-28T08:00:00Z", isOpen: true,
      items: [{ id: "si_1", name: "", photoUrl: null, pricePerKg: 1, offeredKg: 9, leftKg: 0 }],
    });
    const Left = () => {
      const withOwnHold = useOwnHold();
      return ["SO-0031", "SO-0032"].map((number) => withOwnHold(sale(number)).items[0].leftKg).join();
    };
    orders = [goods("awaiting_payment")];
    open(h(Left));
    await pass();
    expect(text()).toBe("2,0");
    orders = [goods("paid")];
    await pass(LIVE);
    expect(text()).toBe("0,0");
  });
});

describe("a long list", () => {
  let list: ReturnType<typeof useOrders>;
  const keep = (value: typeof list) => void (list = value);
  const Long = () => {
    const query = useOrders();
    keep(query);
    return query.data?.map(({ number }) => number).join(" ") ?? "loading";
  };
  beforeEach(() => {
    orders = ["0205", "0204", "0203", "0202", "0147"].map((number) => order(number, number === "0147" ? "ready_for_pickup" : "collected"));
  });

  it("comes page by page, and a refresh keeps every page", async () => {
    open(h(Long));
    await pass();
    expect(text()).toBe("0205 0204 0203");
    act(() => void list.fetchNextPage());
    await pass();
    expect(text()).toBe("0205 0204 0203 0202 0147");
    expect(list.hasNextPage).toBe(false);
    orders = [order("0206", "paid"), ...orders];
    await pass(LIVE);
    expect(text()).toBe("0206 0205 0204 0203 0202 0147");
  });

  it("keeps the code of an older order that the first page does not have", async () => {
    open(h(Pickup));
    await pass();
    reload();
    await client.fetchInfiniteQuery(ordersQuery);
    expect(localStorage.getItem(CODES)).toContain("token-0147");
  });
});
