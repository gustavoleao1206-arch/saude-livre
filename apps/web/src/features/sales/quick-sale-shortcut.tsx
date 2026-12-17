"use client";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { SessionContext } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { idempotencyKey } from "@/lib/api/idempotency";
import { useSession } from "@/lib/session/session-provider";
import { useFrontDesk } from "./rollout";

// Identificadores somente na memória da aba. O destino sempre relê o cadastro e os direitos pela API.
type Shortcut = { origin: string; owner: string; personId: string; saleItemId?: string; expires: number };
let pending: Shortcut | undefined;
const owner = (s: SessionContext) => [s.tenant.id, s.activeUnitId, s.user.id].join(".");
export function readShortcut(session: SessionContext, origin: string) {
  if (pending?.origin === origin && pending.owner === owner(session) && pending.expires > Date.now()) return pending;
}
export function ScheduleDose({
  personId,
  entitlementId,
  label = "Agendar dose",
}: {
  personId: string;
  entitlementId: string;
  label?: string;
}) {
  const session = useSession();
  if (!session.permissions.includes("appointments.manage") || !session.permissions.includes("patients.read"))
    return null;
  return (
    <Link
      prefetch={false}
      className="font-medium text-link underline"
      href={`/agendamentos/novo?entitlementId=${encodeURIComponent(entitlementId)}`}
      onNavigate={() => {
        pending = { origin: "dose:" + entitlementId, owner: owner(session), personId, expires: Date.now() + 120000 };
      }}
    >
      {label}
    </Link>
  );
}
export function SaleShortcut({ personId, saleItemId }: { personId: string; saleItemId?: string }) {
  const enabled = useFrontDesk(),
    session = useSession();
  if (!enabled || !session.permissions.includes("sales.write") || !session.permissions.includes("patients.read"))
    return null;
  return <ShortcutButton personId={personId} saleItemId={saleItemId} />;
}
function ShortcutButton({ personId, saleItemId }: { personId: string; saleItemId?: string }) {
  const session = useSession(),
    router = useRouter();
  return (
    <Button
      variant="outline"
      type="button"
      onClick={() => {
        const origin = idempotencyKey();
        pending = { origin, owner: owner(session), personId, saleItemId, expires: Date.now() + 120000 };
        router.push("/vendas/nova?origem=" + origin);
      }}
    >
      {saleItemId ? "Ver saldo no balcão" : "Nova venda"}
    </Button>
  );
}
