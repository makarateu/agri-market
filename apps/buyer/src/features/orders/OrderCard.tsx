"use client";

import Link from "next/link";
import type { BuyerOrder } from "@agri/api";
import { formatKg, formatRiel, formatTimeLeft, toMs, useNow } from "@agri/shared";
import { StatusChip } from "@agri/ui";
import { t } from "@/lib/i18n";
import { pickupDays } from "./pickupDays";

export function OrderCard({ order }: { order: BuyerOrder }) {
  const { number, status, dropoffPoint, parts, totalKg, totalAmount, payment } = order;
  const isWaiting = status === "awaiting_payment";
  const isPast = status === "collected" || status === "past";
  const amounts = { kg: formatKg(totalKg), total: formatRiel(totalAmount) };
  return (
    <Link
      href={isWaiting ? `/orders/${number}/pay` : `/orders/${number}`}
      className="block rounded-card border border-line bg-white p-3.5 active:bg-primary-tint"
    >
      <span className="flex items-start justify-between gap-3">
        <span className="min-w-0 text-[17px] leading-6.5 font-bold break-words">
          {parts.map(({ saleNumber, saleName }) => <span key={saleNumber} className="block">{saleName}</span>)}
        </span>
        <span className="shrink-0"><StatusChip kind="order" status={status} /></span>
      </span>
      <span className="mt-1 block text-[15px]/normal break-words text-muted">
        {t("ordersList.line", { number, point: dropoffPoint.name, days: pickupDays(parts.map(({ pickupDate }) => pickupDate)) })}
      </span>
      <span className="mt-0.5 block text-[15px]/normal font-semibold">
        {isWaiting || isPast ? t("ordersList.amounts", amounts) : t("ordersList.paid", amounts)}
      </span>
      {isWaiting && <TimeLeft until={payment.expiresAt} />}
    </Link>
  );
}

/** Apart, so only this is drawn again every second. */
function TimeLeft({ until }: { until: string }) {
  const left = toMs(until) - useNow();
  return (
    <span className="mt-0.5 block text-[15px]/normal font-semibold text-waiting">
      {left > 0 ? t("ordersList.toPay", { left: formatTimeLeft(left) }) : t("pay.checking")}
    </span>
  );
}
