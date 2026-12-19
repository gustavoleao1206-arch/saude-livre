"use client";
import Link from "next/link";
import { GROUPS } from "@/config/navigation";
import { useMemo, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { PageHeader } from "@/components/ds/page-header";
import { EmptyState } from "@/components/ds/empty-state";
import { useSession } from "@/lib/session/session-provider";
import { SupplyBadge } from "@/features/purchases/shared";
import { createFiscalData } from "./data";
export {
  useLoad,
  useCursor,
  ListState,
  SupplyError,
  Filter,
  Modal,
  Field,
  dateTime,
} from "@/features/purchases/shared";
export { Section, Result, LoadState, Table } from "@/features/stock/shared";
export { formatMoney } from "@/features/purchases/money";
export const fiscalSessionKey = (s: C.SessionContext) =>
  `${s.tenant.id}:${s.user.id}:${s.activeUnitId}:${s.permissions.join()}:${s.networkPermissions.join()}`;
export function useFiscal() {
  const session = useSession();
  return useMemo(
    () => ({
      session,
      api: createFiscalData(session),
      unitId: session.activeUnitId!,
      timezone: session.units.find((u) => u.id === session.activeUnitId)?.timezone ?? "America/Maceio",
      canWriteAt: (unitId: string) =>
        session.networkPermissions.includes("fiscal.write") ||
        (session.activeUnitId === unitId && session.permissions.includes("fiscal.write")),
    }),
    [session],
  );
}
export function FiscalPage({
  title,
  settings = false,
  distribution = false,
  inbound = false,
  credits = false,
  advance = false,
  children,
}: {
  title: string;
  settings?: boolean;
  /** Notas do Ambiente Nacional: são do CNPJ, e não da unidade, por isso pedem `fiscal.read` num vínculo de rede. */
  distribution?: boolean;
  /** Notas de entrada em XML (ADR-0054): as NF-e que chegam aos CNPJs que o usuário acompanha. */
  inbound?: boolean;
  /** Créditos de CBS e IBS das compras (ADR-0054 §14), dos CNPJs que o usuário acompanha. */
  credits?: boolean;
  /** CBS e IBS do pagamento antecipado (ADR-0055 §3), dos CNPJs que o usuário acompanha. */
  advance?: boolean;
  children: ReactNode;
}) {
  const session = useSession();
  const manage = session.networkPermissions.includes("fiscal.settings.manage");
  const read = session.permissions.includes("fiscal.read");
  const networkRead = session.networkPermissions.includes("fiscal.read");
  return (
    <div className="min-w-0 space-y-6 break-words [&_button]:h-auto [&_button:not([role=switch])]:min-h-10 [&_button]:max-w-full [&_button]:whitespace-normal">
      <PageHeader
        title={title}
        description={
          distribution
            ? "Notas de cada CNPJ no Ambiente Nacional da NFS-e"
            : inbound
              ? "NF-e de compra e de transferência, com os impostos de cada item"
              : credits
                ? "O que as notas de compra sugerem, e o que o Financeiro confirmou"
                : advance
                  ? "O imposto do que foi pago antes da dose, e o acerto quando ela é aplicada"
                  : "Notas de serviço das vendas e das doses de pacote"
        }
        breadcrumb={[{ label: GROUPS.fiscal }, { label: title }]}
      />
      {(settings ? manage : distribution ? networkRead : read) ? (
        <div key={fiscalSessionKey(session)} className="min-w-0 space-y-6">
          <nav aria-label="Fiscal" className="flex flex-wrap gap-3">
            {read && (
              <Link
                className="rounded-lg border px-3 py-2 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                href="/fiscal"
              >
                Notas emitidas
              </Link>
            )}
            {read && (
              <Link
                className="rounded-lg border px-3 py-2 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                href="/fiscal/entradas"
              >
                Notas de entrada (XML)
              </Link>
            )}
            {read && (
              <Link
                className="rounded-lg border px-3 py-2 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                href="/fiscal/creditos"
              >
                Créditos de CBS e IBS
              </Link>
            )}
            {read && (
              <Link
                className="rounded-lg border px-3 py-2 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                href="/fiscal/antecipacao"
              >
                Antecipação de CBS e IBS
              </Link>
            )}
            {networkRead && (
              <Link
                className="rounded-lg border px-3 py-2 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                href="/fiscal/emitidas-e-recebidas"
              >
                Emitidas e recebidas
              </Link>
            )}
            {manage && (
              <Link
                className="rounded-lg border px-3 py-2 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                href="/fiscal/configuracao"
              >
                Configuração fiscal
              </Link>
            )}
          </nav>
          {children}
        </div>
      ) : (
        <EmptyState
          title="Você não tem acesso a esta área"
          description="Procure o administrador da rede para revisar suas permissões."
        />
      )}
    </div>
  );
}
export function FiscalBadges({ document: d }: { document: C.FiscalDocument }) {
  return (
    <div className="flex flex-wrap gap-2">
      <SupplyBadge warning={d.status === "rejected"}>
        {d.rejection?.code === "NFSE-CONFERIR" || (d.status === "rejected" && d.rejection?.code === "NFSE-FILA-ANTIGA")
          ? "A conferir"
          : C.FISCAL_DOCUMENT_STATUS_LABELS[d.status]}
      </SupplyBadge>
      {d.environment && (
        <SupplyBadge warning={d.environment !== "production"}>
          {d.environment === "simulated"
            ? "Simulação — sem valor fiscal"
            : d.environment === "homologation"
              ? "Produção Restrita — sem valor fiscal"
              : C.FISCAL_ENVIRONMENT_LABELS[d.environment]}
        </SupplyBadge>
      )}
      {d.review && <SupplyBadge warning>Conferir com a venda</SupplyBadge>}
    </div>
  );
}
export const rateLabel = (value: string) =>
  `${new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2 }).format(Number(value))}%`;
