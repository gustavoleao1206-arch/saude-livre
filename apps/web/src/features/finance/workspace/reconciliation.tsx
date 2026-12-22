"use client";
import Link from "next/link";
import { useCallback, useId, useMemo, useState } from "react";
import { ArrowRight, Check, Search } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import { brazilianMoneySchema, SupplyError, useCommerce, useDebounced, useLoad } from "@/features/sales/shared";
import { ProblemError } from "@/lib/api/problem";
import { Difference, MovementLink, Reconciliation } from "../bank-statement";
import { ResolveDialog } from "../reconciliation-resolve";
import { sumMoney } from "../reconciliation-shared";
import { MonthDocuments } from "./reconciliation-documents";
import { CardPayouts } from "./reconciliation-cards";
import { FinanceFrame, FinanceGate } from "./frame";
import {
  AppliedFilters,
  Cell,
  Chip,
  Choice,
  DataTable,
  DateBox,
  Drawer,
  ListFooter,
  Loading,
  Metrics,
  Money,
  MoreFilters,
  Panel,
  plural,
  Problem,
  Row,
  Segments,
  shortDate,
  Toolbar,
} from "./ui";
import { oneOf, useFinanceUrl, validDate, validId } from "./url";
import { useList } from "./use-list";

const TABS = ["banco", "cartoes", "documentos"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABELS: Record<Tab, string> = { banco: "Banco", cartoes: "Cartões", documentos: "Documentos" };

/** O que o banco e a maquininha mostram, ao lado do que foi registrado (ADR-0059 e ADR-0064). */
export function ReconciliationWorkspace() {
  return (
    <FinanceGate title="Conciliação">
      <Workspace />
    </FinanceGate>
  );
}
function Workspace() {
  const { params, update } = useFinanceUrl();
  const tab = oneOf(TABS, params.get("aba")) ?? "banco";
  return (
    <FinanceFrame
      title="Conciliação"
      every
      description={
        tab === "banco"
          ? "O que o banco mostra, ao lado do que está no sistema"
          : tab === "cartoes"
            ? "O que cada maquininha deve depositar, a taxa e o que já entrou"
            : "Despesas do mês que ainda não têm nota ou recibo"
      }
      action={
        <Segments
          label="O que conciliar"
          value={tab}
          options={TABS.map((t) => [t, TAB_LABELS[t]] as const)}
          onChange={(v) => update({ aba: v === "banco" ? null : v, situacao: null, de: null, ate: null, mes: null })}
        />
      }
    >
      {tab === "banco" ? <Bank /> : tab === "cartoes" ? <CardPayouts /> : <MonthDocuments />}
    </FinanceFrame>
  );
}

const VIEWS = ["pendentes", "so-no-sistema", "conciliados", "ignorados"] as const;
type View = (typeof VIEWS)[number];
const VIEW_LABELS: Record<View, string> = {
  pendentes: "A conciliar",
  "so-no-sistema": "Só no sistema",
  conciliados: "Conciliados",
  ignorados: "Ignorados",
};
const VIEW_STATUS = { pendentes: "pending", conciliados: "reconciled", ignorados: "ignored" } as const;

interface Period {
  readonly from?: string;
  readonly to?: string;
  readonly amount?: string;
}

function Bank() {
  const { finance } = useCommerce();
  const { params, update } = useFinanceUrl();
  const state = useLoad(useCallback(() => finance.bankAccounts(), [finance]));
  const accounts = state.data?.items ?? [];
  const wanted = validId(params.get("conta"));
  const [kept, setKept] = useState<string>();
  const account =
    accounts.find((a) => a.id === (wanted ?? kept)) ?? accounts.find((a) => a.pending.count > 0) ?? accounts[0];
  // A conta aberta fica: sem isto, a tela pularia para outra quando as pendências desta acabassem.
  if (account && kept !== account.id) setKept(account.id);
  const view = oneOf(VIEWS, params.get("situacao")) ?? "pendentes";
  const from = validDate(params.get("de")) ?? undefined;
  const to = validDate(params.get("ate")) ?? undefined;
  const inverted = !!from && !!to && from > to;
  const [typed, setTyped] = useState("");
  const settled = useDebounced(typed.trim());
  const parsed = brazilianMoneySchema().safeParse(settled);
  const amount = settled && parsed.success ? parsed.data : undefined;
  const wrongAmount = !!settled && !parsed.success;
  const [explaining, setExplaining] = useState(false);
  const { reload } = state;
  const amountError = useId();
  if (!state.data) return state.error ? <Problem state={state} /> : <Loading />;
  if (!account)
    return (
      <EmptyState
        title="Nenhuma conta bancária"
        description="Cadastre o banco em Contas e extratos. A conta da rede só aparece para quem vê o financeiro da rede."
        action={
          <Button asChild>
            <Link href="/financeiro/contas">Abrir Contas e extratos</Link>
          </Button>
        }
      />
    );
  const { pending, missingInBank, balance, coverage } = account;
  const even = !!balance && C.moneyToCents(balance.difference) === 0n;
  const clear = () => {
    setTyped("");
    update({ de: null, ate: null });
  };
  const filters = [
    ...(from || to
      ? [
          {
            key: "periodo",
            label:
              from && to
                ? `${shortDate(from)} a ${shortDate(to)}`
                : from
                  ? `Desde ${shortDate(from)}`
                  : `Até ${shortDate(to!)}`,
            onRemove: () => update({ de: null, ate: null }),
          },
        ]
      : []),
    ...(amount ? [{ key: "valor", label: `Valor ${typed.trim()}`, onRemove: () => setTyped("") }] : []),
  ];
  const period: Period = { from, to: inverted ? undefined : to, amount };
  const shared = { account, period, filtered: filters.length > 0, onClear: clear, onChange: reload };
  return (
    <>
      <Problem state={state} />
      <Toolbar>
        <Choice
          label="Conta"
          value={account.id}
          options={accounts.map(
            (a) =>
              [
                a.id,
                `${a.name}${a.pending.count ? ` (${a.pending.count} a conciliar)` : ""}${a.status === "inactive" ? " · desativada" : ""}`,
              ] as const,
          )}
          onChange={(v) => update({ conta: v, situacao: null, de: null, ate: null })}
        />
        {coverage && (
          <>
            <Choice
              label="Situação"
              value={view}
              options={VIEWS.map((v) => [v, VIEW_LABELS[v]] as const)}
              onChange={(v) => update({ situacao: v === "pendentes" ? null : v })}
            />
            <DateBox label="De" value={from ?? ""} onChange={(v) => update({ de: v })} />
            <DateBox label="Até" value={to ?? ""} onChange={(v) => update({ ate: v })} />
            <MoreFilters count={Number(!!amount)}>
              <label className="block space-y-1 text-sm">
                <span className="font-medium">Valor</span>
                <input
                  inputMode="decimal"
                  autoComplete="off"
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  aria-invalid={wrongAmount || undefined}
                  aria-describedby={wrongAmount ? amountError : undefined}
                  placeholder="Ex.: 1.234,50"
                  className="h-10 w-full rounded-lg border border-input bg-card px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </label>
              {wrongAmount && (
                <p id={amountError} role="alert" className="text-sm text-danger">
                  Informe o valor em reais, no formato 1.234,50.
                </p>
              )}
            </MoreFilters>
          </>
        )}
      </Toolbar>
      {inverted && (
        <p role="alert" className="text-sm text-danger">
          O fim do período precisa ser igual ou posterior ao início.
        </p>
      )}
      <AppliedFilters items={filters} onClear={clear} />
      {!coverage ? (
        <Panel>
          <div className="p-4 sm:p-6">
            <EmptyState
              title="Nenhum extrato desta conta"
              description="Importe o arquivo OFX do banco em Contas e extratos. Os lançamentos aparecem aqui para conciliar."
              action={
                <Button asChild>
                  <Link href={`/financeiro/contas?conta=${account.id}`}>Importar em Contas e extratos</Link>
                </Button>
              }
            />
          </div>
        </Panel>
      ) : (
        <>
          <Metrics
            label="Situação da conta"
            items={[
              {
                key: "pendentes",
                label: "Do banco, a conciliar",
                value: String(pending.count),
                hint: pending.count
                  ? [
                      pending.inflow !== "0.00" && <Money key="i" value={pending.inflow} signed />,
                      pending.outflow !== "0.00" && <Money key="o" value={`-${pending.outflow}`} />,
                    ]
                      .filter(Boolean)
                      .flatMap((part, i) => (i ? [" e ", part] : [part]))
                  : "Todo o extrato tem destino",
                tone: pending.count ? "warning" : "success",
                active: view === "pendentes",
                onSelect: () => update({ situacao: null }),
              },
              {
                key: "sistema",
                label: "Só no sistema",
                value: String(missingInBank.count),
                hint: missingInBank.count ? "o banco não mostrou" : "o banco mostrou tudo",
                tone: missingInBank.count ? "warning" : "success",
                active: view === "so-no-sistema",
                onSelect: () => update({ situacao: "so-no-sistema" }),
              },
              ...(balance
                ? [
                    {
                      key: "saldo",
                      label: `Diferença de saldo em ${shortDate(balance.on)}`,
                      value: even ? "Nenhuma" : <Money value={balance.difference} signed />,
                      hint: "ver de onde vem",
                      tone: even ? ("success" as const) : ("warning" as const),
                      onSelect: () => setExplaining(true),
                    },
                  ]
                : []),
            ]}
          />
          {view === "so-no-sistema" ? (
            <SystemOnly key={account.id} {...shared} />
          ) : view === "pendentes" ? (
            <PendingLines key={account.id} {...shared} />
          ) : (
            <ResolvedLines key={account.id} {...shared} view={view} />
          )}
          {explaining && balance && (
            <Drawer
              title="Diferença de saldo"
              description={`${account.name}, em ${shortDate(balance.on)}`}
              onClose={() => setExplaining(false)}
            >
              <dl className="grid grid-cols-2 gap-4 rounded-xl border bg-card p-4">
                <div>
                  <dt className="text-xs text-muted-foreground">Saldo no extrato</dt>
                  <dd className="text-lg font-semibold">
                    <Money value={balance.bank} />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Saldo no sistema</dt>
                  <dd className="text-lg font-semibold">
                    <Money value={balance.crm} />
                  </dd>
                </div>
              </dl>
              {even ? (
                <p className="text-sm text-muted-foreground">Os dois saldos são iguais nesse dia.</p>
              ) : (
                <Difference balance={balance} openedOn={account.openedOn} />
              )}
              <Link
                className="inline-flex items-center gap-1 text-sm font-medium text-link hover:underline"
                href={`/financeiro/contas?conta=${account.id}`}
              >
                Abrir o extrato da conta <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </Drawer>
          )}
        </>
      )}
    </>
  );
}

interface ViewProps {
  account: C.BankReconciliationAccount;
  period: Period;
  filtered: boolean;
  onClear: () => void;
  /** Os indicadores da conta mudaram. */
  onChange: () => void;
}
function useBankLines({ account, period }: ViewProps, status: C.BankLineStatus) {
  const { finance } = useCommerce();
  const { from, to, amount } = period;
  return useList(
    useCallback(
      (cursor?: string) => finance.bankLines({ accountId: account.id, status, from, to, amount, cursor, limit: 50 }),
      [finance, account.id, status, from, to, amount],
    ),
  );
}

const EFFECT: Record<C.BankSuggestion["kind"], string> = {
  movement: "Já está registrado: só liga os dois",
  deposit: "Confirma o depósito que saiu do cofre",
  card: "Dá baixa nas parcelas do cartão",
  title: "Dá baixa nesta conta",
};
// Palavras da própria sugestão, que não provam nada quando aparecem também no histórico do banco.
const COMMON = new Set(
  "repasse parcela parcelas deposito baixa titulos venda cofre banco conta contas pagamento recebimento recebido recebida pago paga recibo balcao confirmar enviado enviada compra boleto transferencia entrada saida mensal servico servicos ltda".split(
    " ",
  ),
);
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
/** Um nome ou número da sugestão que o banco também escreveu. */
function sharedWord({ line, label }: C.BankSuggestion): string | null {
  const bank = new Set(plain(`${line.memo} ${line.reference ?? ""}`).split(/[^a-z0-9]+/));
  return (
    label.split(/[^\p{L}\p{N}]+/u).find((w) => w.length > 3 && !COMMON.has(plain(w)) && bank.has(plain(w))) ?? null
  );
}
/** Por que este par: valor, data e referência, com o que diminui o valor pelo caminho. */
function reasonsOf(s: C.BankSuggestion): string[] {
  const days = C.daysBetween(s.on, s.line.postedOn);
  const word = sharedWord(s);
  return [
    "Mesmo valor",
    days === 0 ? "Mesma data" : `Banco ${plural(Math.abs(days), "dia", "dias")} ${days > 0 ? "depois" : "antes"}`,
    ...(word ? [`“${word}” no histórico`] : []),
  ];
}
const withheldOf = (s: C.BankSuggestion) =>
  s.resolution.kind === "settlement" ? sumMoney(s.resolution.titles.map((t) => t.withheld)) : "0.00";
const principalOf = (s: C.BankSuggestion) =>
  s.resolution.kind === "settlement" ? sumMoney(s.resolution.titles.map((t) => t.principal)) : "0.00";

function PendingLines(props: ViewProps) {
  const { account, filtered, onClear, onChange } = props;
  const { finance } = useCommerce();
  const list = useBankLines(props, "pending");
  const { canWrite } = account;
  const suggestions = useLoad(
    useCallback(
      () => (canWrite ? finance.bankSuggestions(account.id) : Promise.resolve({ items: [], total: 0 })),
      [finance, account.id, canWrite],
    ),
  );
  const pairs = useMemo(() => new Map(suggestions.data?.items.map((s) => [s.line.id, s])), [suggestions.data]);
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [resolving, setResolving] = useState<C.BankStatementLine[]>();
  const [busy, setBusy] = useState<readonly string[]>([]);
  const [error, setError] = useState<unknown>();
  const [refused, setRefused] = useState<Record<string, string>>({});
  const selected = list.items.filter((l) => chosen.includes(l.id));
  const paired = list.items.filter((l) => pairs.has(l.id));
  const refresh = () => {
    list.reload();
    suggestions.reload();
    onChange();
  };
  async function confirm(lines: readonly C.BankStatementLine[]) {
    const items = lines.flatMap((l) => pairs.get(l.id) ?? []).slice(0, C.MAX_BANK_RECONCILIATION_ITEMS);
    if (busy.length || !items.length) return;
    setBusy(items.map((s) => s.line.id));
    setError(undefined);
    setRefused({});
    try {
      await finance.reconcileBank({
        accountId: account.id,
        items: items.map((s) => ({ lineIds: [s.line.id], resolution: s.resolution })),
      });
      setChosen([]);
      toast.success(plural(items.length, "lançamento conciliado.", "lançamentos conciliados."));
    } catch (error) {
      setError(error);
      // O erro traz a posição do item: mostra no par que não passou.
      const found = error instanceof ProblemError ? (error.problem.errors ?? []) : [];
      setRefused(
        Object.fromEntries(
          found.flatMap((e) => {
            const line = items[Number(/^items\.(\d+)/.exec(e.path)?.[1] ?? -1)]?.line.id;
            return line ? [[line, e.message]] : [];
          }),
        ),
      );
    } finally {
      setBusy([]);
      refresh();
    }
  }
  return (
    <>
      <Problem state={suggestions} />
      <SupplyError error={error} />
      <Panel
        title={VIEW_LABELS.pendentes}
        aside={
          canWrite &&
          paired.length > 1 &&
          !selected.length && (
            <Button
              variant="outline"
              onClick={() => setChosen(paired.slice(0, C.MAX_BANK_RECONCILIATION_ITEMS).map((l) => l.id))}
            >
              Marcar os {paired.length} com par certo
            </Button>
          )
        }
      >
        {list.items.length > 0 && (
          <ul aria-label="Lançamentos do banco a conciliar" className="divide-y">
            {list.items.map((line) => (
              <PendingLine
                key={line.id}
                line={line}
                pair={pairs.get(line.id)}
                searching={suggestions.loading && !suggestions.data}
                canWrite={canWrite}
                selected={chosen.includes(line.id)}
                busy={busy.includes(line.id)}
                locked={busy.length > 0}
                refused={refused[line.id]}
                onSelect={(on) => setChosen((ids) => (on ? [...ids, line.id] : ids.filter((id) => id !== line.id)))}
                onConfirm={() => void confirm([line])}
                onSearch={() => setResolving([line])}
              />
            ))}
          </ul>
        )}
        <ListFooter
          list={list}
          noun={["lançamento", "lançamentos"]}
          filtered={filtered}
          onClear={onClear}
          empty={{ title: "Nada a conciliar", description: "Todos os lançamentos do extrato têm destino." }}
        />
      </Panel>
      {selected.length > 0 && (
        <section
          aria-label="Lançamentos escolhidos"
          className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary bg-card px-4 py-3 shadow-lg"
        >
          <p role="status" className="min-w-0 text-sm font-semibold">
            {plural(selected.length, "escolhido", "escolhidos")} · soma{" "}
            <Money value={sumMoney(selected.map((l) => l.amount))} signed />
          </p>
          <div className="flex flex-wrap gap-2">
            {selected.every((l) => pairs.has(l.id)) && (
              <Button loading={busy.length > 0} onClick={() => void confirm(selected)}>
                Confirmar {plural(selected.length, "par", "pares")}
              </Button>
            )}
            {selected.length > 1 && (
              <Button variant="outline" disabled={busy.length > 0} onClick={() => setResolving(selected)}>
                Resolver juntos
              </Button>
            )}
            <Button variant="ghost" disabled={busy.length > 0} onClick={() => setChosen([])}>
              Limpar
            </Button>
          </div>
        </section>
      )}
      {resolving && (
        <ResolveDialog
          account={account}
          lines={resolving}
          onClose={(stale) => {
            setResolving(undefined);
            if (stale) refresh();
          }}
          onDone={(message) => {
            setResolving(undefined);
            setChosen([]);
            toast.success(message);
            refresh();
          }}
        />
      )}
    </>
  );
}

function PendingLine({
  line,
  pair,
  searching,
  canWrite,
  selected,
  busy,
  locked,
  refused,
  onSelect,
  onConfirm,
  onSearch,
}: {
  line: C.BankStatementLine;
  pair?: C.BankSuggestion;
  searching: boolean;
  canWrite: boolean;
  selected: boolean;
  busy: boolean;
  locked: boolean;
  refused?: string;
  onSelect: (selected: boolean) => void;
  onConfirm: () => void;
  onSearch: () => void;
}) {
  const id = useId();
  const name = `${line.memo || "lançamento sem histórico"}, ${shortDate(line.postedOn)}`;
  const withheld = pair ? withheldOf(pair) : "0.00";
  return (
    <li
      data-selected={selected}
      aria-describedby={refused ? id : undefined}
      className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-3 px-4 py-3 data-[selected=true]:bg-info-soft @3xl:grid-cols-[auto_minmax(0,1fr)_minmax(0,1.2fr)_auto] @3xl:items-start @3xl:gap-x-5"
    >
      {canWrite ? (
        <label className="-m-2 flex size-10 cursor-pointer items-center justify-center">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            aria-label={`Escolher ${name}`}
            checked={selected}
            disabled={locked}
            onChange={(e) => onSelect(e.target.checked)}
          />
        </label>
      ) : (
        <span />
      )}
      <div className="min-w-0 text-sm">
        <p className="text-xs font-medium text-muted-foreground">No banco</p>
        <div className="flex flex-wrap justify-between gap-x-3">
          <p className="min-w-0 font-semibold break-words">{line.memo || "Sem histórico"}</p>
          <Money value={line.amount} signed className="font-semibold" />
        </div>
        <p className="text-xs break-words text-muted-foreground">
          {shortDate(line.postedOn)}
          {line.reference && ` · Ref. ${line.reference}`}
        </p>
      </div>
      <div className="col-start-2 min-w-0 text-sm @3xl:col-start-auto">
        <p className="text-xs font-medium text-muted-foreground">No sistema</p>
        {pair ? (
          <>
            <div className="flex flex-wrap justify-between gap-x-3">
              <p className="min-w-0 font-semibold break-words">{pair.label}</p>
              <Money value={line.amount} signed className="font-semibold" />
            </div>
            <p className="text-xs text-muted-foreground">
              {shortDate(pair.on)} · {EFFECT[pair.kind]}
            </p>
            {pair.card && (
              <p className="mt-1 text-xs">
                Vendas <Money value={pair.card.gross} /> − taxa <Money value={pair.card.fee} /> ={" "}
                <strong className="font-semibold">
                  <Money value={pair.card.net} /> líquido
                </strong>
              </p>
            )}
            {withheld !== "0.00" && (
              <p className="mt-1 text-xs">
                Conta de <Money value={principalOf(pair)} /> − <Money value={withheld} /> de retenção na fonte
              </p>
            )}
            <ul aria-label="Por que este par" className="mt-2 flex flex-wrap gap-1.5">
              {reasonsOf(pair).map((reason) => (
                <li
                  key={reason}
                  className="inline-flex items-center gap-1 rounded-md bg-success-soft px-2 py-0.5 text-xs font-medium text-success"
                >
                  <Check className="size-3" aria-hidden="true" />
                  {reason}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-muted-foreground">
            {searching
              ? "Procurando o par…"
              : canWrite
                ? "Nenhum registro bate sozinho com valor e data. Procure entre os que existem antes de criar um novo."
                : "Ainda sem par. Quem lança no Financeiro desta conta resolve."}
          </p>
        )}
        {refused && (
          <p id={id} className="mt-2 text-sm text-danger">
            Este par não passou: {refused}
          </p>
        )}
      </div>
      {canWrite && (
        <div className="col-start-2 flex flex-wrap gap-2 @3xl:col-start-auto @3xl:w-36 @3xl:flex-col">
          {pair && (
            <Button
              size="sm"
              className="h-9"
              loading={busy}
              disabled={locked}
              aria-label={`Confirmar ${name}`}
              onClick={onConfirm}
            >
              Confirmar
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            className="h-9"
            disabled={locked}
            aria-label={`${pair ? "Procurar outro para" : "Procurar o par de"} ${name}`}
            onClick={onSearch}
          >
            <Search aria-hidden="true" />
            {pair ? "Procurar outro" : "Procurar"}
          </Button>
        </div>
      )}
    </li>
  );
}

function ResolvedLines({ view, ...props }: ViewProps & { view: "conciliados" | "ignorados" }) {
  const { account, filtered, onClear, onChange } = props;
  const list = useBankLines(props, VIEW_STATUS[view]);
  const [open, setOpen] = useState<C.BankStatementLine>();
  return (
    <Panel title={VIEW_LABELS[view]}>
      {list.items.length > 0 && (
        <DataTable
          caption={`Lançamentos do banco: ${VIEW_LABELS[view].toLocaleLowerCase("pt-BR")}`}
          columns={[
            { label: "Data", kind: "date" },
            { label: "Histórico do banco", kind: "main" },
            { label: "Valor", kind: "money" },
            { label: "Destino", kind: "aux" },
            { label: "Ação", kind: "action" },
          ]}
        >
          {list.items.map((l) => {
            const r = l.reconciliation;
            return (
              <Row key={l.id} data-open={open?.id === l.id}>
                <Cell kind="date">{shortDate(l.postedOn)}</Cell>
                <Cell kind="main">
                  <span className="font-medium break-words">{l.memo || "Sem histórico"}</span>
                  {(l.reference || r?.note) && (
                    <span className="block text-xs break-words text-muted-foreground">
                      {[l.reference && `Ref. ${l.reference}`, r?.note].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </Cell>
                <Cell kind="money" lead className="font-semibold">
                  <Money value={l.amount} signed />
                </Cell>
                <Cell kind="aux">
                  <Chip tone={view === "conciliados" ? "success" : "neutral"}>
                    {!r
                      ? C.BANK_IGNORE_REASON_LABELS.before_opening
                      : r.ignoreReason
                        ? C.BANK_IGNORE_REASON_LABELS[r.ignoreReason]
                        : r.kind === "match"
                          ? "Já estava no sistema"
                          : C.BANK_RECONCILIATION_KIND_LABELS[r.kind]}
                  </Chip>
                </Cell>
                <Cell kind="action">
                  {r && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-9 px-3"
                      aria-label={`Ver a conciliação de ${l.memo || "lançamento sem histórico"}, ${shortDate(l.postedOn)}`}
                      onClick={() => setOpen(l)}
                    >
                      Ver par
                    </Button>
                  )}
                </Cell>
              </Row>
            );
          })}
        </DataTable>
      )}
      <ListFooter
        list={list}
        noun={["lançamento", "lançamentos"]}
        filtered={filtered}
        onClear={onClear}
        empty={
          view === "conciliados"
            ? { title: "Nada conciliado ainda", description: "Confirme os pares em A conciliar." }
            : { title: "Nada ignorado", description: "Os lançamentos deixados de fora aparecem aqui." }
        }
      />
      {open?.reconciliation && (
        <Drawer title="Par conciliado" description={account.name} onClose={() => setOpen(undefined)}>
          <Reconciliation
            id={open.reconciliation.id}
            canUndo={account.canWrite}
            onUndone={() => {
              setOpen(undefined);
              toast.success("Conciliação desfeita. O lançamento do banco voltou para A conciliar.");
              list.reload();
              onChange();
            }}
          />
        </Drawer>
      )}
    </Panel>
  );
}

function SystemOnly({ account, period, filtered, onClear }: ViewProps) {
  const { finance } = useCommerce();
  const { from, to, amount } = period;
  const list = useList(
    useCallback(
      (cursor?: string) =>
        finance.bankMovements({ accountId: account.id, covered: "true", from, to, amount, cursor, limit: 50 }),
      [finance, account.id, from, to, amount],
    ),
  );
  return (
    <Panel title={VIEW_LABELS["so-no-sistema"]}>
      <p className="border-b px-4 py-3 text-sm text-muted-foreground">
        O sistema registrou, mas o extrato desses dias não mostra. Confira a data e o valor, ou estorne o que não
        aconteceu.
      </p>
      {list.items.length > 0 && (
        <DataTable
          caption="Lançamentos só no sistema"
          columns={[
            { label: "Data", kind: "date" },
            { label: "Registro", kind: "main" },
            { label: "Valor", kind: "money" },
          ]}
        >
          {list.items.map((m) => (
            <Row key={m.id}>
              <Cell kind="date">{shortDate(m.businessDate)}</Cell>
              <Cell kind="main">
                <MovementLink movement={m} />
                <span className="block text-xs text-muted-foreground">{C.FINANCE_MOVEMENT_KIND_LABELS[m.kind]}</span>
              </Cell>
              <Cell kind="money" lead className="font-semibold">
                <Money value={m.amount} signed />
              </Cell>
            </Row>
          ))}
        </DataTable>
      )}
      <ListFooter
        list={list}
        noun={["registro", "registros"]}
        filtered={filtered}
        onClear={onClear}
        empty={{
          title: "Nada só no sistema",
          description: "Nos dias com extrato, o banco mostrou tudo o que foi registrado.",
        }}
      />
    </Panel>
  );
}
