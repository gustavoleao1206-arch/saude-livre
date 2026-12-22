"use client";
import Link from "next/link";
import type { SaleContext } from "@sl/contracts";
import { useCommerce } from "@/features/sales/shared";
import { ScheduleDose } from "@/features/sales/quick-sale-shortcut";
import { usable } from "@/features/sales/pdv/doses";
import { Button } from "@/components/ui/button";
import { usePackageWorkspace } from "./rollout";

/** Apenas navega com o direito original. O caixa não consome a dose nem confirma nova operação. */
export function UsePackageDose({
  personId,
  rights,
  use,
}: {
  personId: string;
  rights: SaleContext["entitlements"];
  /** (ADR-0063) Troca a cobrança nova pela dose já paga, no mesmo atendimento. */
  use?: (id: string) => void;
}) {
  const enabled = usePackageWorkspace();
  const { can } = useCommerce();
  const eligible = rights.filter(
    (d) => d.package && !d.package.expired && ["pending", "scheduled", "reserved"].includes(d.status),
  );
  if (!(enabled || use) || !can("patients.read") || !eligible.length) return null;
  return (
    <details className="rounded-lg border bg-muted/50 px-3 text-sm">
      <summary className="cursor-pointer py-3 font-medium text-link">Usar dose do pacote</summary>
      <p className="pb-3">
        {use
          ? "Esta pessoa já tem a dose contratada. Usar tira a nova cobrança deste item."
          : "Confira o direito contratado antes de cobrar. Para usar uma dose, remova a nova cobrança do carrinho."}
      </p>
      {eligible.map((d) => (
        <div key={d.id} className="space-y-2 border-t py-3">
          <p>
            <strong>{d.package!.packageName}</strong> · {d.vaccineName}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {use && usable(d) && (
              <Button size="sm" onClick={() => use(d.id)}>
                Usar sem cobrar
              </Button>
            )}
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
