"use client";
import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import { ArrowRight, Landmark, Lock, Truck, Vault, Wallet } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProblemError } from "@/lib/api/problem";
import { cn } from "cn";
import { useCommerce, useLoad } from "@/features/sales/shared";
import { AccountActions, NewAccount } from "../accounts";
import { Difference, StatementList, StatementUpload } from "../bank-statement";
import { unitToday } from "../shared";
import { addDays } from "./dates";
import { FinanceFrame, FinanceGate } from "./frame";
import {
  Cell,
  Choice,
  DataTable,
  DateBox,
  Details,
  ListFooter,
  Loading,
  Money,
  Panel,
  plural,
  Problem,
  Row,
  RowsLoading,
  shortDate,
  Toolbar,
} from "./ui";
import { oneOf, useFinanceScope, useFinanceUrl, validDate, validId } from "./url";
import { useList } from "./use-list";

const ICONS = { bank: Landmark, cash_register: Wallet, safe: Vault, transit: Truck } as const;
const PERIODS = ["mes", "mes-passado", "ultimos-30", "tudo", "datas"] as const;
type Period = (typeof PERIODS)[number];
const PERIOD_LABELS: Record<Period, string> = {
  mes: "Este mês",
  "mes-passado": "Mês passado",
  "ultimos-30": "Últimos 30 dias",
  tudo: "Desde o começo",
  datas: "Escolher datas",
};
function rangeOf(period: Period, today: string, from: string | null, to: string | null) {
  const first = `${today.slice(0, 7)}-01`;
  if (period === "mes-passado") {
    const last = addDays(first, -1);
    return { from: `${last.slice(0, 7)}-01`, to: last };
  }
  if (period === "ultimos-30") return { from: addDays(today, -30), to: today };
  if (period === "tudo") return { from: undefined, to: undefined };
  if (period === "datas") return { from: from ?? first, to: to ?? today };
  return { from: first, to: today };
}

export function AccountsWorkspace({
  back,
  initial = null,
}: {
  back?: { href: string; label: string };
  /** A conta do endereço `/financeiro/contas/:id`. */
  initial?: string | null;
}) {
  return (
    <FinanceGate title="Contas e extratos">
      <Accounts back={back} initial={initial} />
    </FinanceGate>
  );
}
function Accounts({ back, initial }: { back?: { href: string; label: string }; initial: string | null }) {
  const { finance, session } = useCommerce();
  const scope = useFinanceScope();
  const { params, update } = useFinanceUrl();
  const state = useLoad(
    useCallback(async () => {
      const [accounts, banks] = await Promise.all([finance.accounts({}), finance.bankAccounts()]);
      return { accounts: accounts.items, banks: banks.items };
    }, [finance]),
  );
  const { unitId } = scope;
  const entity = session.units.find((u) => u.id === unitId)?.legalEntityId;
  const visible = useMemo(
    () =>
      (state.data?.accounts ?? [])
        // A conta da rede serve às unidades do mesmo CNPJ.
        .filter((a) => !unitId || a.unitId === unitId || (!a.unitId && a.legalEntityId === entity))
        .sort(
          (a, b) =>
            Number(a.status !== "active") - Number(b.status !== "active") ||
            C.FINANCE_ACCOUNT_KINDS.indexOf(a.kind) - C.FINANCE_ACCOUNT_KINDS.indexOf(b.kind) ||
            a.name.localeCompare(b.name, "pt-BR"),
        ),
    [state.data, unitId, entity],
  );
  // Sem escolha, abre a que tem o que resolver; depois, o banco.
  const waits = (a: C.FinanceAccount) => state.data?.banks.find((b) => b.id === a.id)?.pending.count;
  const first = visible.find(waits) ?? visible[0];
  const wanted = validId(params.get("conta")) ?? initial;
  const chosen =
    state.data?.accounts.find((a) => a.id === wanted) ??
    // O extrato por unidade de uma conta da rede abre mesmo para quem não vê a conta na lista.
    (wanted && state.data ? null : first);
  const id = chosen?.id ?? wanted;
  const bank = state.data?.banks.find((b) => b.id === id);
  const others = (state.data?.accounts.length ?? 0) - visible.length;
  return (
    <FinanceFrame
      title="Contas e extratos"
      scoped
      back={back}
      description="Saldo no sistema, extrato do banco e movimentos de cada conta"
      action={
        <NewAccount
          quiet
          onDone={() => {
            state.reload();
            toast.success("Conta salva.");
          }}
        />
      }
    >
      <Problem state={state} />
      {!state.data && !state.error && <Loading />}
      {state.data && (
        <>
          <section aria-label="Escolha a conta">
            <ul className="@max-xl:divide-y @max-xl:overflow-hidden @max-xl:rounded-xl @max-xl:border @max-xl:bg-card @xl:grid @xl:grid-cols-2 @xl:gap-2 @4xl:grid-cols-3">
              {visible.map((a) => {
                const pending = waits(a) ?? 0;
                const Icon = ICONS[a.kind];
                return (
                  <li key={a.id}>
                    <button
                      type="button"
                      aria-pressed={a.id === id}
                      onClick={() => update({ conta: a.id })}
                      className={cn(
                        "flex min-h-13 w-full items-center gap-3 px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @xl:min-h-16 @xl:rounded-xl @xl:border @xl:bg-card @xl:hover:border-primary/50",
                        a.id === id &&
                          "@max-xl:bg-secondary @max-xl:shadow-[inset_3px_0_0_var(--primary)] @xl:border-primary @xl:ring-1 @xl:ring-primary",
                      )}
                    >
                      <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold break-words">{a.name}</span>
                        <span className="block text-xs break-words text-muted-foreground">
                          {[
                            a.kind === "transit"
                              ? "Depósitos a caminho do banco"
                              : C.FINANCE_ACCOUNT_KIND_LABELS[a.kind],
                            scope.all && (a.unitName ?? "Rede"),
                            a.status !== "active" && "desativada",
                            pending > 0 && `${pending} a conciliar`,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </span>
                      {a.balance === null ? (
                        <Lock className="size-4 shrink-0 text-muted-foreground" aria-label="Saldo reservado" />
                      ) : (
                        <Money value={a.balance} className="text-sm font-semibold" />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            {!visible.length && (
              <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
                Nenhuma conta nesta unidade. Cadastre o banco, o caixa ou o cofre em Nova conta.
              </p>
            )}
            {!scope.all && scope.network && others > 0 && (
              <p className="pt-2 text-xs text-muted-foreground">
                {plural(others, "conta de outra unidade fica", "contas de outras unidades ficam")} em Todas as unidades.
              </p>
            )}
          </section>
          {id && <Statement key={id} id={id} account={chosen ?? null} bank={bank} reload={state.reload} />}
        </>
      )}
    </FinanceFrame>
  );
}

function Statement({
  id,
  account,
  bank,
  reload,
}: {
  id: string;
  account: C.FinanceAccount | null;
  bank?: C.BankReconciliationAccount;
  reload: () => void;
}) {
  const { finance, session, can } = useCommerce();
  const { params, update } = useFinanceUrl();
  const scope = useFinanceScope();
  const today = unitToday(session.units.find((u) => u.id === account?.unitId)?.timezone ?? scope.timezone);
  const period = oneOf(PERIODS, params.get("periodo")) ?? "mes";
  const { from, to } = rangeOf(period, today, validDate(params.get("de")), validDate(params.get("ate")));
  const inverted = !!from && !!to && from > to;
  const summary = useLoad(
    useCallback(
      () => (inverted ? Promise.resolve(null) : finance.statement(id, { from, to, limit: 1 })),
      [finance, id, from, to, inverted],
    ),
  );
  const list = useList(
    useCallback(
      (cursor?: string) =>
        inverted
          ? Promise.resolve({ items: [], nextCursor: null })
          : finance.statement(id, { from, to, cursor, limit: 50 }),
      [finance, id, from, to, inverted],
    ),
  );
  const refresh = () => {
    summary.reload();
    list.reload();
    reload();
  };
  const p = summary.data?.period;
  const blind = summary.error instanceof ProblemError && summary.error.code === "cash.session_active";
  const span = from && to ? `${shortDate(from)} a ${shortDate(to)}` : "desde o primeiro lançamento";
  return (
    <>
      <Panel
        title={account?.name ?? "Movimentos da conta"}
        aside={
          <div className="flex flex-wrap items-center gap-2">
            {bank?.canWrite && (
              <StatementUpload
                account={bank}
                label="Importar extrato (OFX)"
                onUploaded={(message) => {
                  toast.success(message);
                  refresh();
                }}
              />
            )}
            {account && (
              <AccountActions
                account={account}
                onDone={() => {
                  refresh();
                  toast.success("Conta salva.");
                }}
              />
            )}
          </div>
        }
      >
        <div className="space-y-4 p-4">
          {account && (
            <p className="text-sm text-muted-foreground">
              {[
                C.FINANCE_ACCOUNT_KIND_LABELS[account.kind],
                account.legalEntityName,
                account.unitName ?? "Rede",
                account.kind === "bank" &&
                  (account.accountNumber
                    ? `banco ${account.bankCode}, agência ${account.branch}, conta ${account.accountNumber}`
                    : "sem agência e conta cadastradas"),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
          <Toolbar>
            <Choice
              label="Período"
              value={period}
              options={PERIODS.map((v) => [v, PERIOD_LABELS[v]] as const)}
              onChange={(v) =>
                update({
                  periodo: v === "mes" ? null : v,
                  ...(v === "datas"
                    ? { de: from ?? `${today.slice(0, 7)}-01`, ate: to ?? today }
                    : { de: null, ate: null }),
                })
              }
            />
            {period === "datas" && (
              <>
                <DateBox label="De" value={from!} onChange={(v) => update({ de: v })} />
                <DateBox label="Até" value={to!} onChange={(v) => update({ ate: v })} />
              </>
            )}
          </Toolbar>
          {inverted && (
            <p role="alert" className="text-sm text-danger">
              O fim do período precisa ser igual ou posterior ao início.
            </p>
          )}
          {blind ? (
            <p className="rounded-lg bg-info-soft px-4 py-3 text-sm">
              O extrato do caixa fica guardado durante a sessão aberta e a conferência. Ele volta quando a sessão for
              fechada.
            </p>
          ) : (
            <Problem state={summary} />
          )}
          {summary.data &&
            (p ? (
              <dl
                aria-label={`Resumo: ${span}`}
                className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg bg-muted/50 p-4 @2xl:grid-cols-4"
              >
                {(
                  [
                    ["Saldo inicial", p.opening, from ? `antes de ${shortDate(from)}` : "conta zerada"],
                    ["Entradas", p.inflow, span],
                    ["Saídas", p.outflow, span],
                    ["Saldo final no sistema", p.closing, to ? `em ${shortDate(to)}` : "hoje"],
                  ] as const
                ).map(([label, value, hint]) => (
                  <div key={label} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="text-base font-semibold @2xl:text-lg">
                      <Money value={value} className={value.startsWith("-") ? "text-danger" : ""} />
                    </dd>
                    <dd className="text-xs text-muted-foreground">{hint}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="rounded-lg bg-info-soft px-4 py-3 text-sm">
                {(account?.kind ?? "bank") === "bank"
                  ? "O saldo desta conta é da rede. Aqui aparecem só os movimentos das unidades em que você tem acesso."
                  : "Saldo guardado durante a sessão de caixa em uso."}
              </p>
            ))}
          {account && !account.hasMovements && can("finance.write") && account.kind !== "transit" && (
            <p className="text-sm">
              Esta conta ainda não tem movimento.{" "}
              <Link className="font-medium text-link underline" href="/financeiro/saldo-inicial">
                Pedir o saldo inicial
              </Link>
            </p>
          )}
        </div>
      </Panel>
      {bank && <BankCheck bank={bank} />}
      {!blind && (
        <Panel title="Movimentos">
          {list.items.length > 0 && (
            <DataTable
              caption="Movimentos da conta"
              columns={[
                { label: "Data", kind: "date" },
                { label: "Movimento", kind: "main" },
                { label: "Valor", kind: "money" },
                { label: "Origem", kind: "action" },
              ]}
            >
              {list.items.map((m) => (
                <Row key={m.id}>
                  <Cell kind="date">{shortDate(m.businessDate)}</Cell>
                  <Cell kind="main">
                    {/* Quem pagou ou recebeu vem primeiro: é o que se compara com o extrato do banco. */}
                    <span className="font-medium break-words">
                      {m.titles[0]?.counterparty.name ?? m.description}
                      {m.titlesCount > 1 && ` · ${m.titlesCount} contas`}
                    </span>
                    <span className="block text-xs break-words text-muted-foreground">
                      {[
                        m.titles[0] && (m.titlesCount > 1 ? m.description : m.titles[0].description),
                        !m.titles[0] &&
                          !m.description.startsWith(C.FINANCE_MOVEMENT_KIND_LABELS[m.kind]) &&
                          C.FINANCE_MOVEMENT_KIND_LABELS[m.kind],
                        m.unitName && m.unitName !== account?.unitName && m.unitName,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </Cell>
                  <Cell kind="money" lead className="font-semibold">
                    <Money value={m.amount} signed />
                  </Cell>
                  <Cell kind="action">
                    {m.settlementBatchId ? (
                      <Link className="text-sm text-link underline" href={`/financeiro/baixas/${m.settlementBatchId}`}>
                        Ver baixa
                      </Link>
                    ) : m.transferId ? (
                      <Link
                        className="text-sm text-link underline"
                        href={`/financeiro/transferencias#transfer-${m.transferId}`}
                      >
                        Ver transferência
                      </Link>
                    ) : null}
                  </Cell>
                </Row>
              ))}
            </DataTable>
          )}
          <ListFooter
            list={list}
            noun={["movimento", "movimentos"]}
            filtered={period !== "tudo"}
            onClear={() => update({ periodo: "tudo", de: null, ate: null })}
            empty={{ title: "Nenhum movimento", description: "Esta conta ainda não recebeu nem pagou nada." }}
          />
          {list.busy && !list.items.length && <RowsLoading rows={2} />}
        </Panel>
      )}
    </>
  );
}

/** O que o sistema diz, o que o banco diz, e o que falta conferir entre os dois. */
function BankCheck({ bank }: { bank: C.BankReconciliationAccount }) {
  const { balance: b, coverage, pending, missingInBank } = bank;
  const [open, setOpen] = useState(false);
  const even = !!b && C.moneyToCents(b.difference) === 0n;
  const query = new URLSearchParams({ conta: bank.id, ...(coverage ? { de: coverage.from, ate: coverage.to } : {}) });
  return (
    <Panel
      title="Sistema e banco"
      aside={
        coverage && (
          <Button asChild variant={pending.count ? "default" : "outline"}>
            <Link href={`/financeiro/conciliacao?${query}`}>
              {pending.count
                ? `Conciliar ${plural(pending.count, "lançamento", "lançamentos")}`
                : "Abrir a conciliação"}
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        )
      }
    >
      <div className="space-y-4 p-4">
        {!coverage ? (
          <p className="text-sm text-muted-foreground">
            Nenhum extrato deste banco até agora. Baixe o arquivo OFX no site do banco e use Importar extrato: o sistema
            mostra o conteúdo antes de gravar e não repete lançamento.
          </p>
        ) : (
          <>
            {b && (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 @2xl:grid-cols-3">
                <div>
                  <dt className="text-xs text-muted-foreground">Saldo no sistema em {shortDate(b.on)}</dt>
                  <dd className="text-base font-semibold @2xl:text-lg">
                    <Money value={b.crm} />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Saldo no extrato em {shortDate(b.on)}</dt>
                  <dd className="text-base font-semibold @2xl:text-lg">
                    <Money value={b.bank} />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Diferença</dt>
                  <dd className={cn("text-base font-semibold @2xl:text-lg", even ? "text-success" : "text-warning")}>
                    {even ? "Nenhuma" : <Money value={b.difference} signed />}
                  </dd>
                </div>
              </dl>
            )}
            <p className="text-sm text-muted-foreground">
              Extrato de {shortDate(coverage.from)} a {shortDate(coverage.to)}.{" "}
              {pending.count
                ? `${plural(pending.count, "lançamento do banco espera", "lançamentos do banco esperam")} destino.`
                : "Todo lançamento do banco tem destino."}
              {missingInBank.count > 0 &&
                ` ${plural(missingInBank.count, "lançamento do sistema não apareceu", "lançamentos do sistema não apareceram")} no banco.`}
            </p>
            {coverage.gaps.length > 0 && (
              <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
                Falta o extrato de{" "}
                {coverage.gaps
                  .slice(0, 3)
                  .map((g) => (g.from === g.to ? shortDate(g.from) : `${shortDate(g.from)} a ${shortDate(g.to)}`))
                  .join(", ")}
                {coverage.gaps.length > 3 && ` e de mais ${coverage.gaps.length - 3} períodos`}.
              </p>
            )}
            {b && !even && <Difference balance={b} openedOn={bank.openedOn} />}
            <Details title="Extratos já importados" onToggle={setOpen}>
              {open && <StatementList accountId={bank.id} />}
            </Details>
          </>
        )}
      </div>
    </Panel>
  );
}
