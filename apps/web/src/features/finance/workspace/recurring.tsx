"use client";
import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { allPages, Modal, Stamp, useCommerce, useLoad } from "@/features/sales/shared";
import { DocumentTitleFlow } from "../documents/flow";
import {
  RECURRING_TASK_LABELS,
  RecurringActions,
  RecurringForm,
  RecurringTaskDialog,
  useRecurringTasks,
  type RecurringTask,
} from "../recurring";
import { useFinanceOptions, type FinanceOptions } from "../title-form";
import { FinanceFrame, FinanceGate } from "./frame";
import { situation } from "./title-view";
import {
  AppliedFilters,
  Cell,
  Chip,
  Choice,
  DataTable,
  Details,
  Drawer,
  Facts,
  ListFooter,
  Loading,
  Metrics,
  Money,
  Panel,
  plural,
  Problem,
  Row,
  SearchBox,
  shortDate,
  Toolbar,
  type Tone,
} from "./ui";
import { oneOf, useFinanceScope, useFinanceUrl, useRemembered, validId } from "./url";

const tones: Record<C.FinanceRecurringStatus, Tone> = {
  active: "success",
  pending_approval: "warning",
  paused: "info",
  draft: "neutral",
  ended: "neutral",
  cancelled: "neutral",
};
const LIVE: readonly C.FinanceRecurringStatus[] = ["active", "pending_approval", "paused", "draft"];
const day = (r: C.FinanceRecurringPayable) => Number(r.firstDueOn.slice(8));
const every = (r: C.FinanceRecurringPayable) => `Todo mês, dia ${day(r)}${day(r) > 28 ? " (ou o último do mês)" : ""}`;
export const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const total = (items: readonly C.FinanceRecurringPayable[]) =>
  C.centsToMoney(items.reduce((n, r) => n + C.moneyToCents(r.amount), 0n));

export function RecurringWorkspace() {
  return (
    <FinanceGate title="Despesas fixas">
      <Recurring />
    </FinanceGate>
  );
}
function Recurring() {
  const { finance, session, canAt } = useCommerce();
  const scope = useFinanceScope();
  const { params, update } = useFinanceUrl();
  const options = useFinanceOptions();
  const [search, setSearch] = useRemembered("recurring");
  const [creating, setCreating] = useState(false);
  const { unitId } = scope;
  const state = useLoad(
    useCallback(
      () => allPages((cursor) => finance.recurringPayables({ unitId: unitId ?? undefined, cursor, limit: 100 })),
      [finance, unitId],
    ),
  );
  const status = oneOf([...C.FINANCE_RECURRING_STATUSES, "todas"] as const, params.get("status"));
  const all = useMemo(() => state.data ?? [], [state.data]);
  const needle = plain(search.trim());
  const items = useMemo(
    () =>
      all
        .filter((r) => (status === "todas" ? true : status ? r.status === status : LIVE.includes(r.status)))
        .filter(
          (r) => !needle || plain(`${r.counterparty.name} ${r.description} ${r.documentNumber ?? ""}`).includes(needle),
        )
        .sort((a, b) => (a.nextDueOn ?? "9999").localeCompare(b.nextDueOn ?? "9999")),
    [all, status, needle],
  );
  const opened = validId(params.get("despesa"));
  const of = (s: C.FinanceRecurringStatus) => all.filter((r) => r.status === s);
  const clear = () => {
    setSearch("");
    update({ status: null });
  };
  const list = {
    items,
    busy: state.loading,
    error: state.error,
    next: null,
    more: () => {},
    reload: state.reload,
  };
  return (
    <FinanceFrame
      title="Despesas fixas"
      scoped
      description="A regra gera uma conta por mês em Contas a pagar"
      action={
        canAt(session.activeUnitId, "finance.write") && (
          <Button disabled={!options.data} onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" />
            Nova despesa fixa
          </Button>
        )
      }
    >
      <Problem state={options} />
      <Metrics
        label="Despesas fixas por situação"
        items={(
          [
            ["active", "Ativas, por mês"],
            ["pending_approval", "Esperando aprovação"],
            ["paused", "Pausadas"],
            ["draft", "Rascunhos"],
          ] as const
        ).map(([key, label]) => ({
          key,
          label,
          value: state.data ? <Money value={total(of(key))} /> : <span className="text-muted-foreground">…</span>,
          hint: state.data ? plural(of(key).length, "despesa", "despesas") : "\u00a0",
          tone: of(key).length ? tones[key] : "neutral",
          active: status === key,
          onSelect: () => update({ status: status === key ? null : key }),
        }))}
      />
      <div className="space-y-2">
        <Toolbar>
          <SearchBox
            label="Buscar despesa fixa"
            placeholder="Fornecedor ou descrição"
            value={search}
            onChange={setSearch}
          />
          <Choice
            label="Situação"
            value={status ?? ""}
            options={[
              ["", "Em uso"],
              ...C.FINANCE_RECURRING_STATUSES.map((s) => [s, C.FINANCE_RECURRING_STATUS_LABELS[s]] as const),
              ["todas", "Todas"],
            ]}
            onChange={(v) => update({ status: v || null })}
          />
        </Toolbar>
        <AppliedFilters
          items={
            status
              ? [
                  {
                    key: "status",
                    label: status === "todas" ? "Todas" : C.FINANCE_RECURRING_STATUS_LABELS[status],
                    onRemove: () => update({ status: null }),
                  },
                ]
              : []
          }
          onClear={clear}
        />
      </div>
      <Panel>
        {items.length > 0 && (
          <DataTable
            caption="Despesas fixas"
            columns={[
              { label: "Próximo vencimento", kind: "date" },
              { label: "Fornecedor e despesa", kind: "main" },
              { label: "Repete", kind: "date" },
              { label: "Valor", kind: "money" },
              { label: "Situação", kind: "aux" },
              { label: "Ação", kind: "action" },
            ]}
          >
            {items.map((r) => (
              <Row key={r.id} data-open={opened === r.id}>
                <Cell kind="date" label={r.nextDueOn ? "Próximo vencimento" : undefined}>
                  <span className="font-medium">{r.nextDueOn ? shortDate(r.nextDueOn) : "Não gera mais"}</span>
                </Cell>
                <Cell kind="main">
                  <button
                    type="button"
                    onClick={() => update({ despesa: r.id })}
                    className="text-left font-semibold break-words underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {r.counterparty.name}
                    <span className="sr-only">: abrir {r.description}</span>
                  </button>
                  <span className="block text-xs break-words text-muted-foreground">
                    {[r.description, scope.all && r.unitName].filter(Boolean).join(" · ")}
                  </span>
                </Cell>
                <Cell kind="date">{every(r)}</Cell>
                <Cell kind="money" lead className="font-semibold">
                  <Money value={r.amount} />
                </Cell>
                <Cell kind="aux">
                  <Chip tone={tones[r.status]}>{C.FINANCE_RECURRING_STATUS_LABELS[r.status]}</Chip>
                </Cell>
                <Cell kind="action">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-9 px-3"
                    aria-label={`Abrir: ${r.counterparty.name}, ${r.description}`}
                    onClick={() => update({ despesa: r.id })}
                  >
                    Abrir
                  </Button>
                </Cell>
              </Row>
            ))}
          </DataTable>
        )}
        <ListFooter
          list={list}
          noun={["despesa fixa", "despesas fixas"]}
          filtered={!!status || !!needle}
          onClear={clear}
          empty={{
            title: "Nenhuma despesa fixa",
            description:
              "Cadastre o aluguel, a internet e o que mais se repete todo mês: a conta nasce sozinha em A pagar.",
          }}
        />
      </Panel>
      {creating && options.data && (
        <Modal title="Nova despesa fixa" onClose={() => setCreating(false)}>
          <RecurringForm
            options={options.data}
            onDone={() => {
              setCreating(false);
              state.reload();
              toast.success("Despesa fixa criada como rascunho. Envie para aprovação quando estiver certa.");
            }}
          />
        </Modal>
      )}
      {opened && (
        <RecurringDrawer
          key={opened}
          id={opened}
          options={options.data}
          onClose={() => update({ despesa: null })}
          onChange={state.reload}
        />
      )}
    </FinanceFrame>
  );
}

function RecurringDrawer({
  id,
  options,
  onClose,
  onChange,
}: {
  id: string;
  options?: FinanceOptions;
  onClose: () => void;
  onChange: () => void;
}) {
  const { finance, canAt } = useCommerce();
  const tasksOf = useRecurringTasks();
  const scope = useFinanceScope();
  const state = useLoad(useCallback(() => finance.recurringPayable(id), [finance, id]));
  const titles = useLoad(
    useCallback(
      () => finance.searchTitles({ direction: "payable", recurringPayableId: id, order: "due_desc", limit: 24 }),
      [finance, id],
    ),
  );
  const [task, setTask] = useState<RecurringTask | null>(null);
  const r = state.data;
  const refresh = (message: string, warn = false) => {
    setTask(null);
    state.reload();
    titles.reload();
    onChange();
    if (warn) toast.warning(message);
    else toast.success(message);
  };
  const stale = () => refresh("A regra mudou enquanto você olhava. Confira os dados de novo.", true);
  const upcoming = r && r.nextDueOn ? C.recurringDueDates(r, r.nextDueOn, 3) : [];
  return (
    <Drawer
      title={r ? r.counterparty.name : "Despesa fixa"}
      description={r ? r.description : "Carregando a despesa fixa…"}
      onClose={onClose}
    >
      <Problem state={state} />
      {!r && !state.error && <Loading rows={3} />}
      {r && (
        <>
          <section aria-labelledby="regra" className="space-y-4 rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 id="regra" className="text-sm font-semibold">
                  A regra
                </h3>
                <p className="mt-1 text-2xl font-bold tracking-tight">
                  <Money value={r.amount} />
                </p>
                <p className="text-sm text-muted-foreground">{every(r)}</p>
              </div>
              <Chip tone={tones[r.status]}>{C.FINANCE_RECURRING_STATUS_LABELS[r.status]}</Chip>
            </div>
            {r.status === "paused" && r.paused && (
              <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">
                Pausada por <Stamp value={r.paused} unitId={r.unitId} />: {r.paused.reason}
              </p>
            )}
            {r.rejected && r.status === "draft" && (
              <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm">
                Recusada por <Stamp value={r.rejected} unitId={r.unitId} />: {r.rejected.reason}
              </p>
            )}
            <Facts
              items={[
                ["Unidade", r.unitName],
                ["Categoria", r.category.name],
                ["Primeiro vencimento", shortDate(r.firstDueOn)],
                ["Último vencimento", r.lastDueOn ? shortDate(r.lastDueOn) : "Sem fim definido"],
                ["Conta prevista para pagar", r.expectedAccount?.name ?? "Não definida"],
                ["Documento", r.documentNumber ?? "Sem número"],
              ]}
            />
            <div className="flex flex-wrap gap-2">
              {tasksOf(r).map((t) => (
                <Button
                  key={t}
                  variant={["reject", "pause"].includes(t) ? "outline" : "default"}
                  onClick={() => setTask(t)}
                >
                  {RECURRING_TASK_LABELS[t]}
                </Button>
              ))}
              {canAt(r.unitId, "finance.write") && LIVE.includes(r.status) && (
                <RecurringActions
                  model={r}
                  options={options}
                  onDone={() => refresh("Regra atualizada.")}
                  onConflict={stale}
                />
              )}
            </div>
          </section>

          <section aria-labelledby="geradas" className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="geradas" className="text-sm font-semibold">
                Contas geradas por ela ({r.generatedCount})
              </h3>
              {canAt(r.unitId, "finance.write") && (
                <DocumentTitleFlow
                  key={r.unitId}
                  unitId={r.unitId}
                  label="Ler a conta do mês"
                  options={options}
                  onDone={(message) => refresh(message)}
                />
              )}
            </div>
            <Problem state={titles} />
            <ul className="divide-y rounded-xl border bg-card">
              {upcoming.length > 0 && r.status !== "paused" && (
                <li className="px-3 py-2.5 text-sm text-muted-foreground">
                  {r.status === "active" ? "Próximas" : "Próximas, depois da aprovação"}:{" "}
                  {upcoming.map(shortDate).join(", ")}. Cada uma nasce {C.FINANCE_RECURRING_LEAD_DAYS} dias antes.
                </li>
              )}
              {titles.data?.items.map((t) => {
                const s = situation(t);
                return (
                  <li key={t.id}>
                    <Link
                      href={scope.href(`/financeiro/pagar?recurringId=${r.id}&conta=${t.id}`)}
                      className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="font-medium">
                        {t.dueOn ? shortDate(t.dueOn) : "Sem vencimento"} <Chip tone={s.tone}>{s.text}</Chip>
                      </span>
                      <Money value={t.amount} className="font-semibold" />
                    </Link>
                  </li>
                );
              })}
              {titles.data && !titles.data.items.length && (
                <li className="px-3 py-2.5 text-sm text-muted-foreground">Nenhuma conta gerada até agora.</li>
              )}
            </ul>
            {r.generatedCount > 0 && (
              <Link
                className="inline-flex min-h-8 items-center text-sm text-link underline"
                href={scope.href(`/financeiro/pagar?recurringId=${r.id}`)}
              >
                Ver todas em Contas a pagar
              </Link>
            )}
          </section>

          <Details title="Histórico da regra">
            <ol className="space-y-1.5 text-sm">
              {(
                [
                  ["Criada", r.created],
                  ["Alterada", r.updated],
                  ["Aprovada", r.approved],
                  ["Recusada", r.rejected],
                  ["Pausada", r.paused],
                  ["Retomada", r.resumed],
                  ["Encerrada", r.ended],
                  ["Cancelada", r.cancelled],
                ] as const
              )
                .filter(([, stamp]) => stamp)
                .sort((a, b) => a[1]!.at.localeCompare(b[1]!.at))
                .map(([label, stamp]) => (
                  <li key={label}>
                    <span className="font-medium">{label}</span>: <Stamp value={stamp!} unitId={r.unitId} />
                    {"reason" in stamp! && <span className="block text-muted-foreground">{stamp.reason}</span>}
                  </li>
                ))}
            </ol>
          </Details>
          {task && (
            <RecurringTaskDialog
              model={r}
              action={task}
              onClose={() => setTask(null)}
              onDone={() =>
                refresh(
                  {
                    submit: "Enviada para aprovação.",
                    approve: "Despesa fixa aprovada.",
                    reject: "Despesa fixa recusada.",
                    pause: "Despesa fixa pausada.",
                    resume: "Despesa fixa retomada.",
                  }[task],
                )
              }
              onConflict={stale}
            />
          )}
        </>
      )}
    </Drawer>
  );
}
