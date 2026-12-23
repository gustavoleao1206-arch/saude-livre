"use client";
import { useCallback, useId, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  brazilianMoneySchema,
  CommercePage,
  formatMoney,
  ListState,
  LoadState,
  Modal,
  Result,
  Section,
  SupplyError,
  useCommerce,
  useCursor,
  useDebounced,
  useLoad,
} from "@/features/sales/shared";
import { ProblemError } from "@/lib/api/problem";
import { formatDate } from "@/lib/format";
import { CardReceivables, MissingDocuments } from "./reconciliation-reports";
import { Difference, MovementLink, Reconciliation, signed, StatementList, StatementUpload } from "./bank-statement";
import { ResolveDialog } from "./reconciliation-resolve";
import { BankAmount, BankLineText, bankMoney, Disclosure, linkClass, plural, sumMoney } from "./reconciliation-shared";
import { Filter, ResponsiveFinanceTable } from "./shared";
import { FinanceSwitch } from "./workspace/frame";
import { ReconciliationWorkspace } from "./workspace/reconciliation";

/** Conciliação bancária e de cartões (ADR-0059): o que o banco mostra, o que o CRM registrou e o que falta de cada lado. */
const TABS = { banco: "Banco", cartoes: "Cartões", documentos: "Documentos" } as const;

export function ReconciliationPage({ tab, account }: { tab?: string; account?: string }) {
  return (
    <FinanceSwitch next={<ReconciliationWorkspace />} classic={<ClassicReconciliation tab={tab} account={account} />} />
  );
}
function ClassicReconciliation({ tab, account }: { tab?: string; account?: string }) {
  const [current, setCurrent] = useState(tab !== undefined && tab in TABS ? tab : "banco");
  return (
    <CommercePage title="Conciliação bancária e cartões" finance permission="finance.read">
      <Tabs value={current} onValueChange={setCurrent}>
        <TabsList aria-label="Conciliação" className="min-h-11 max-w-full">
          {Object.entries(TABS).map(([value, label]) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="banco" className="space-y-6 pt-2">
          <Bank initial={account} />
        </TabsContent>
        <TabsContent value="cartoes" className="space-y-6 pt-4">
          <CardReceivables />
        </TabsContent>
        <TabsContent value="documentos" className="space-y-6 pt-4">
          <MissingDocuments />
        </TabsContent>
      </Tabs>
    </CommercePage>
  );
}

function Bank({ initial }: { initial?: string }) {
  const { finance } = useCommerce();
  const state = useLoad(useCallback(() => finance.bankAccounts(), [finance]));
  const [chosen, setChosen] = useState(initial ?? "");
  const accounts = state.data?.items ?? [];
  const account = accounts.find((a) => a.id === chosen) ?? accounts.find((a) => a.pending.count > 0) ?? accounts[0];
  // A conta aberta fica: sem isto, a tela pularia para outra quando as pendências desta acabassem.
  if (account && chosen !== account.id) setChosen(account.id);
  return (
    <>
      <LoadState state={state} />
      {state.data && !account && (
        <EmptyState
          title="Nenhuma conta bancária"
          description="Cadastre a conta do banco em Contas e extratos. A conta da rede só aparece para quem vê o financeiro da rede."
        />
      )}
      {account && (
        <>
          {accounts.length > 1 && (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Filter
                label="Conta bancária"
                value={account.id}
                onChange={setChosen}
                options={Object.fromEntries(
                  accounts.map((a) => [
                    a.id,
                    `${a.name}${a.pending.count ? ` (${a.pending.count} a conciliar)` : ""}${a.status === "inactive" ? " · desativada" : ""}`,
                  ]),
                )}
              />
            </div>
          )}
          <AccountWorkspace key={account.id} account={account} reload={state.reload} />
        </>
      )}
    </>
  );
}

const SITUATIONS = {
  pending: "A conciliar",
  crm: "Só no CRM",
  reconciled: "Conciliados",
  ignored: "Ignorados",
} as const;
type Situation = keyof typeof SITUATIONS;

function AccountWorkspace({ account, reload }: { account: C.BankReconciliationAccount; reload: () => void }) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState("");
  const [situation, setSituation] = useState<Situation>("pending");
  const refresh = useCallback(() => {
    setRevision((n) => n + 1);
    reload();
  }, [reload]);
  const done = useCallback(
    (message: string) => {
      setResult(message);
      refresh();
    },
    [refresh],
  );
  return (
    <>
      <Result focusKey={result && `${revision}:${result}`}>{result}</Result>
      <Overview account={account} onSituation={setSituation} onUploaded={done} revision={revision} />
      {account.canWrite && account.pending.count > 0 && (
        <Suggestions key={`suggestions:${revision}`} account={account} onDone={done} onStale={refresh} />
      )}
      <Entries
        account={account}
        revision={revision}
        situation={situation}
        onSituation={setSituation}
        onDone={done}
        onStale={refresh}
      />
    </>
  );
}

// ---------------------------------------------------------------- resumo e extrato

function Tile({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-lg bg-muted/40 p-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tabular-nums">{value}</dd>
      <dd className="mt-1 text-sm text-muted-foreground">{children}</dd>
    </div>
  );
}

function Overview({
  account,
  onSituation,
  onUploaded,
  revision,
}: {
  account: C.BankReconciliationAccount;
  onSituation: (value: Situation) => void;
  onUploaded: (message: string) => void;
  revision: number;
}) {
  const { pending, missingInBank, coverage, balance } = account;
  const days = ({ from, to }: { from: string; to: string }) =>
    from === to ? formatDate(from) : `${formatDate(from)} a ${formatDate(to)}`;
  return (
    <Section title={account.name}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="min-w-0 text-sm text-muted-foreground">
          {account.legalEntity.name}
          {account.unit ? ` · ${account.unit.name}` : ""}
          {coverage ? ` · Extrato de ${days(coverage)}` : " · Nenhum extrato enviado"}
        </p>
        {account.canWrite && <StatementUpload account={account} onUploaded={onUploaded} />}
      </div>
      {!!coverage?.gaps.length && (
        <p className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm text-warning">
          Falta o extrato de {coverage.gaps.slice(0, 3).map(days).join(", ")}
          {coverage.gaps.length > 3 ? ` e de mais ${coverage.gaps.length - 3} períodos` : ""}.
        </p>
      )}
      {coverage && (
        <>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Tile label="A conciliar" value={String(pending.count)}>
              {pending.count
                ? [
                    pending.inflow !== "0.00" && `${bankMoney(pending.inflow)} em entradas`,
                    pending.outflow !== "0.00" && `${bankMoney(`-${pending.outflow}`)} em saídas`,
                  ]
                    .filter(Boolean)
                    .join(" e ")
                : "Todo o extrato enviado tem destino"}
            </Tile>
            <Tile label="Só no CRM" value={String(missingInBank.count)}>
              {missingInBank.count ? (
                <button type="button" className={linkClass} onClick={() => onSituation("crm")}>
                  Ver {plural(missingInBank.count, "lançamento", "lançamentos")} que o banco não mostrou
                </button>
              ) : (
                "Nos dias com extrato, o banco mostrou tudo"
              )}
            </Tile>
            {balance && (
              <Tile
                label={`Diferença de saldo em ${formatDate(balance.on)}`}
                value={C.moneyToCents(balance.difference) === 0n ? "R$ 0,00" : bankMoney(balance.difference)}
              >
                Banco {signed(balance.bank)} · CRM {signed(balance.crm)}
              </Tile>
            )}
          </dl>
          {balance && C.moneyToCents(balance.difference) !== 0n && (
            <Difference balance={balance} openedOn={account.openedOn} />
          )}
          <Statements key={revision} accountId={account.id} />
        </>
      )}
    </Section>
  );
}
function Statements({ accountId }: { accountId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure title="Extratos enviados" onToggle={setOpen}>
      {open && <StatementList accountId={accountId} />}
    </Disclosure>
  );
}
// ---------------------------------------------------------------- sugestões

const SUGGESTION_EFFECT: Record<C.BankSuggestion["kind"], string> = {
  movement: "Já está no CRM",
  deposit: "Confirma o depósito",
  card: "Dá baixa no repasse",
  title: "Dá baixa na conta",
};

/** O que a baixa quita e o que fica retido, quando o banco mostra menos do que a conta. */
function withheldText(suggestion: C.BankSuggestion): string | null {
  if (suggestion.resolution.kind !== "settlement") return null;
  const { titles } = suggestion.resolution;
  const withheld = sumMoney(titles.map((t) => t.withheld));
  return withheld === "0.00"
    ? null
    : `Quita ${formatMoney(sumMoney(titles.map((t) => t.principal)))}, com ${formatMoney(withheld)} de retenção na fonte`;
}

function Suggestions({
  account,
  onDone,
  onStale,
}: {
  account: C.BankReconciliationAccount;
  onDone: (message: string) => void;
  onStale: () => void;
}) {
  const { finance } = useCommerce();
  const state = useLoad(useCallback(() => finance.bankSuggestions(account.id), [finance, account.id]));
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState(false);
  const list = state.data;
  if (!list) return state.error ? <SupplyError error={state.error} reload={state.reload} /> : null;
  if (!list.total) return null;
  return (
    <section
      aria-label="Sugestões"
      className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-info/40 bg-info-soft p-4 text-sm text-info"
    >
      <p className="min-w-0">
        {list.total === 1
          ? "1 lançamento do banco tem par certo no CRM."
          : `${list.total} lançamentos do banco têm par certo no CRM.`}{" "}
        Confira antes de conciliar.
      </p>
      <Button type="button" onClick={() => setOpen(true)}>
        Conferir {plural(list.total, "sugestão", "sugestões")}
      </Button>
      {open && (
        <Modal
          title="Sugestões de conciliação"
          description={account.name}
          onClose={() => {
            setOpen(false);
            // O par recusado pode ter mudado de situação enquanto a tela estava aberta.
            if (refused) onStale();
          }}
        >
          <SuggestionReview list={list} accountId={account.id} onDone={onDone} onRefused={() => setRefused(true)} />
        </Modal>
      )}
    </section>
  );
}
function SuggestionReview({
  list,
  accountId,
  onDone,
  onRefused,
}: {
  list: C.BankSuggestionList;
  accountId: string;
  onDone: (message: string) => void;
  onRefused: () => void;
}) {
  const { finance } = useCommerce();
  const id = useId();
  const [chosen, setChosen] = useState(() => list.items.map((s) => s.line.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [refused, setRefused] = useState<Record<string, string>>({});
  const items = list.items.filter((s) => chosen.includes(s.line.id));
  async function send() {
    if (busy || !items.length) return;
    setBusy(true);
    setError(undefined);
    setRefused({});
    try {
      await finance.reconcileBank({
        accountId,
        items: items.map((s) => ({ lineIds: [s.line.id], resolution: s.resolution })),
      });
      onDone(plural(items.length, "lançamento conciliado.", "lançamentos conciliados."));
    } catch (error) {
      onRefused();
      setError(error);
      // O erro traz a posição do item; mostra no par que não passou.
      const found = error instanceof ProblemError ? (error.problem.errors ?? []) : [];
      setRefused(
        Object.fromEntries(
          found.flatMap((e) => {
            const line = items[Number(/^items\.(\d+)/.exec(e.path)?.[1] ?? -1)]?.line.id;
            return line ? [[line, e.message]] : [];
          }),
        ),
      );
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4 text-sm">
      <ul className="max-h-[50dvh] divide-y overflow-y-auto rounded-lg border">
        {list.items.map((s) => (
          <li key={s.line.id} className="p-3">
            <label className="flex min-h-11 cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                aria-invalid={refused[s.line.id] ? true : undefined}
                aria-describedby={refused[s.line.id] ? `${id}-${s.line.id}` : undefined}
                className="mt-1 size-4 shrink-0 accent-primary"
                checked={chosen.includes(s.line.id)}
                disabled={busy}
                onChange={() =>
                  setChosen((ids) =>
                    ids.includes(s.line.id) ? ids.filter((id) => id !== s.line.id) : [...ids, s.line.id],
                  )
                }
              />
              <span className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem]">
                <BankLineText line={s.line} />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="block">{s.label}</span>
                  <span className="block text-xs text-muted-foreground">
                    {SUGGESTION_EFFECT[s.kind]} · {formatDate(s.on)}
                  </span>
                  {withheldText(s) && <span className="block text-xs text-muted-foreground">{withheldText(s)}</span>}
                </span>
                <span className="sm:text-right">
                  <BankAmount value={s.line.amount} />
                </span>
              </span>
            </label>
            {refused[s.line.id] && (
              <p id={`${id}-${s.line.id}`} className="mt-2 pl-7 text-danger">
                Este par não passou: {refused[s.line.id]} Desmarque para seguir.
              </p>
            )}
          </li>
        ))}
      </ul>
      {list.total > list.items.length && (
        <p className="text-muted-foreground">
          Mostrando {list.items.length} de {list.total}. Os outros aparecem depois desta confirmação.
        </p>
      )}
      <SupplyError error={error} />
      <Button type="button" loading={busy} disabled={!items.length} onClick={() => void send()}>
        Conciliar {plural(items.length, "lançamento", "lançamentos")}
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------- lançamentos

const emptyLines: Record<Situation, { title: string; description: string }> = {
  pending: { title: "Nada a conciliar", description: "Todos os lançamentos deste filtro têm destino." },
  crm: {
    title: "Nada só no CRM",
    description: "Nos dias com extrato, o banco mostrou tudo o que foi registrado no CRM.",
  },
  reconciled: { title: "Nenhum lançamento conciliado", description: "Concilie os lançamentos em A conciliar." },
  ignored: { title: "Nenhum lançamento ignorado", description: "Os lançamentos deixados de fora aparecem aqui." },
};

function Entries({
  account,
  revision,
  situation,
  onSituation,
  onDone,
  onStale,
}: {
  account: C.BankReconciliationAccount;
  revision: number;
  situation: Situation;
  onSituation: (value: Situation) => void;
  onDone: (message: string) => void;
  onStale: () => void;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [typed, setTyped] = useState("");
  const settled = useDebounced(typed.trim());
  const parsed = brazilianMoneySchema().safeParse(settled);
  const amount = parsed.success ? parsed.data : undefined;
  const valid = (on: string) => (C.IsoDateSchema.safeParse(on).success ? on : undefined);
  const inverted = !!valid(from) && !!valid(to) && from > to;
  const filter = { accountId: account.id, from: valid(from), to: inverted ? undefined : valid(to), amount };
  const List = situation === "crm" ? CrmOnly : BankLines;
  return (
    <Section title="Lançamentos">
      <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Filter
          label="Situação"
          value={situation}
          onChange={(value) => onSituation(value as Situation)}
          options={SITUATIONS}
        />
        <Filter label="De" type="date" value={from} onChange={setFrom} />
        <Filter
          label="Até"
          type="date"
          value={to}
          onChange={setTo}
          error={inverted ? "O fim do período precisa ser igual ou posterior ao início." : undefined}
        />
        <Filter
          label="Valor"
          value={typed}
          onChange={setTyped}
          error={settled && !parsed.success ? "Informe o valor em reais, no formato 1.234,50." : undefined}
        />
      </div>
      <List
        key={JSON.stringify([situation, revision, filter])}
        account={account}
        situation={situation}
        from={filter.from}
        to={filter.to}
        amount={filter.amount}
        onDone={onDone}
        onStale={onStale}
      />
    </Section>
  );
}
interface ListProps {
  account: C.BankReconciliationAccount;
  situation: Situation;
  from?: string;
  to?: string;
  amount?: string;
  onDone: (message: string) => void;
  onStale: () => void;
}

function BankLines({ account, situation, from, to, amount, onDone, onStale }: ListProps) {
  const { finance } = useCommerce();
  const status = situation as C.BankLineStatus;
  const list = useCursor(
    useCallback(
      (cursor?: string) => finance.bankLines({ accountId: account.id, status, from, to, amount, cursor, limit: 50 }),
      [finance, account.id, status, from, to, amount],
    ),
  );
  const [chosen, setChosen] = useState<string[]>([]);
  const [resolving, setResolving] = useState<C.BankStatementLine[]>();
  const [open, setOpen] = useState<C.BankStatementLine>();
  const pending = situation === "pending";
  const selectable = pending && account.canWrite;
  const selected = list.items.filter((l) => chosen.includes(l.id));
  return (
    <>
      {selectable && list.items.length > 1 && (
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-3 text-sm">
          <p role="status" className={selected.length ? "font-medium" : "text-muted-foreground"}>
            {selected.length
              ? `${plural(selected.length, "escolhido", "escolhidos")} · soma ${signed(sumMoney(selected.map((l) => l.amount)))}`
              : "Marque dois ou mais para resolver juntos."}
          </p>
          {selected.length > 1 && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => setResolving(selected)}>
                Resolver juntos
              </Button>
              <Button type="button" variant="outline" onClick={() => setChosen([])}>
                Limpar escolha
              </Button>
            </div>
          )}
        </div>
      )}
      {!!list.items.length && (
        <ResponsiveFinanceTable
          caption={`Lançamentos do banco: ${SITUATIONS[situation].toLocaleLowerCase("pt-BR")}`}
          labels={["Lançamento", "Valor", ...(pending ? [] : ["Destino"]), "Ações"]}
        >
          {list.items.map((line) => {
            const name = `${line.memo || "lançamento sem histórico"}, ${formatDate(line.postedOn)}`;
            return (
              <tr key={line.id}>
                <td>
                  <span className="flex items-start gap-3">
                    {selectable && (
                      <label className="-my-3 -mr-3 -ml-3 grid size-11 shrink-0 cursor-pointer place-items-center">
                        <input
                          type="checkbox"
                          aria-label={`Escolher ${name}`}
                          className="size-4 accent-primary"
                          checked={chosen.includes(line.id)}
                          onChange={() =>
                            setChosen((ids) =>
                              ids.includes(line.id) ? ids.filter((id) => id !== line.id) : [...ids, line.id],
                            )
                          }
                        />
                      </label>
                    )}
                    <BankLineText line={line} />
                  </span>
                </td>
                <td>
                  <BankAmount value={line.amount} />
                </td>
                {!pending && (
                  <td>
                    <span className="block">
                      {line.reconciliation
                        ? line.reconciliation.ignoreReason
                          ? C.BANK_IGNORE_REASON_LABELS[line.reconciliation.ignoreReason]
                          : C.BANK_RECONCILIATION_KIND_LABELS[line.reconciliation.kind]
                        : C.BANK_IGNORE_REASON_LABELS.before_opening}
                    </span>
                    {line.reconciliation?.note && (
                      <span className="block text-xs text-muted-foreground">{line.reconciliation.note}</span>
                    )}
                  </td>
                )}
                <td>
                  {line.reconciliation ? (
                    <Button type="button" variant="outline" aria-label={`Ver ${name}`} onClick={() => setOpen(line)}>
                      Ver
                    </Button>
                  ) : account.canWrite ? (
                    <Button
                      type="button"
                      variant="outline"
                      aria-label={`Resolver ${name}`}
                      onClick={() => setResolving([line])}
                    >
                      Resolver
                    </Button>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            );
          })}
        </ResponsiveFinanceTable>
      )}
      <ListState
        list={list}
        empty={
          account.coverage
            ? emptyLines[situation]
            : { title: "Nenhum extrato enviado", description: "Baixe o extrato em OFX no site do banco e envie aqui." }
        }
      />
      {resolving && (
        <ResolveDialog
          account={account}
          lines={resolving}
          onClose={(stale) => {
            setResolving(undefined);
            if (stale) onStale();
          }}
          onDone={(message) => {
            setResolving(undefined);
            onDone(message);
          }}
        />
      )}
      {open?.reconciliation && (
        <Modal title="Conciliação" description={account.name} onClose={() => setOpen(undefined)}>
          <Reconciliation
            id={open.reconciliation.id}
            canUndo={account.canWrite}
            onUndone={() => {
              setOpen(undefined);
              onDone("Conciliação desfeita. O lançamento do banco voltou para A conciliar.");
            }}
          />
        </Modal>
      )}
    </>
  );
}

function CrmOnly({ account, from, to, amount }: ListProps) {
  const { finance } = useCommerce();
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        finance.bankMovements({ accountId: account.id, covered: "true", from, to, amount, cursor, limit: 50 }),
      [finance, account.id, from, to, amount],
    ),
  );
  return (
    <>
      <p className="text-sm text-muted-foreground">
        O CRM registrou, mas o extrato desses dias não mostra. Confira a data e o valor, ou estorne o que não aconteceu.
      </p>
      {!!list.items.length && (
        <ResponsiveFinanceTable caption="Lançamentos só no CRM" labels={["Lançamento", "Tipo", "Valor"]}>
          {list.items.map((m) => (
            <tr key={m.id}>
              <td>
                <span className="block [overflow-wrap:anywhere]">
                  <MovementLink movement={m} />
                </span>
                <span className="block text-xs text-muted-foreground">{formatDate(m.businessDate)}</span>
              </td>
              <td>{C.FINANCE_MOVEMENT_KIND_LABELS[m.kind]}</td>
              <td>
                <BankAmount value={m.amount} />
              </td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      )}
      <ListState list={list} empty={emptyLines.crm} />
    </>
  );
}
