import { onlineManager } from "@tanstack/react-query";
import { ApiError, newKey, type BuyerOrder, type PlaceOrderInput } from "@agri/api";
import { now, safeStorage } from "@agri/shared";
import { api } from "./session";

// Sends an order, which keeps its goods for 10 minutes until the buyer has paid.
//
// The Idempotency-Key alone decides (SRS 8.2): the server gives the same order again for the same key, whatever else
// is sent with it. So each press has a key of its own, and only the same press again after a lost answer sends the same
// one. Any other press is a new order. The server then ends the one before it, so the goods are never kept twice.

/** A press without an answer. */
interface Unanswered {
  key: string;
  /** What was sent, as text. */
  sent: string;
  at: number;
}

const KEYS = "agri-order-keys";
const SECOND = 1000;
/** As long as goods are kept. After that the key could only give an order whose time is over. */
const TOO_OLD = 10 * 60 * SECOND;
/** Before sending again after a lost answer. */
const PAUSES = [1 * SECOND, 2 * SECOND];

/** By buyer, because more than one can use this phone. It is on the phone, because the app can close before the answer. */
function savedKeys(): Record<string, Unanswered> {
  try {
    const all = Object.entries(Object(JSON.parse(safeStorage.getItem(KEYS) ?? "{}")) as Record<string, Partial<Unanswered> | null>);
    const good = all.filter(([, one]) => typeof one?.key === "string" && typeof one.sent === "string" && Number.isFinite(one.at));
    return Object.fromEntries(good as [string, Unanswered][]);
  } catch {
    return {}; // Broken data.
  }
}

function save(buyer: string, press: Unanswered | null): void {
  const all = savedKeys();
  if (press) all[buyer] = press;
  else delete all[buyer];
  safeStorage.setItem(KEYS, JSON.stringify(all));
}

/** No answer, or a broken server in between. The order may have been made. Not when the server says that it was not. */
const mayHaveWorked = (error: unknown) =>
  error instanceof ApiError && error.code !== "PAYMENT_UNAVAILABLE" && (error.status === 0 || error.status >= 500);
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Sends what the buyer wants now. After a lost answer it sends the same again, which the key makes safe. */
export async function placeOrder(buyer: string, input: PlaceOrderInput): Promise<BuyerOrder> {
  const sent = JSON.stringify(input);
  const before = savedKeys()[buyer];
  const isSame = before?.sent === sent && now() - before.at < TOO_OLD;
  const press = isSame ? before : { key: newKey(), sent, at: now() };
  // Before sending, because the app can close while it waits.
  save(buyer, press);

  for (let lost = 0; ; ) {
    try {
      const order = await api.placeOrder(input, press.key);
      save(buyer, null);
      return order;
    } catch (error) {
      if (!mayHaveWorked(error)) {
        // Too many tries says nothing about the press before it, so that one can still get its answer.
        if (!(error instanceof ApiError && error.code === "TOO_MANY_REQUESTS")) save(buyer, null);
        throw error;
      }
      if (lost === PAUSES.length || !onlineManager.isOnline()) {
        throw new ApiError(0, "NETWORK", { message: "Not known whether there is an order", cause: error });
      }
      await pause(PAUSES[lost++]);
    }
  }
}

/** The last order on its way. */
let last: Promise<unknown> = Promise.resolve();

/** One request at a time, also after leaving the screen and coming back. */
export function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = last.then(work);
  last = result.catch(() => {});
  return result;
}
