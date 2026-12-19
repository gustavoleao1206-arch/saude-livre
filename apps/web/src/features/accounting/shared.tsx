"use client";
import { useId, useMemo, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { PageHeader } from "@/components/ds/page-header";
import { GROUPS } from "@/config/navigation";
import { formatMoney } from "@/features/purchases/money";
import { Notice, selectClass } from "@/features/purchases/shared";
import { useSession } from "@/lib/session/session-provider";
import { createAccountingData } from "./data";

/**
 * Telas do Contábil (ADR-0052): são da rede, e nunca de uma unidade. Só valem as permissões dos papéis da rede toda, por
 * isso o gerente de unidade não entra aqui.
 */
export function AccountingPage({
  title,
  description,
  permission,
  children,
}: {
  title: string;
  description: string;
  permission: C.PermissionCode;
  children: ReactNode;
}) {
  const session = useSession();
  return (
    <div className="min-w-0 space-y-6 break-words">
      <PageHeader
        title={title}
        description={description}
        breadcrumb={[{ label: GROUPS.accounting }, { label: title }]}
      />
      {session.networkPermissions.includes(permission) ? (
        <div
          key={`${session.tenant.id}:${session.user.id}:${session.networkPermissions.join()}`}
          className="min-w-0 space-y-6"
        >
          {children}
        </div>
      ) : (
        <EmptyState
          title="Você não tem acesso a esta área"
          description="O Contábil é da rede. Procure o administrador para revisar suas permissões."
        />
      )}
    </div>
  );
}

export function useAccounting() {
  const session = useSession();
  return useMemo(
    () => ({
      session,
      api: createAccountingData(session),
      timezone: session.units[0]?.timezone ?? "America/Maceio",
      can: (permission: C.PermissionCode) => session.networkPermissions.includes(permission),
    }),
    [session],
  );
}

// ---------------------------------------------------------------- valores e meses

export const negative = (value: string) => value.startsWith("-");
/** O sinal de menos de verdade, que o leitor de tela lê. */
export const signedMoney = (value: string) =>
  negative(value) ? `−\u00a0${formatMoney(value.slice(1))}` : formatMoney(value);
/** Saldo de conta de balanço: devedor (positivo) ou credor (negativo). */
export const balanceLabel = (value: string) =>
  C.moneyToCents(value.replace("-", "")) === 0n
    ? formatMoney("0.00")
    : `${formatMoney(value.replace("-", ""))} ${negative(value) ? "C" : "D"}`;

const monthOf = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat("pt-BR", { ...options, timeZone: "UTC" });
  return (month: string) => format.format(new Date(`${month}-15T12:00:00Z`));
};
export const monthLabel = monthOf({ month: "long", year: "numeric" });
export const shortMonth = (month: string) => `${month.slice(5)}/${month.slice(0, 4)}`;
const later = (a: string, b: string) => (a > b ? a : b);
/** Os meses que a tela oferece: do início do Contábil ao mês corrente, do mais novo para o mais antigo. */
export const monthsOf = (c: C.AccountingContext) =>
  C.accountingMonths(c.startMonth, later(c.startMonth, c.currentMonth)).reverse();

export function MonthSelect({
  label = "Mês",
  value,
  months,
  onChange,
  emptyLabel,
}: {
  label?: string;
  value: string;
  months: readonly string[];
  onChange: (month: string) => void;
  emptyLabel?: string;
}) {
  return (
    <Select label={label} value={value} onChange={onChange}>
      {emptyLabel !== undefined && <option value="">{emptyLabel}</option>}
      {months.map((month) => (
        <option key={month} value={month}>
          {monthLabel(month)}
        </option>
      ))}
    </Select>
  );
}

export function Select({
  label,
  value,
  onChange,
  children,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="grid min-w-0 content-start gap-2 text-sm font-medium">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        className={selectClass}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
    </div>
  );
}

// ---------------------------------------------------------------- escopo

/** "empresa:<raiz do CNPJ>" ou "cnpj:<id>": um CNPJ ou a empresa inteira (Matriz e filiais juntas). */
export type Scope = string;
export const scopeQuery = (scope: Scope): { company?: string; legalEntityId?: string } =>
  scope.startsWith("empresa:") ? { company: scope.slice(8) } : { legalEntityId: scope.slice(5) };
export const scopesOf = (c: C.AccountingContext): { value: Scope; label: string }[] =>
  c.companies.flatMap((company) => {
    const prefix = c.companies.length > 1 ? `${company.name} · ` : "";
    const entities = company.legalEntities.map((e) => ({
      value: `cnpj:${e.id}`,
      label: `${e.branch === "matriz" ? "Matriz" : "Filial"} · ${e.name} · ${C.formatCnpj(e.cnpj)}`,
    }));
    return entities.length > 1
      ? [{ value: `empresa:${company.root}`, label: `${prefix}Consolidado (Matriz e filiais)` }, ...entities]
      : entities;
  });
export function ScopeSelect({
  context,
  value,
  onChange,
}: {
  context: C.AccountingContext;
  value: Scope;
  onChange: (scope: Scope) => void;
}) {
  return (
    <Select label="CNPJ" value={value} onChange={onChange}>
      {scopesOf(context).map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </Select>
  );
}

/** O endereço que abre os lançamentos já filtrados: só identificadores do plano e do CNPJ. */
export const entriesHref = (scope: Scope, month: string, accountId?: string) =>
  `/contabil/lancamentos?${new URLSearchParams({ escopo: scope, mes: month, ...(accountId ? { conta: accountId } : {}) }).toString()}`;

/** O escopo e o mês do endereço só valem se existirem nesta rede. */
export const initialFilters = (c: C.AccountingContext, from?: { scope?: string; month?: string }) => {
  const scopes = scopesOf(c);
  const months = monthsOf(c);
  return {
    scope: scopes.find((s) => s.value === from?.scope)?.value ?? scopes[0]?.value ?? "",
    month: months.find((m) => m === from?.month) ?? months[0]!,
  };
};

export function Provisional({ show }: { show: boolean }) {
  return show ? <Notice>Mês em aberto: os valores são calculados agora e podem mudar até o fechamento.</Notice> : null;
}

export function NoCompany() {
  return <EmptyState title="Nenhum CNPJ cadastrado" description="Cadastre o CNPJ da empresa em Administração." />;
}
export const linkClass = "font-medium text-link underline focus-visible:outline-2 focus-visible:outline-ring";
