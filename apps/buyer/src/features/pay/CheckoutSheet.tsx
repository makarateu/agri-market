import { useEffect, useEffectEvent, useRef } from "react";
import { Sheet } from "@agri/ui";
import { t } from "@/lib/i18n";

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
      <iframe
        ref={frame}
        src={url}
        title={t("pay.title")}
        // For saving the code on an iPhone.
        allow="web-share"
        // The rest is for the close button, and some space below.
        className="block h-[min(100dvh-var(--safe-top)-var(--safe-bottom)-4.5rem,690px)] w-full border-0"
      />
    </Sheet>
  );
}
