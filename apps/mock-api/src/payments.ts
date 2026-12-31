import { findSale, addMessage, leftKg, move, partKg, sum, type State, type StoredOrder, type StoredPart, type StoredSaleItem } from "./state";

// What the payment system and the worker do in the real backend (SRS 8.2a).

/** The goods are kept this long while the buyer pays. */
export const HOLD = 10 * 60_000;

export const isWaiting = ({ parts }: StoredOrder) => parts[0].status === "awaiting_payment";

/** Every line of the order, with the goods it takes from. */
const goodsOf = (state: State, { parts }: { parts: StoredPart[] }): { item: StoredSaleItem; kg: number }[] =>
  parts.flatMap(({ saleNumber, lines }) => {
    const { items } = findSale(state, saleNumber);
    return lines.map(({ saleItemId, kg }) => ({ item: items.find(({ id }) => id === saleItemId)!, kg }));
  });

/** The time is over, or the buyer pays for another basket. The goods are on sale again. */
export function endHold(state: State, order: StoredOrder): void {
  for (const part of order.parts) move("part", part, "expired");
  for (const { item, kg } of goodsOf(state, order)) item.heldKg -= kg;
}

/** The payment arrives. Late money still buys the goods when they are left and no total is final. */
export function confirmPayment(state: State, order: StoredOrder): void {
  const goods = goodsOf(state, order);
  const wasWaiting = isWaiting(order);
  if (!wasWaiting) {
    const isFinal = order.parts.some(({ saleNumber }) => findSale(state, saleNumber).final);
    if (isFinal || goods.some(({ item, kg }) => leftKg(item) < kg)) {
      order.needsHelp = true;
      return;
    }
  }
  for (const part of order.parts) move("part", part, "paid");
  for (const { item, kg } of goods) {
    if (wasWaiting) item.heldKg -= kg;
    item.orderedKg += kg;
  }
  order.paidAt = state.clock.now();
  addMessage(state, { key: `paid:${order.number}`, type: "paid", buyerId: order.buyerId, orderNumber: order.number });
}

export const orderKg = ({ parts }: StoredOrder) => sum(parts, partKg);
