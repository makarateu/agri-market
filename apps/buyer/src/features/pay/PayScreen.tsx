"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { BuyerOrder } from "@agri/api";
import { formatCountdown, formatKg, formatRiel, toMs, useNow } from "@agri/shared";
import { Card, ClockIcon, GO_BACK, Message, PullToRefresh, QueryState, Skeleton } from "@agri/ui";
import { ActionButton, ActionLink } from "@/access";
import { notFound } from "@/components/notFound";
import { Screen } from "@/components/Screen";
import { ScreenBottom } from "@/components/ScreenBottom";
import { getLocale, t } from "@/lib/i18n";
import { openLink } from "@/lib/telegram";
import { useOrder } from "@/queries/orders";
import { canShowCheckout, CheckoutSheet } from "./CheckoutSheet";

const SKELETON = ["h-56", "h-12"];

/** Only the server decides what shows here. The clock on the phone never says that an order is paid, or too late. */
export function PayScreen() {
  // Only the first one. While Next.js keeps this screen hidden, useParams gives the address of the next page.
  const params = useParams<{ number: string }>();
  const [number] = useState(params.number);
  const router = useRouter();
  const client = useQueryClient();
  const query = useOrder(number);
  const status = query.data?.status;

  useEffect(() => {
    // The goods are on sale again.
    if (status === "expired") void client.invalidateQueries({ queryKey: ["sales"] });
    if (!status || status === "awaiting_payment" || status === "expired") return;
    // In place of this screen, so Back never returns to it. An older order opens as any other.
    router.replace(status === "paid" ? `/orders/${number}?paid=1` : `/orders/${number}`);
  }, [status, number, router, client]);

  return (
    <Screen title={t("pay.title")} subtitle={t("order.heading", { number })} back="/basket">
      <PullToRefresh onRefresh={() => query.refetch()}>
        <QueryState query={query} notFound={notFound(t("app.notFound.order"))} skeleton={SKELETON}>
          {(order) => {
            if (order.status === "awaiting_payment") return <Waiting order={order} />;
            return order.status === "expired" ? <TimeOver /> : <Skeleton blocks={SKELETON} />;
          }}
        </QueryState>
      </PullToRefresh>
    </Screen>
  );
}

/** The payment page in the language of the app. */
function withLanguage(checkoutUrl: string) {
  // The address of the mock API has no website in it.
  const url = new URL(checkoutUrl, window.location.href);
  url.searchParams.set("lang", getLocale());
  return url.href;
}

function Waiting({ order: { number, totalKg, payment } }: { order: BuyerOrder }) {
  const { amount, checkoutUrl, expiresAt } = payment;
  const left = toMs(expiresAt) - useNow();
  const hasTime = left > 0;
  // The code is what the buyer came for. Without the popup, they see the time left and can open it again.
  const [isOpen, setIsOpen] = useState(canShowCheckout);
  const url = checkoutUrl && withLanguage(checkoutUrl);
  return (
    <>
      <Card className="flex flex-col items-center p-5 text-center">
        <p className="text-muted">{t("pay.amount")}</p>
        <h2 className="mt-1 text-4xl leading-12 font-bold">{formatRiel(amount)}</h2>
        <p className="mt-1 text-muted">{t("pay.summary", { number, kg: formatKg(totalKg) })}</p>
        {hasTime && (
          <>
            <p role="timer" aria-label={t("pay.timeLeft")} className="mt-4 text-3xl leading-10 font-bold text-primary tabular-nums">
              {formatCountdown(left)}
            </p>
            <p className="mt-1 text-sm/normal text-muted">{t("pay.hold")}</p>
          </>
        )}
      </Card>
      <p role="status" className="mt-4 text-center text-muted">{t(hasTime ? "pay.waiting" : "pay.checking")}</p>
      {/* Money that is sent now would arrive too late. */}
      {hasTime && url && (
        <ScreenBottom>
          <ActionButton action="order.pay" status="awaiting_payment" loading={false} onClick={() => (canShowCheckout() ? setIsOpen(true) : openLink(url))}>
            {t("pay.open")}
          </ActionButton>
        </ScreenBottom>
      )}
      {url && <CheckoutSheet open={isOpen && hasTime} url={url} onClose={() => setIsOpen(false)} />}
    </>
  );
}

function TimeOver() {
  return (
    <>
      <Message icon={<ClockIcon className="size-14" />} title={t("pay.expiredTitle")} text={t("pay.expiredText")} />
      <ScreenBottom>
        <ActionLink action="sales.view" href="/basket" {...GO_BACK}>{t("pay.backToBasket")}</ActionLink>
        <ActionLink action="sales.view" href="/sales" {...GO_BACK} variant="secondary">{t("pay.seeSales")}</ActionLink>
      </ScreenBottom>
    </>
  );
}
