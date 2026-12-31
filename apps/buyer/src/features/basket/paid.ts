import type { BuyerOrder } from "@agri/api";
import { safeStorage } from "@agri/shared";
import { takeOut } from "./store";

// The basket stays full while the buyer pays, and is only emptied by the payment. The buyer may have closed the app by
// then, or be on any other screen. So the number of the order stays on the phone until the app sees that it is paid.
// Without this, the same goods would still be in the basket, and could be bought twice.
const PAYING = "agri-paying-order";

/** Call it with every order that the server gives. */
export function followPayment({ number, status, parts }: BuyerOrder): void {
  // There is one at a time: the server ends an order when the buyer starts another.
  if (status === "awaiting_payment") return safeStorage.setItem(PAYING, number);
  // Money can still arrive after the time is over, so an expired order is followed until there is another one.
  if (status === "expired" || safeStorage.getItem(PAYING) !== number) return;
  safeStorage.removeItem(PAYING);
  takeOut(parts);
}
