"use client";
import Link from "next/link";
import type { SaleContext } from "@sl/contracts";
import { useCommerce } from "@/features/sales/shared";
import { ScheduleDose } from "@/features/sales/quick-sale-shortcut";
import { usePackageWorkspace } from "./rollout";

/** Apenas navega com o direito original. O caixa não consome a dose nem confirma nova operação. */
export function UsePackageDose({ personId, rights }: { personId: string; rights: SaleContext["entitlements"] }) {
  const enabled = usePackageWorkspace();
  const { can } = useCommerce();
  const eligible = rights.filter(
    (d) => d.package && !d.package.expired && ["pending", "scheduled", "reserved"].includes(d.status),
  );
  if (!enabled || !can("patients.read") || !eligible.length) return null;
  return (
    <details className="rounded-lg border bg-muted/50 px-3 text-sm">
      <summary className="cursor-pointer py-3 font-medium text-link">Usar dose do pacote</summary>
      <p className="pb-3">
        Confira o direito contratado antes de cobrar. Para usar uma dose, remova a nova cobrança do carrinho.
      </p>
      {eligible.map((d) => (
        <div key={d.id} className="space-y-2 border-t py-3">
          <p>
            <strong>{d.package!.packageName}</strong> · {d.vaccineName}
          </p>
          <div className="flex flex-wrap gap-3">
            {d.saleId && can("sales.read") && (
              <Link href={"/vendas/" + d.saleId} prefetch={false} className="text-link underline">
                Venda {d.saleNumber}
              </Link>
            )}
            {d.status === "pending" && <ScheduleDose personId={personId} entitlementId={d.id} />}
            {d.status !== "pending" && <span>Já agendada</span>}
            {d.paid === false && <span>Conferir pagamento antes da aplicação</span>}
            {can("applications.write") && d.paid !== false && (
              <Link href={"/aplicacoes?entitlementId=" + d.id} prefetch={false} className="text-link underline">
                Abrir sala
              </Link>
            )}
          </div>
        </div>
      ))}
    </details>
  );
}
