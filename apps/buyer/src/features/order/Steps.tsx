"use client";

import type { BuyerOrder } from "@agri/api";
import { formatDate, formatTime, toMs } from "@agri/shared";
import { Card, CheckIcon } from "@agri/ui";
import { t } from "@/lib/i18n";
import { useBuyer } from "@/queries/session";

const when = (time: string) => t("order.when", { day: formatDate(time), time: formatTime(time) });
const latest = (times: (string | null)[]) =>
  times.filter((time) => time !== null).sort((a, b) => toMs(b) - toMs(a)).at(0);

/** How far the order is. Each sale arrives and is collected on its own, so a step can be half done. */
export function Steps({ order: { paidAt, parts } }: { order: BuyerOrder }) {
  const { data: buyer } = useBuyer();
  const all = parts.length;
  const arrived = parts.filter(({ status }) => status !== "paid");
  const collected = parts.filter(({ status }) => status === "collected");
  const isOver = parts.every(({ status }) => status === "collected" || status === "not_collected");

  function readyText(): string {
    if (arrived.length === 0) return t(buyer?.canMessage ? "order.botMessages" : "order.checkHere");
    if (arrived.length < all) return t("order.someReady", { count: arrived.length, all });
    const time = latest(arrived.map(({ readyAt }) => readyAt));
    return time ? when(time) : t("order.done");
  }

  function collectedText(): string {
    if (collected.length === 0) return t(isOver ? "order.notCollected" : "order.showAtPickup");
    if (collected.length < all) return t("order.someCollected", { count: collected.length, all });
    const time = latest(collected.map(({ collectedAt }) => collectedAt));
    return time ? when(time) : t("order.done");
  }

  return (
    <Card className="p-3.5">
      <ol aria-label={t("order.progress")} className="flex flex-col gap-3">
        <Step done title={t("order.stepPaid")} text={paidAt ? t("order.paidWith", { when: when(paidAt) }) : t("order.done")} />
        <Step done={arrived.length > 0} title={t("order.stepReady")} text={readyText()} />
        <Step done={collected.length === all} title={t("order.stepCollected")} text={collectedText()} />
      </ol>
    </Card>
  );
}

function Step({ done, title, text }: { done: boolean; title: string; text: string }) {
  return (
    <li className="flex items-start gap-3">
      <span
        role="img"
        aria-label={t(done ? "order.done" : "order.notDone")}
        className={`flex size-6.5 shrink-0 items-center justify-center rounded-full ${done ? "bg-primary text-white" : "border-2 border-control"}`}
      >
        {done && <CheckIcon className="size-3.5" />}
      </span>
      <div className="min-w-0 break-words">
        <p className={done ? "font-semibold" : "font-medium text-muted"}>{title}</p>
        <p className="text-sm/normal text-muted">{text}</p>
      </div>
    </li>
  );
}
