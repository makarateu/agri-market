import type { BuyerMe, BuyerOrder, BuyerOrderPart, BuyerSale, DropoffPoint, OrderStatus } from "@agri/api";
import { isoTime } from "../clock";
import { photoUrl } from "../photos";
import { itemName, type View } from "../request";
import {
  findPoint,
  findSale,
  leftKg,
  partAmount,
  partKg,
  sum,
  type StoredBuyer,
  type StoredOrder,
  type StoredPart,
  type StoredPoint,
  type StoredSale,
} from "../state";
import { closesAt, pickupDate, provinceRef } from "./sales";

export const buyerMe = ({ name, username, phone, defaultPointId, locale, canMessage }: StoredBuyer): BuyerMe => ({
  name,
  username,
  phone,
  defaultPointId,
  locale,
  canMessage,
});

export const dropoffPoint = ({ text }: View, { id, name, address, hours, mapUrl }: StoredPoint): DropoffPoint => ({
  id,
  name: text(name),
  address: text(address),
  hours: text(hours),
  mapUrl,
});

/** Not for drafts. A buyer never sees those. */
export function buyerSale(view: View, sale: StoredSale): BuyerSale {
  const { state, text } = view;
  const closing = closesAt(sale);
  return {
    number: sale.number,
    name: text(sale.name),
    province: provinceRef(view, sale.provinceId).name,
    sellingDate: sale.sellingDate,
    pickupDate: pickupDate(sale),
    closesAt: isoTime(closing),
    isOpen: sale.status === "open" && state.clock.now() < closing,
    items: sale.items.map((item) => ({
      id: item.id,
      name: itemName(view, item.name),
      photoUrl: photoUrl(item.photoKey),
      pricePerKg: item.pricePerKg,
      offeredKg: item.offeredKg,
      leftKg: leftKg(item),
    })),
  };
}

/** An order has no status of its own (SRS 7.3). */
function orderStatus(parts: StoredPart[]): OrderStatus {
  const has = (status: StoredPart["status"]) => parts.some((part) => part.status === status);
  // Every part is paid at the same moment, so these two are always for the whole order.
  if (has("awaiting_payment")) return "awaiting_payment";
  if (has("expired")) return "expired";
  if (has("ready_for_pickup")) return has("paid") ? "partly_ready" : "ready_for_pickup";
  if (has("paid")) return "paid";
  return has("not_collected") ? "past" : "collected";
}

function orderPart(view: View, part: StoredPart): BuyerOrderPart {
  const { state, text } = view;
  const sale = findSale(state, part.saleNumber);
  const handover = state.handovers.find(({ id }) => id === part.handoverId);
  return {
    saleNumber: sale.number,
    saleName: text(sale.name),
    pickupDate: pickupDate(sale),
    status: part.status,
    totalKg: partKg(part),
    amount: partAmount(part),
    readyAt: part.readyAt === null ? null : isoTime(part.readyAt),
    collectedAt: handover ? isoTime(handover.at) : null,
    lines: part.lines.map(({ saleItemId, kg, pricePerKg }) => {
      const { name, photoKey } = sale.items.find(({ id }) => id === saleItemId)!;
      return { saleItemId, name: itemName(view, name), photoUrl: photoUrl(photoKey), kg, pricePerKg, amount: kg * pricePerKg };
    }),
  };
}

export function buyerOrder(view: View, order: StoredOrder): BuyerOrder {
  const ready = order.parts.filter((part) => part.status === "ready_for_pickup");
  const status = orderStatus(order.parts);
  const totalAmount = sum(order.parts, partAmount);
  return {
    number: order.number,
    status,
    dropoffPoint: dropoffPoint(view, findPoint(view.state, order.pointId)),
    phone: order.phone,
    placedAt: isoTime(order.placedAt),
    totalKg: sum(order.parts, partKg),
    totalAmount,
    readyKg: sum(ready, partKg),
    paidAt: order.paidAt === null ? null : isoTime(order.paidAt),
    payment: {
      status: order.paidAt !== null ? "paid" : status === "expired" ? "expired" : "waiting",
      amount: totalAmount,
      checkoutUrl: status === "awaiting_payment" ? `/__mock/checkout/${order.number}` : null,
      expiresAt: isoTime(order.expiresAt),
    },
    parts: order.parts.map((part) => orderPart(view, part)),
  };
}
