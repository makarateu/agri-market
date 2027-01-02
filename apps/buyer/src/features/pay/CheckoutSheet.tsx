import { useEffect, useEffectEvent, useRef } from "react";
import { Button, Sheet } from "@agri/ui";
import { t } from "@/lib/i18n";
import { openLink } from "@/lib/telegram";

interface Props {
  open: boolean;
  url: string;
  onClose: () => void;
}

/** The gateway only lets our own website show its page, so not when we are inside a page ourselves, as in Telegram Web. */
export const canShowCheckout = () => window.self === window.top;

/** The gateway's payment page, in a popup on top of the app. It never says that an order is paid: only our server does. */
export function CheckoutSheet({ open, url, onClose }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const onMessage = useEffectEvent(({ origin, source, data }: MessageEvent) => {
    if (origin !== new URL(url).origin || source !== frame.current?.contentWindow) return;
    // Its own "Back" button, after a payment or when the time is over.
    if (data?.type === "CLOSE") onClose();
  });

  useEffect(() => {
    if (!open) return;
    const listener = (event: MessageEvent) => onMessage(event);
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [open]);

  return (
    <Sheet popup open={open} title={t("pay.title")} onClose={onClose}>
      <iframe ref={frame} src={url} title={t("pay.title")} className="block h-[min(100dvh-11rem,640px)] w-full border-0" />
      {/* Saving the code, or going to a bank's app, may only work there. */}
      <div className="p-3">
        <Button variant="secondary" onClick={() => openLink(url)}>{t("pay.openInBrowser")}</Button>
      </div>
    </Sheet>
  );
}
