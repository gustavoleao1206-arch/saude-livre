"use client";
import Link from "next/link";
import { useMemo, useState, useCallback, useEffect, useRef, type ReactNode } from "react";
import { useFormContext } from "react-hook-form";
import * as C from "@sl/contracts";
import { PageHeader } from "@/components/ds/page-header";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { createPatientsData } from "@/features/patients/data";
import { createCatalogData } from "@/features/catalog/data";
import { Field, Filter, useDebounced, useLoad, SupplyError, dateTime } from "@/features/purchases/shared";
import { createSalesData } from "./data";
import { createCashData } from "@/features/cash/data";
import { createFinanceData } from "@/features/finance/data";
export * from "@/features/purchases/shared";
export {
  StockForm as CommerceForm,
  Section,
  Result,
  LoadState,
  Table,
  Check,
  optionsFor,
} from "@/features/stock/shared";
export { formatMoney, moneyInput, brazilianMoneySchema, parseBrazilianMoney } from "@/features/purchases/money";

export function CommercePage({
  title,
  children,
  permission = "sales.read",
  finance = false,
}: {
  title: string;
  children: ReactNode;
  permission?: C.PermissionCode;
  finance?: boolean;
}) {
  const session = useSession();
  const allowed = session.permissions.includes(permission);
  const links = finance
    ? [
        ["/financeiro", "Contas"],
        ["/financeiro/saldo-inicial", "Saldo inicial"],
        ["/financeiro/unidade", "Unidade"],
        ["/financeiro/adquirentes", "Adquirentes"],
        ["/financeiro/categorias", "Categorias"],
      ]
    : [
        ["/vendas", "Vendas"],
        ["/vendas/caixa", "Caixa"],
        ["/vendas/aprovacoes", "Aprovações"],
        ["/vendas/precos", "Preços e serviços"],
      ];
  return (
    <div className="min-w-0 space-y-6 [&_button]:h-auto [&_button]:min-h-10 [&_button]:max-w-full [&_button]:whitespace-normal">
      <PageHeader
        title={title}
        description={finance ? "Contas e configuração financeira da rede" : "Vendas e frente de caixa da unidade ativa"}
        breadcrumb={[{ label: finance ? "Gestão" : "Comercial" }, { label: title }]}
      />
      {allowed ? (
        <div
          key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}:${session.permissions.join()}:${session.networkPermissions.join()}`}
          className="space-y-6"
        >
          <nav aria-label={finance ? "Financeiro" : "Vendas e caixa"} className="flex flex-wrap gap-2">
            {links
              .filter(([href]) => href !== "/vendas/aprovacoes" || session.permissions.includes("sales.approve"))
              .filter(([href]) => href !== "/vendas/caixa" || session.permissions.includes("sales.cash.operate"))
              .map(([href, label]) => (
                <Link
                  key={href}
                  href={href!}
                  prefetch={false}
                  className="rounded-lg border px-3 py-2 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {label}
                </Link>
              ))}
          </nav>
          {children}
          {finance && (
            <p className="text-sm text-muted-foreground">
              A receber, a pagar e fluxo de caixa: em construção para a etapa 4b.
            </p>
          )}
        </div>
      ) : (
        <EmptyState
          title="Você não tem acesso a esta área"
          description="Seu papel não permite acessar esta área. Procure o administrador da rede."
        />
      )}
    </div>
  );
}
export function useCommerce() {
  const session = useSession();
  return useMemo(
    () => ({
      session,
      sales: createSalesData(session),
      cash: createCashData(session),
      finance: createFinanceData(session),
      patients: createPatientsData(session),
      catalog: createCatalogData(session),
      unitId: session.activeUnitId!,
      timezone: session.units.find((u) => u.id === session.activeUnitId)?.timezone ?? "America/Maceio",
      can: (p: C.PermissionCode) => session.permissions.includes(p),
      network: (p: C.PermissionCode) => session.networkPermissions.includes(p),
    }),
    [session],
  );
}
export function Stamp({ value }: { value: C.PersonStamp }) {
  const { timezone } = useCommerce();
  return (
    <span>
      {value.name} · {dateTime(value.at, timezone)}
    </span>
  );
}
/** Search uses POST through the patients facade; only names enter the sale's DOM. */
export function PersonField({
  name,
  label,
  beneficiary = false,
}: {
  name: string;
  label: string;
  beneficiary?: boolean;
}) {
  const { patients, can } = useCommerce();
  const { watch, setValue } = useFormContext();
  const selected = watch(name) as string | undefined;
  const [query, setQuery] = useState("");
  const settled = useDebounced(query);
  const state = useLoad(
    useCallback(async () => {
      if (!can("patients.read") || settled.trim().length < 3) return { items: [] as C.PatientSearchResult["items"] };
      return patients.search({ query: settled });
    }, [patients, settled, can]),
  );
  const options = Object.fromEntries(
    (state.data?.items ?? [])
      .filter((p) => p.status === "active" && (!beneficiary || p.isPatient))
      .map((p) => [p.id, p.displayName]),
  );
  const selectedPerson = useLoad(
    useCallback(async () => {
      if (!selected || !can("patients.read")) return null;
      const p = await patients.get(selected);
      return { name: p.displayName, incomplete: !p.cpfHint || !p.phones.length };
    }, [patients, selected, can]),
  );
  if (selected && !options[selected]) options[selected] = selectedPerson.data?.name ?? "Pessoa selecionada no cadastro";
  return (
    <div className="space-y-2">
      <Filter label={`Buscar ${label.toLocaleLowerCase("pt-BR")} por nome`} value={query} onChange={setQuery} />
      <p className="text-xs text-muted-foreground">Digite pelo menos 3 letras. Apenas o nome é mostrado nesta venda.</p>
      <SupplyError error={state.error} reload={state.reload} />
      <SupplyError error={selectedPerson.error} reload={selectedPerson.reload} />
      {!beneficiary && selectedPerson.data?.incomplete && (
        <p role="alert" className="text-sm text-danger">
          Complete CPF e telefone no cadastro do pagador.{" "}
          <Link href="/pacientes" className="underline">
            Completar cadastro
          </Link>
        </p>
      )}
      {!can("patients.read") ? (
        <p>Seu papel precisa da consulta de pacientes para selecionar uma pessoa.</p>
      ) : (
        <Field name={name} label={label} options={options} required />
      )}
      {selected && (
        <Button type="button" variant="ghost" onClick={() => setValue(name, "")}>
          Limpar {label.toLocaleLowerCase("pt-BR")}
        </Button>
      )}
    </div>
  );
}
export const bankLabels: Record<C.BankConfirmation, string> = {
  pending: "A confirmar pelo banco",
  confirmed: "Confirmado pelo banco",
  not_applicable: "Confirmação bancária não se aplica",
};

/** Array-level contract errors need an accessible target alongside their item fields. */
export function GroupError({ name }: { name: string }) {
  const { getFieldState, formState } = useFormContext();
  const message = getFieldState(name, formState).error?.message;
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (message) ref.current?.focus();
  }, [message]);
  return message ? (
    <p ref={ref} role="alert" tabIndex={-1} className="rounded-lg border border-danger p-3 text-sm text-danger">
      {message}
    </p>
  ) : null;
}
