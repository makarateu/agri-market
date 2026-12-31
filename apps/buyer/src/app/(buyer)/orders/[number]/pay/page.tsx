import { RequireAccess } from "@/access";
import { NoAccessScreen } from "@/components/NoAccessScreen";
import { PayScreen } from "@/features/pay/PayScreen";

export default function Page() {
  return (
    <RequireAccess action="order.view" fallback={<NoAccessScreen />}>
      <PayScreen />
    </RequireAccess>
  );
}
