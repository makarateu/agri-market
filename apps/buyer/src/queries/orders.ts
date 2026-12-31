import { infiniteQueryOptions, queryOptions, useInfiniteQuery, useQuery, useQueryClient, type QueryClient, type QueryState } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { BuyerOrder, BuyerSale, PickupCode, PlaceOrderInput } from "@agri/api";
import { safeStorage } from "@agri/shared";
import { useAccess, useActionMutation } from "@/access";
import { BUYER_ACTIONS } from "@/access/actions";
import { followPayment } from "@/features/basket/paid";
import { LIVE, LIVE_PAYMENT } from "./live";
import { inTurn, placeOrder } from "./placeOrder";
import { api, useSession } from "./session";

// Orders and pickup codes stay in memory until the app closes. React Query's 5 minutes are too short:
// a buyer can open the code outside, lose the signal, and wait longer than that in the queue.
const KEEP = Infinity;

/** The order. Its code has the same start, so refreshing this refreshes both. */
export const orderKey = (number: string) => ["orders", number];

// ---------- Pickup codes ----------

// Codes are also on the phone, because Telegram may have closed the app before the buyer reaches the counter.
// Reopening it needs a connection for the session and the order, but then no longer for the code.
//
// A code may only be shown with an order that the server gave to the buyer who is signed in: see usePickupCode.
// The list of orders removes the codes of all others, such as collected orders, or those of somebody else on this phone.
const CODES = "agri-pickup-codes";

/** By order number. */
function savedCodes(): Partial<Record<string, PickupCode>> {
  try {
    return Object(JSON.parse(safeStorage.getItem(CODES) ?? "{}"));
  } catch {
    return {}; // Broken data. The server still has the codes.
  }
}

const saveCodes = (codes: ReturnType<typeof savedCodes>) => safeStorage.setItem(CODES, JSON.stringify(codes));

const codeQuery = (number: string) =>
  queryOptions({
    queryKey: [...orderKey(number), "pickup-code"],
    queryFn: async ({ signal }) => {
      const code = await api.getPickupCode(number, { signal });
      saveCodes({ ...savedCodes(), [number]: code });
      return code;
    },
    initialData: () => {
      const code = savedCodes()[number];
      return typeof code?.token === "string" ? code : undefined;
    },
    // Old, so opening the code still asks for the newest one.
    initialDataUpdatedAt: 0,
    gcTime: KEEP,
  });

const hasCode = ({ status }: BuyerOrder) =>
  (BUYER_ACTIONS["order.pickupCode"].when as readonly string[]).includes(status);

/** Gets the code of each order that is ready, long before the buyer opens it. */
function getCodesEarly(client: QueryClient, orders: BuyerOrder[]): void {
  for (const { number } of orders.filter(hasCode)) {
    // Never old here, so a list that refreshes does not ask for the same code again.
    void client.prefetchQuery({ ...codeQuery(number), staleTime: Infinity });
  }
}

function forgetCodes(client: QueryClient, isOver: (number: string) => boolean): void {
  const codes = savedCodes();
  const over = Object.keys(codes).filter(isOver);
  if (over.length === 0) return;
  for (const number of over) {
    delete codes[number];
    client.removeQueries({ queryKey: codeQuery(number).queryKey });
  }
  saveCodes(codes);
}

/** B09. Keeps the last code when a request fails, so it still shows without a signal. */
export function usePickupCode(order: BuyerOrder) {
  const { can } = useAccess();
  return useQuery({
    ...codeQuery(order.number),
    enabled: can("order.pickupCode", { status: order.status }),
  });
}

// ---------- Orders ----------

/** An order that was opened has a copy of its own, with its own requests. By order number. */
const copies = (client: QueryClient) =>
  new Map(
    client
      .getQueryCache()
      .findAll({ queryKey: ["orders"], predicate: ({ queryKey }) => queryKey.length === 2 })
      .map(({ queryKey, state }) => [queryKey[1] as string, state as QueryState<BuyerOrder>]),
  );

export const ordersQuery = infiniteQueryOptions({
  queryKey: ["orders"],
  queryFn: async ({ client, pageParam: cursor, signal }) => {
    const before = copies(client);
    const { orders: answer, nextCursor } = await api.getOrders({ cursor }, { signal });
    const after = copies(client);
    // On a slow connection a copy can be newer than this list. Then "collected" must not become "ready" again.
    const orders = answer.map((order) => {
      const copy = after.get(order.number);
      const isNewer = copy !== undefined && copy.dataUpdateCount > (before.get(order.number)?.dataUpdateCount ?? 0);
      return (isNewer && copy.data) || order;
    });
    // A code of an order that is on another page stays. Only when this page is the whole list, it belongs to somebody else.
    const isWhole = cursor === null && nextCursor === null;
    const found = new Map(orders.map((order) => [order.number, order]));
    forgetCodes(client, (number) => {
      const order = found.get(number);
      return order ? !hasCode(order) : isWhole;
    });
    getCodesEarly(client, orders);
    orders.forEach(followPayment);
    // The other way round the copy must not be older than the list, above all offline.
    for (const order of orders) client.setQueryData<BuyerOrder>(orderKey(order.number), (copy) => copy && order);
    return { orders, nextCursor };
  },
  initialPageParam: null as number | null,
  getNextPageParam: ({ nextCursor }) => nextCursor,
  gcTime: KEEP,
});

/** Every order that the list has loaded so far. */
const listed = (client: QueryClient) => client.getQueryData(ordersQuery.queryKey)?.pages.flatMap(({ orders }) => orders);

/**
 * B07. Newest first. `data` holds the orders of every page so far, so the result fits QueryState.
 *
 * At the end of the list: if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage().
 * Without the last part, a page that fails is asked for again at once, without end. Then the orders stay.
 * Show "Try again" below them, which calls fetchNextPage().
 */
export function useOrders() {
  const { can } = useAccess();
  return useInfiniteQuery({
    ...ordersQuery,
    select: ({ pages }) => pages.flatMap(({ orders }) => orders),
    refetchInterval: LIVE,
    enabled: can("order.view"),
  });
}

/**
 * B08. Shows the order from the list at once, while the newest version loads. That copy also stays when loading fails:
 * on a weak signal the pickup screen has nothing else.
 *
 * While the order waits for its payment it loads often, and React Query also asks at once when the buyer comes back
 * from the payment page or the banking app.
 */
export function useOrder(number: string) {
  const client = useQueryClient();
  const { can } = useAccess();
  return useQuery<BuyerOrder>({
    queryKey: orderKey(number),
    queryFn: async ({ signal }) => {
      const order = await api.getOrder(number, { signal });
      followPayment(order);
      if (hasCode(order)) getCodesEarly(client, [order]);
      else forgetCodes(client, (one) => one === number);
      return order;
    },
    initialData: () => listed(client)?.find((order) => order.number === number),
    // As old as the list, so the newest version is asked for at once.
    initialDataUpdatedAt: () => client.getQueryState(ordersQuery.queryKey)?.dataUpdatedAt,
    refetchInterval: ({ state }) => (isWaiting(state.data) ? LIVE_PAYMENT : LIVE),
    gcTime: KEEP,
    enabled: can("order.view"),
  });
}

const isWaiting = (order: BuyerOrder | undefined) => order?.status === "awaiting_payment";

/**
 * Gives a sale back with the kg that the buyer can choose: what is left, and what the buyer's own unpaid order keeps.
 * A new order takes the place of that one. Without this, the last goods would look sold out to the buyer who has them.
 */
export function useOwnHold(): (sale: BuyerSale) => BuyerSale {
  const { can } = useAccess();
  const { data: waiting } = useInfiniteQuery({
    ...ordersQuery,
    select: ({ pages }) => pages.flatMap(({ orders }) => orders).find(isWaiting),
    refetchInterval: ({ state }) => (state.data?.pages.some(({ orders }) => orders.some(isWaiting)) ? LIVE : false),
    enabled: can("order.view"),
  });
  return (sale) => {
    const lines = waiting?.parts.find(({ saleNumber }) => saleNumber === sale.number)?.lines;
    if (!lines) return sale;
    const kept = (id: string) => lines.find(({ saleItemId }) => saleItemId === id)?.kg ?? 0;
    return { ...sale, items: sale.items.map((item) => ({ ...item, leftKg: item.leftKg + kept(item.id) })) };
  };
}

// ---------- Placing an order ----------

/**
 * B06. Keeps the goods for 10 minutes and starts the payment. The basket stays as it is: see followPayment.
 * After a lost answer it sends the same again by itself, so this can take a while. NETWORK means that nobody knows yet
 * whether there is an order. Pressing again is always safe, also with a changed basket.
 *
 * ORDER_PAID means that the order before this one was paid after all. Its number is in the details.
 */
export function usePlaceOrder() {
  const client = useQueryClient();
  const { buyer } = useSession();
  // A buyer has no id here. A username starts with "@", so it is never another buyer's name.
  const who = buyer?.username ? `@${buyer.username}` : (buyer?.name ?? "");
  // Until the form goes away, its button can be pressed again, such as in a double tap. The same goods are one order.
  const done = useRef<{ who: string; sent: string; order: BuyerOrder } | null>(null);
  useEffect(
    () => () => {
      done.current = null;
    },
    [],
  );
  return useActionMutation("order.place", {}, {
    mutationFn: (input: PlaceOrderInput) =>
      inTurn(async () => {
        const sent = JSON.stringify(input);
        if (done.current?.who === who && done.current.sent === sent) return done.current.order;
        const order = await placeOrder(who, input);
        done.current = { who, sent, order };
        return order;
      }),
    onSuccess: (order) => {
      followPayment(order);
      client.setQueryData(orderKey(order.number), order);
      // Also without a list, because useOwnHold must know at once what this order keeps. It loads again right after.
      client.setQueryData(ordersQuery.queryKey, (list = { pages: [{ orders: [], nextCursor: null }], pageParams: [null] }) => ({
        ...list,
        pages: list.pages.map(({ orders, nextCursor }, index) => {
          // The server has ended an earlier order that was not paid.
          const others = orders.filter(({ number, status }) => number !== order.number && status !== "awaiting_payment");
          return { orders: index === 0 ? [order, ...others] : others, nextCursor };
        }),
      }));
    },
    // Also after a failure: the kg left has changed, or was out of date.
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ["orders"] });
      void client.invalidateQueries({ queryKey: ["sales"] });
    },
  });
}
