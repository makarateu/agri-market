"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ApiError, type BasketChange, type OrderPaid } from "@agri/api";
import { formatRiel } from "@agri/shared";
import { GO_BACK, Notice, TextField } from "@agri/ui";
import { ActionButton, ActionLink } from "@/access";
import { ScreenBottom } from "@/components/ScreenBottom";
import { applyChanges, clear, toOrderInput, type BasketGroup } from "@/features/basket/store";
import { t } from "@/lib/i18n";
import { usePlaceOrder } from "@/queries/orders";
import { useBuyer, useDropoffPoints, useSaveBuyer } from "@/queries/session";
import { compactPhone, isPhone, showPhone } from "./phone";
import { PickupPoints } from "./PickupPoints";

interface Props {
  groups: BasketGroup[];
  /** Call it with true while the order is being sent, and with false after. It locks the goods. */
  onSending: (sending: boolean) => void;
}

/** Why there is no order yet. "phone" stands at the field, the others above the button. */
type Problem = "network" | "wait" | "unavailable" | "refused" | "phone";

export function CheckoutForm({ groups, onSending }: Props) {
  const router = useRouter();
  const { data: buyer } = useBuyer();
  const points = useDropoffPoints();
  const savePoint = useSaveBuyer();
  const savePhone = useSaveBuyer();
  const placeOrder = usePlaceOrder();

  // Null means what the profile has. After saving it is null again, so a later change in the profile shows here too.
  const [chosenPoint, setChosenPoint] = useState<string | null>(null);
  const [typedPhone, setTypedPhone] = useState<string | null>(null);
  /** The fields that may show an error: not before the buyer had a chance to fill them in. */
  const [checked, setChecked] = useState({ point: false, phone: false });
  const [problem, setProblem] = useState<Problem | null>(null);
  const [opening, setOpening] = useState(false);
  const pointBox = useRef<HTMLDivElement>(null);
  const phoneField = useRef<HTMLElement>(null);

  // A point can be gone since the profile was saved. Then the buyer chooses again.
  const point = points.data?.find(({ id }) => id === (chosenPoint ?? buyer?.defaultPointId));
  const phone = typedPhone ?? buyer?.phone ?? "";
  const phoneIsWrong = !isPhone(phone) || problem === "phone";

  // What the button says is what is sent: the goods on screen, without those of a closed sale.
  const orderable = groups.filter(({ sale }) => sale.isOpen);
  const total = orderable.reduce((sum, { amount }) => sum + amount, 0);
  const busy = placeOrder.isPending || opening;
  // After a lost answer there may be an order. Its goods stay as they were sent, or they would look sold out.
  const locked = busy || problem === "network";

  const tell = useEffectEvent((sending: boolean) => onSending(sending));
  useEffect(() => {
    tell(locked);
  }, [locked]);

  // The next page takes a moment. The basket is emptied when this one goes, or "Your basket is empty" would flash.
  const isPaid = useRef(false);
  useEffect(
    () => () => {
      if (isPaid.current) clear();
      isPaid.current = false;
      setOpening(false);
      setProblem(null);
      tell(false);
    },
    [],
  );

  function choosePoint(id: string) {
    setChosenPoint(id);
    savePoint.mutate({ defaultPointId: id }, { onSuccess: () => setChosenPoint((now) => (now === id ? null : now)) });
  }

  function leavePhone() {
    if (typedPhone === null) return;
    if (typedPhone.trim() !== "") setChecked((before) => ({ ...before, phone: true }));
    if (!isPhone(typedPhone)) return;
    savePhone.mutate(
      { phone: compactPhone(typedPhone) },
      { onSuccess: () => setTypedPhone((now) => (now === typedPhone ? null : now)) },
    );
  }

  function pay() {
    setChecked({ point: true, phone: true });
    if (!point) return goTo(pointBox.current, pointBox.current?.querySelector("input"));
    if (!isPhone(phone)) return goTo(phoneField.current, phoneField.current);
    const goods = orderable.map(({ sale, lines }) => [sale.number, Object.fromEntries(lines.map(({ item, kg }) => [item.id, kg]))]);
    setProblem(null);
    placeOrder.mutate(toOrderInput(Object.fromEntries(goods), point.id, compactPhone(phone)), {
      onSuccess: ({ number }) => open(`/orders/${number}/pay`),
      onError: explain,
    });
  }

  /** The basket stays below it, for a buyer who comes back without paying. */
  function open(address: string) {
    setOpening(true);
    router.push(address);
  }

  /** Never sends again by itself. The buyer looks at what changed, and presses Pay again. */
  function explain(error: Error) {
    const { code, details } = error instanceof ApiError ? error : {};
    const { changes, fields } = Object(details) as { changes?: BasketChange[]; fields?: string[] };
    if (code === "BASKET_CHANGED" && Array.isArray(changes) && changes.length > 0) return applyChanges(changes);
    if (code === "ORDER_PAID") {
      // The order before this one was paid after all, so the buyer has these goods.
      isPaid.current = true;
      return open(`/orders/${(details as OrderPaid).orderNumber}?paid=1`);
    }
    if (code === "PAYMENT_UNAVAILABLE") return setProblem("unavailable");
    if (code === "NETWORK") return setProblem("network");
    if (code === "TOO_MANY_REQUESTS") return setProblem("wait");
    if (code === "INVALID_INPUT" && Array.isArray(fields) && fields.includes("phone")) {
      setProblem("phone");
      // The fields are locked until the next drawing.
      return void setTimeout(() => goTo(phoneField.current, phoneField.current));
    }
    setProblem("refused");
  }

  const addMore = (
    <ActionLink action="sales.view" href="/sales" {...GO_BACK} variant="secondary">{t("basketGoods.addMore")}</ActionLink>
  );
  // Every sale has closed. A form would ask for things that nobody needs.
  if (orderable.length === 0) return <ScreenBottom>{addMore}</ScreenBottom>;

  return (
    <section className="mt-4">
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
        <PickupPoints
          ref={pointBox}
          label={t("checkout.where")}
          points={points}
          chosen={point}
          onChoose={choosePoint}
          error={checked.point && points.data && !point ? t("checkout.pointError") : undefined}
        />
        {/* TextField has no onBlur of its own. */}
        <div onBlur={leavePhone}>
          <TextField
            ref={phoneField}
            type="tel"
            label={t("checkout.phone")}
            value={typedPhone ?? showPhone(phone)}
            onChange={(text) => {
              setTypedPhone(text);
              if (problem === "phone") setProblem(null);
            }}
            error={checked.phone && phoneIsWrong ? t("checkout.phoneError") : undefined}
          />
        </div>
      </fieldset>
      <ScreenBottom>
        {/* Next to the button that did not work, wherever the buyer has scrolled to. */}
        {problem && problem !== "phone" && <Notice tone="warning"><p>{problemText(problem)}</p></Notice>}
        <ActionButton action="order.place" loading={busy} onClick={pay}>{t("checkout.pay", { total: formatRiel(total) })}</ActionButton>
        {!busy && addMore}
      </ScreenBottom>
    </section>
  );
}

/** Shows the whole field with its error, and puts the cursor in it. In the tap itself, or an iPhone opens no keyboard. */
function goTo(box: HTMLElement | null, field: HTMLElement | null | undefined) {
  field?.focus({ preventScroll: true });
  box?.scrollIntoView({ block: "center" });
}

function problemText(problem: Exclude<Problem, "phone">): string {
  if (problem === "network") return t("checkout.network");
  if (problem === "unavailable") return t("checkout.unavailable");
  return problem === "wait" ? t("checkout.wait") : t("checkout.refused");
}
