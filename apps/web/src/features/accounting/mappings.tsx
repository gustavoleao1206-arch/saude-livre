"use client";
import { useCallback, useId, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ResponsiveFinanceTable } from "@/features/finance/shared";
import { selectClass, SupplyBadge, SupplyError, useLoad } from "@/features/purchases/shared";
import { LoadState, Result, Section } from "@/features/stock/shared";
import { useAccounting } from "./shared";

interface Choice {
  accountId: string;
  costCenterId: string;
}
type Target = C.AccountingMappingsUpdateRequest["items"][number]["target"];

/** A conta contábil de cada categoria, caixa e banco. Nada muda sozinho: a pessoa aplica a sugestão e salva. */
export function Mappings() {
  const { api } = useAccounting();
  const accounts = useLoad(useCallback(() => api.accounts(), [api]));
  const centers = useLoad(useCallback(() => api.costCenters(), [api]));
  const mappings = useLoad(useCallback(() => api.mappings(), [api]));
  const [fresh, setFresh] = useState<C.AccountingMappings>();
  if (!accounts.data || !centers.data || !mappings.data)
    return <LoadState state={[accounts, centers, mappings].find((s) => s.error) ?? mappings} />;
  return (
    <Editor
      data={fresh ?? mappings.data}
      accounts={accounts.data.items.filter((a) => a.postable && a.status === "active")}
      centers={centers.data.items.filter((c) => c.status === "active")}
      onSaved={setFresh}
    />
  );
}

function Editor({
  data,
  accounts,
  centers,
  onSaved,
}: {
  data: C.AccountingMappings;
  accounts: readonly C.AccountingAccount[];
  centers: readonly C.AccountingCostCenter[];
  onSaved: (data: C.AccountingMappings) => void;
}) {
  const { api, can } = useAccounting();
  const manage = can("accounting.manage");
  const [draft, setDraft] = useState<Record<string, Choice & { target: Target }>>({});
  const [onlyPending, setOnlyPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState({ text: "", key: 0 });
  const latch = useRef(false);
  const id = useId();
  const saved = (row: { account: C.AccountingAccountRef | null; costCenter?: { id: string } | null }): Choice => ({
    accountId: row.account?.id ?? "",
    costCenterId: row.costCenter?.id ?? "",
  });
  const choose = (target: Target, rowId: string, current: Choice, next: Choice) =>
    setDraft((d) => {
      const rest = Object.fromEntries(Object.entries(d).filter(([key]) => key !== rowId));
      return next.accountId === current.accountId && next.costCenterId === current.costCenterId
        ? rest
        : { ...rest, [rowId]: { ...next, target } };
    });
  const pending = data.categories.filter((c) => c.unclassified);
  const suggested = data.categories.filter((c) => c.suggestion && !c.account && !draft[c.id]);
  const changes = Object.entries(draft);
  async function save() {
    if (latch.current || !changes.length) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    try {
      let last: C.AccountingMappings = data;
      for (let at = 0; at < changes.length; at += C.ACCOUNTING_MAPPING_BATCH)
        last = await api.updateMappings({
          items: changes.slice(at, at + C.ACCOUNTING_MAPPING_BATCH).map(([rowId, c]) => ({
            target: c.target,
            id: rowId,
            accountId: c.accountId || null,
            costCenterId: c.costCenterId || null,
          })),
        });
      setDraft({});
      onSaved(last);
      setNotice({
        text: changes.length === 1 ? "1 vínculo salvo." : `${changes.length} vínculos salvos.`,
        key: Date.now(),
      });
    } catch (error) {
      setError(error);
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  const categories = data.categories.filter((c) => !onlyPending || c.unclassified || draft[c.id]);
  const balance = accounts.filter((a) => a.section === "asset" || a.section === "liability");
  return (
    <div className="space-y-6">
      <Section title="Categorias do Financeiro">
        <p className="text-sm text-muted-foreground">
          {pending.length
            ? `${pending.length === 1 ? "1 categoria cai" : `${pending.length} categorias caem`} em conta “a classificar”: o fechamento do mês cobra.`
            : "Todas as categorias têm conta."}{" "}
          O vínculo novo vale para os meses abertos.
        </p>
        <Result focusKey={notice.key || undefined}>{notice.text}</Result>
        <SupplyError error={error} />
        <div className="flex flex-wrap items-center gap-4">
          <label htmlFor={id} className="flex min-h-11 items-center gap-3 text-sm font-medium">
            <input
              id={id}
              type="checkbox"
              className="size-4 accent-primary"
              checked={onlyPending}
              onChange={(event) => setOnlyPending(event.target.checked)}
            />
            Só as que faltam
          </label>
          {manage && !!suggested.length && (
            <Button
              variant="outline"
              onClick={() =>
                setDraft((d) => ({
                  ...d,
                  ...Object.fromEntries(
                    suggested.map((c) => [
                      c.id,
                      { target: "category" as const, accountId: c.suggestion!.id, costCenterId: "" },
                    ]),
                  ),
                }))
              }
            >
              Usar {suggested.length === 1 ? "a sugestão" : `as ${suggested.length} sugestões`}
            </Button>
          )}
        </div>
        {categories.length ? (
          <ResponsiveFinanceTable
            caption="Conta contábil de cada categoria"
            labels={["Categoria", "Conta contábil", "Centro de custo"]}
          >
            {categories.map((c) => {
              const current = saved(c);
              const value = draft[c.id] ?? current;
              return (
                <tr key={c.id}>
                  <td>
                    <span className="font-medium">{c.name}</span>
                    <span className="block text-muted-foreground">
                      {c.direction === "income" ? "Receita" : "Despesa"}
                      {c.parentName ? ` · ${c.parentName}` : ""}
                      {c.status === "inactive" ? " · inativa" : ""}
                    </span>
                    {draft[c.id] ? (
                      <SupplyBadge>Para salvar</SupplyBadge>
                    ) : (
                      c.unclassified && <SupplyBadge warning>Sem conta</SupplyBadge>
                    )}
                  </td>
                  <td>
                    <AccountSelect
                      label={`Conta de ${c.name}`}
                      accounts={accounts}
                      value={value.accountId}
                      fallback={`Padrão: ${c.account ? "conta a classificar" : c.effective.name}`}
                      disabled={!manage || busy}
                      onChange={(accountId) =>
                        choose("category", c.id, current, {
                          accountId,
                          costCenterId: accountId ? value.costCenterId : "",
                        })
                      }
                    />
                    {c.suggestion && !value.accountId && (
                      <span className="mt-1 block text-sm text-muted-foreground">
                        Sugestão: {c.suggestion.code} {c.suggestion.name}
                      </span>
                    )}
                  </td>
                  <td>
                    <select
                      aria-label={`Centro de custo de ${c.name}`}
                      className={selectClass}
                      value={value.costCenterId}
                      disabled={!manage || busy || !value.accountId}
                      onChange={(event) =>
                        choose("category", c.id, current, { ...value, costCenterId: event.target.value })
                      }
                    >
                      <option value="">A unidade da conta</option>
                      {centers.map((center) => (
                        <option key={center.id} value={center.id}>
                          {center.name}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              );
            })}
          </ResponsiveFinanceTable>
        ) : (
          <p role="status" className="text-sm">
            Nenhuma categoria para mostrar.
          </p>
        )}
      </Section>
      <Section title="Caixas e bancos">
        <ResponsiveFinanceTable
          caption="Conta contábil de cada caixa e banco"
          labels={["Caixa ou banco", "Conta contábil"]}
        >
          {data.financeAccounts.map((f) => {
            const current = saved(f);
            const value = draft[f.id] ?? current;
            return (
              <tr key={f.id}>
                <td>
                  <span className="font-medium">{f.name}</span>
                  <span className="block text-muted-foreground">
                    {f.legalEntityName}
                    {f.status === "inactive" ? " · inativa" : ""}
                  </span>
                  {draft[f.id] && <SupplyBadge>Para salvar</SupplyBadge>}
                </td>
                <td>
                  <AccountSelect
                    label={`Conta de ${f.name}`}
                    accounts={balance}
                    value={value.accountId}
                    fallback={f.account ? "Padrão do CRM" : `Padrão: ${f.effective.name}`}
                    disabled={!manage || busy}
                    onChange={(accountId) => choose("finance_account", f.id, current, { accountId, costCenterId: "" })}
                  />
                </td>
              </tr>
            );
          })}
        </ResponsiveFinanceTable>
      </Section>
      {manage && !!changes.length && (
        <div className="surface sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 p-4 shadow-lg">
          <p role="status" className="text-sm font-medium">
            {changes.length === 1 ? "1 vínculo para salvar" : `${changes.length} vínculos para salvar`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setDraft({})}>
              Descartar
            </Button>
            <Button loading={busy} disabled={busy} onClick={() => void save()}>
              Salvar vínculos
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** As contas que recebem lançamento, separadas pela seção. */
function AccountSelect({
  label,
  accounts,
  value,
  fallback,
  disabled,
  onChange,
}: {
  label: string;
  accounts: readonly C.AccountingAccount[];
  value: string;
  fallback: string;
  disabled: boolean;
  onChange: (accountId: string) => void;
}) {
  return (
    <select
      aria-label={label}
      className={selectClass}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{fallback}</option>
      {C.ACCOUNTING_SECTIONS.map((section) => {
        const mine = accounts.filter((a) => a.section === section);
        return mine.length ? (
          <optgroup key={section} label={C.ACCOUNTING_SECTION_LABELS[section]}>
            {mine.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.name}
              </option>
            ))}
          </optgroup>
        ) : null;
      })}
    </select>
  );
}
