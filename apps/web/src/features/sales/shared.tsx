"use client";
import { DeskShell } from "./desk-shell";
import { PdvShell } from "./pdv/shell";
import { GROUPS } from "@/config/navigation";
import { FinanceFrame, FinanceGate } from "@/features/finance/workspace/frame";
import { useFinanceView } from "@/features/finance/workspace/rollout";
import { useDeskView } from "./rollout";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/ds/form-field";
import { useMemo, useState, useCallback, useEffect, useRef, type ReactNode } from "react";
import { useFormContext } from "react-hook-form";
import * as C from "@sl/contracts";
import { PageHeader } from "@/components/ds/page-header";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { createPatientsData } from "@/features/patients/data";
import { createCatalogData } from "@/features/catalog/data";
import { Filter, useDebounced, useLoad, SupplyError, dateTime } from "@/features/purchases/shared";
import { createSalesData } from "./data";
import { createCashData } from "@/features/cash/data";
import { createCompaniesData } from "@/features/companies/data";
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
  consult = false,
}: {
  title: string;
  children: ReactNode;
  permission?: C.PermissionCode;
  finance?: boolean;
  /** (ADR-0062) Consulta de preços: a unidade em destaque e os atalhos de venda e caixa com menos peso. */
  consult?: boolean;
}) {
  const session = useSession();
  const pathname = usePathname();
  const allowed = session.permissions.includes(permission);
  const companies = permission.startsWith("companies.");
  const cash = permission === "sales.cash.operate";
  const view = useDeskView();
  const financeView = useFinanceView();
  const Shell = view.pdv ? PdvShell : DeskShell;
  if (view.enabled && allowed && !companies && !finance)
    return (
      <Shell
        key={[
          session.tenant.id,
          session.user.id,
          session.activeUnitId,
          session.permissions.join(),
          session.networkPermissions.join(),
        ].join(":")}
        title={title}
        consult={consult}
      >
        {children}
      </Shell>
    );
  // (ADR-0064) Com a tela nova do Financeiro, a navegação fica só no menu lateral; o conteúdo da página é o mesmo.
  if (finance && financeView.enabled)
    return (
      <FinanceGate title={title} permission={permission}>
        <FinanceFrame title={title} toggle={false}>
          <div className="space-y-6">{children}</div>
        </FinanceFrame>
      </FinanceGate>
    );
  const links = companies
    ? [
        ["/empresas", "Empresas"],
        ["/empresas/contratos", "Contratos"],
      ]
    : finance
      ? [
          ["/financeiro", "Fluxo de caixa"],
          ["/financeiro/receber", "A receber"],
          ["/financeiro/pagar", "A pagar"],
          ["/financeiro/adiantamentos", "Adiantamento de clientes"],
          ["/financeiro/despesas-fixas", "Despesas fixas"],
          ["/financeiro/contas", "Contas e extratos"],
          ["/financeiro/transferencias", "Transferências"],
          ["/financeiro/conciliacao", "Conciliação"],
          ["/financeiro/configuracoes", "Configurações"],
          ...(session.networkPermissions.includes("finance.read")
            ? [["/financeiro/acerto-entre-cnpjs", "Acerto entre CNPJs"]]
            : []),
          ...(view.pdv
            ? [["/financeiro/caixas", "Gestão de caixas"]]
            : !session.permissions.includes("sales.approve") &&
                (session.permissions.includes("finance.read") || session.permissions.includes("finance.write"))
              ? [["/vendas/aprovacoes", "Conferência de caixas"]]
              : []),
        ]
      : cash
        ? [
            ["/caixa", "Frente de caixa"],
            ...(session.permissions.includes("sales.read") ? [["/vendas", "Vendas"]] : []),
          ]
        : [
            ["/vendas", "Vendas"],
            ["/vendas/relatorios", "Relatórios"],
            ["/caixa", "Frente de caixa"],
            ["/vendas/aprovacoes", "Aprovações"],
            ["/vendas/precos", "Preços e serviços"],
          ];
  return (
    <div className="min-w-0 space-y-6 [&_button]:h-auto [&_button]:min-h-10 [&_button]:max-w-full [&_button]:whitespace-normal">
      <PageHeader
        title={title}
        description={
          consult
            ? `Unidade ${session.units.find((u) => u.id === session.activeUnitId)?.name ?? ""}`
            : companies
              ? "Empresas clientes e contratos da rede"
              : finance
                ? "Movimentos, títulos e planejamento financeiro"
                : cash
                  ? "Abertura, recebimentos e fechamento do caixa da unidade ativa"
                  : "Vendas da unidade ativa"
        }
        breadcrumb={[{ label: finance || cash ? GROUPS.finance : GROUPS.commercial }, { label: title }]}
        actions={
          finance && financeView.available ? (
            <Button variant="outline" onClick={financeView.toggle}>
              Voltar à tela nova
            </Button>
          ) : undefined
        }
      />
      {allowed ? (
        <div
          key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}:${session.permissions.join()}:${session.networkPermissions.join()}`}
          className="space-y-6"
        >
          <nav
            aria-label={
              companies ? "Empresas e contratos" : finance ? "Financeiro" : cash ? "Frente de caixa" : "Vendas"
            }
            className="flex flex-wrap gap-2"
          >
            {links
              .filter(
                ([href]) =>
                  href !== "/vendas/aprovacoes" ||
                  session.permissions.includes("sales.approve") ||
                  session.permissions.includes("finance.read") ||
                  session.permissions.includes("finance.write"),
              )
              .filter(([href]) => href !== "/caixa" || session.permissions.includes("sales.cash.operate"))
              .filter(([href]) => href !== "/vendas/relatorios" || session.permissions.includes("sales.read"))
              .map(([href, label]) => (
                <Link
                  key={href}
                  href={href!}
                  aria-current={pathname === href ? "page" : undefined}
                  prefetch={false}
                  className="rounded-lg border px-3 py-2 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {label}
                </Link>
              ))}
          </nav>
          {pathname === "/vendas" && view.available && (
            <Button variant="outline" onClick={view.toggle}>
              Voltar ao novo balcão
            </Button>
          )}
          {children}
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
      companies: createCompaniesData(session),
      patients: createPatientsData(session),
      catalog: createCatalogData(session),
      unitId: session.activeUnitId!,
      timezone: session.units.find((u) => u.id === session.activeUnitId)?.timezone ?? "America/Maceio",
      can: (p: C.PermissionCode) => session.permissions.includes(p),
      canAt: (unitId: string | null, p: C.PermissionCode) =>
        session.networkPermissions.includes(p) || (unitId === session.activeUnitId && session.permissions.includes(p)),
      network: (p: C.PermissionCode) => session.networkPermissions.includes(p),
    }),
    [session],
  );
}
export function Stamp({ value, unitId }: { value: C.PersonStamp; unitId?: string }) {
  const { timezone: activeTimezone, session } = useCommerce();
  const timezone = session.units.find((u) => u.id === unitId)?.timezone ?? activeTimezone;
  return (
    <span>
      {value.name || "Sistema"} · {dateTime(value.at, timezone)}
    </span>
  );
}
/** Search uses POST through the patients facade; only names enter the sale's DOM. */
export function PersonField({
  name,
  label,
  beneficiary = false,
  initialPerson,
}: {
  name: string;
  label: string;
  beneficiary?: boolean;
  initialPerson?: C.SaleItem["beneficiary"];
}) {
  const { patients, can } = useCommerce();
  const { watch, setValue, control } = useFormContext();
  const selected = watch(name) as string | undefined;
  const [query, setQuery] = useState("");
  const settled = useDebounced(query);
  const state = useLoad(
    useCallback(async () => {
      if (!can("patients.read") || settled.trim().length < 3) return { items: [] as C.PatientSearchResult["items"] };
      return patients.search({ query: settled });
    }, [patients, settled, can]),
  );
  const [chosen, setChosen] = useState<C.PatientListItem | null>(null);
  const results = (state.data?.items ?? []).filter((p) => p.status === "active" && (!beneficiary || p.isPatient));
  const options = results.map((p) => ({ value: p.id, label: p.displayName }));
  if (selected && !options.some((p) => p.value === selected))
    options.push({
      value: selected,
      label:
        chosen?.id === selected
          ? chosen.displayName
          : initialPerson?.personId === selected
            ? initialPerson.name
            : "Pessoa selecionada",
    });
  return (
    <div className="space-y-2">
      <Filter label={`Buscar ${label.toLocaleLowerCase("pt-BR")} por nome`} value={query} onChange={setQuery} />
      <p className="text-xs text-muted-foreground">Digite pelo menos 3 letras. Apenas o nome é mostrado nesta venda.</p>
      <SupplyError error={state.error} reload={state.reload} />
      <p role="status" aria-live="polite">
        {results.length} resultados encontrados.
      </p>
      {!beneficiary && chosen && chosen.id === selected && chosen.cpfHint === null && (
        <p role="alert" className="text-sm text-danger">
          Pagador sem CPF no cadastro
        </p>
      )}
      {!can("patients.read") ? (
        <p>Seu papel precisa da consulta de pacientes para selecionar uma pessoa.</p>
      ) : (
        <FormField control={control} name={name} label={label}>
          {(field, a11y) => (
            <div {...a11y} tabIndex={-1} ref={field.ref}>
              <Combobox
                label={label}
                options={options}
                value={selected ?? ""}
                onChange={(value) => {
                  setChosen(results.find((p) => p.id === value) ?? null);
                  field.onChange(value);
                }}
              />
            </div>
          )}
        </FormField>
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

/** Sensitive input stays local and never enables browser autofill. */
export function PixKeyField({ help }: { help?: string }) {
  const { control } = useFormContext();
  return (
    <FormField
      control={control}
      name="pixKey"
      label="Chave PIX do pagador"
      help={["CPF, CNPJ, telefone com +55, e-mail ou chave aleatória.", help].filter(Boolean).join(" ")}
    >
      {(field, a11y) => <Input {...field} {...a11y} value={field.value ?? ""} autoComplete="off" />}
    </FormField>
  );
}
