"use client";
import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import { ArrowRight, TriangleAlert } from "lucide-react";
import { Bar, CartesianGrid, ComposedChart, Line, ReferenceDot, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ChartContainer } from "@/components/ui/chart";
import { cn } from "cn";
import { useCommerce, useLoad } from "@/features/sales/shared";
import { unitToday } from "../shared";
import { addDays, maxDay, minDay, monthEnd } from "./dates";
import { FinanceFrame, FinanceGate } from "./frame";
import { TitleDrawer } from "./title-drawer";
import { useFinanceOptions } from "../title-form";
import {
  Balance,
  Cell,
  Choice,
  DataTable,
  DateBox,
  Drawer,
  Loading,
  Metrics,
  Money,
  Panel,
  plural,
  Problem,
  Row,
  RowsLoading,
  Segments,
  shortDate,
  Toolbar,
} from "./ui";
import { oneOf, useFinanceScope, useFinanceUrl, validDate } from "./url";
import styles from "./workspace.module.css";

const PERIODS = ["mes", "proximos-30", "proximos-90", "ultimos-30", "ano", "datas"] as const;
type Period = (typeof PERIODS)[number];
const PERIOD_LABELS: Record<Period, string> = {
  mes: "Este mês",
  "proximos-30": "Próximos 30 dias",
  "proximos-90": "Próximos 90 dias",
  "ultimos-30": "Últimos 30 dias",
  ano: "Este ano",
  datas: "Escolher datas",
};
function periodRange(period: Period, today: string, from: string | null, to: string | null) {
  switch (period) {
    case "proximos-30":
      return { from: today, to: addDays(today, 30) };
    case "proximos-90":
      return { from: today, to: addDays(today, 90) };
    case "ultimos-30":
      return { from: addDays(today, -30), to: today };
    case "ano":
      return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
    case "datas":
      return { from: from ?? `${today.slice(0, 7)}-01`, to: to ?? monthEnd(today) };
    default:
      return { from: `${today.slice(0, 7)}-01`, to: monthEnd(today) };
  }
}
const cents = C.moneyToCents;
const minus = (value: string) => (cents(value) === 0n ? value : `-${value}`);
const add = (...values: string[]) => C.centsToMoney(values.reduce((n, v) => n + cents(v), 0n));
const periodLabel = (period: string, group: C.CashFlowGroup, to: string) =>
  group === "day"
    ? shortDate(period)
    : group === "week"
      ? `${shortDate(period).slice(0, 5)} a ${shortDate(minDay(addDays(period, 6), to)).slice(0, 5)}`
      : new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(
          new Date(`${period}T12:00:00Z`),
        );
const periodEnd = (period: string, group: C.CashFlowGroup, to: string) =>
  minDay(group === "day" ? period : group === "week" ? addDays(period, 6) : monthEnd(period), to);

interface Explain {
  title: string;
  from: string;
  to: string;
  side: "in" | "out" | null;
  /** O saldo de onde a conta parte e aonde chega, quando a pessoa pode ver. */
  opening?: string | null;
  closing?: string | null;
  /** A conta pronta do período inteiro. */
  sums?: readonly (readonly [string, string, "total"?])[];
}

export function CashFlowWorkspace() {
  return (
    <FinanceGate title="Fluxo de caixa">
      <CashFlow />
    </FinanceGate>
  );
}

function CashFlow() {
  const { finance } = useCommerce();
  const scope = useFinanceScope();
  const { params, update } = useFinanceUrl();
  const today = unitToday(scope.timezone);
  const period = oneOf(PERIODS, params.get("periodo")) ?? "mes";
  const group = oneOf(C.CASH_FLOW_GROUPS, params.get("agrupar")) ?? (period === "ano" ? "month" : "day");
  const { from, to } = periodRange(period, today, validDate(params.get("de")), validDate(params.get("ate")));
  const checked = C.CashFlowQuerySchema.safeParse({ from, to, groupBy: group });
  const invalid = checked.success ? null : checked.error.issues[0]!.message;
  const [explain, setExplain] = useState<Explain | null>(null);
  const { unitId } = scope;
  const state = useLoad(
    useCallback(
      () =>
        invalid ? Promise.resolve(null) : finance.cashFlow({ unitId: unitId ?? undefined, from, to, groupBy: group }),
      [finance, unitId, from, to, group, invalid],
    ),
  );
  const alerts = useLoad(useCallback(() => finance.alerts({ unitId: unitId ?? undefined }), [finance, unitId]));
  const flow = state.data;
  const p = flow?.projection;
  const sum = (pick: (r: C.CashFlowProjectionRow) => string) => add("0.00", ...(p?.rows ?? []).map(pick));
  const realizedIn = sum((r) => r.realizedIn);
  const realizedOut = sum((r) => r.realizedOut);
  const forecastIn = sum((r) => r.forecastIn);
  const forecastOut = sum((r) => r.forecastOut);
  const other = sum((r) => r.other ?? "0.00");
  const hidden = <span className="text-base font-medium text-muted-foreground">Reservado</span>;
  const split = (realized: string, forecast: string) =>
    forecast === "0.00" ? (
      "tudo realizado"
    ) : realized === "0.00" ? (
      "tudo previsto"
    ) : (
      <>
        <Money value={realized} /> realizado
      </>
    );
  const whole = { from, to, opening: p?.opening, closing: p?.closing };
  const moved = (p?.rows ?? []).filter((r) =>
    [r.realizedIn, r.realizedOut, r.forecastIn, r.forecastOut, r.other ?? "0.00"].some((v) => cents(v) !== 0n),
  );
  return (
    <FinanceFrame
      title="Fluxo de caixa"
      scoped
      description={
        <>
          {shortDate(from)} a {shortDate(to)}
          {to >= today && from <= today ? `, com o previsto a partir de hoje, ${shortDate(p?.cutoff ?? today)}` : ""}
        </>
      }
    >
      <Toolbar>
        <Choice
          label="Período"
          value={period}
          options={PERIODS.map((v) => [v, PERIOD_LABELS[v]] as const)}
          onChange={(v) =>
            update({
              periodo: v === "mes" ? null : v,
              ...(v === "datas" ? { de: from, ate: to } : { de: null, ate: null }),
              agrupar: null,
            })
          }
        />
        {period === "datas" && (
          <>
            <DateBox label="De" value={from} onChange={(v) => update({ de: v })} />
            <DateBox label="Até" value={to} onChange={(v) => update({ ate: v })} />
          </>
        )}
        <Segments
          label="Agrupar"
          value={group}
          options={[
            ["day", "Dia"],
            ["week", "Semana"],
            ["month", "Mês"],
          ]}
          onChange={(v) => update({ agrupar: v })}
        />
      </Toolbar>
      {invalid && (
        <p role="alert" className="text-sm text-danger">
          {invalid}
        </p>
      )}
      <Problem state={state} />
      {!flow && !state.error && !invalid && <Loading />}
      {flow && p && (
        <>
          <Metrics
            label="Resumo do período"
            items={[
              {
                key: "opening",
                label: "Saldo inicial",
                value: p.opening === null ? hidden : <Money value={p.opening} />,
                hint: `antes de ${shortDate(from)}`,
              },
              {
                key: "in",
                label: "Entradas",
                value: <Money value={add(realizedIn, forecastIn)} />,
                hint: split(realizedIn, forecastIn),
                tone: "info",
                onSelect: () => setExplain({ ...whole, title: "Entradas do período", side: "in" }),
              },
              {
                key: "out",
                label: "Saídas",
                value: <Money value={add(realizedOut, forecastOut)} />,
                hint: split(realizedOut, forecastOut),
                tone: "warning",
                onSelect: () => setExplain({ ...whole, title: "Saídas do período", side: "out" }),
              },
              {
                key: "closing",
                label: to >= p.cutoff ? "Saldo final previsto" : "Saldo final",
                value: p.closing === null ? hidden : <Money value={p.closing} />,
                hint:
                  p.current === null ? (
                    `em ${shortDate(to)}`
                  ) : (
                    <>
                      hoje, <Money value={p.current} />
                    </>
                  ),
                tone: p.closing?.startsWith("-") ? "danger" : "neutral",
                onSelect: () =>
                  setExplain({
                    ...whole,
                    title: "O que forma o saldo final",
                    side: null,
                    sums:
                      p.opening === null || p.closing === null
                        ? undefined
                        : [
                            ["Saldo inicial", p.opening],
                            ["Entradas", add(realizedIn, forecastIn)],
                            ["Saídas", minus(add(realizedOut, forecastOut))],
                            ...(cents(other) === 0n
                              ? []
                              : [["Saldo de abertura, transferência ou outra unidade", other] as const]),
                            ["Saldo final", p.closing, "total"],
                          ],
                  }),
              },
            ]}
          />
          {p.hidden && (
            <p className="rounded-lg bg-info-soft px-4 py-3 text-sm">
              {p.hidden === "cash_session"
                ? "Você está com um caixa aberto, e a contagem dele é às cegas: os saldos voltam a aparecer depois do fechamento."
                : "Esta unidade usa uma conta bancária dividida com outras unidades. O saldo dela só aparece para quem cuida da rede; entradas e saídas estão completas."}
            </p>
          )}
          {p.firstNegative && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/40 bg-danger-soft px-4 py-3">
              <p className="flex min-w-0 items-start gap-2 text-sm">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
                <span>
                  <strong className="font-semibold">
                    O saldo fica negativo em {shortDate(p.firstNegative.on)}:{" "}
                    <Money value={p.firstNegative.balance} className="text-danger" />.
                  </strong>{" "}
                  Conta o que vence até lá e o que já está vencido a pagar.
                </span>
              </p>
              <Button
                variant="outline"
                onClick={() =>
                  setExplain({
                    title: `De hoje até ${shortDate(p.firstNegative!.on)}`,
                    from: p.cutoff,
                    to: p.firstNegative!.on,
                    side: null,
                    opening: p.current,
                    closing: p.firstNegative!.balance,
                  })
                }
              >
                Ver o que explica
              </Button>
            </div>
          )}
          <FlowChart rows={p.rows} projection={p} group={group} to={to} />
          <Panel title="Movimento por período">
            {!moved.length ? (
              <p className="p-4 text-sm text-muted-foreground">Nenhuma entrada ou saída neste período.</p>
            ) : (
              <DataTable
                caption="Entradas, saídas e saldo por período"
                columns={[
                  { label: "Período", kind: "main" },
                  { label: "Entradas", kind: "money" },
                  { label: "Saídas", kind: "money" },
                  { label: "Saldo no fim", kind: "money" },
                  { label: "Lançamentos", kind: "action" },
                ]}
              >
                {moved.map((r) => {
                  const label = periodLabel(r.period, group, to);
                  const end = periodEnd(r.period, group, to);
                  const future = r.period > p.cutoff;
                  const has = r.period <= p.cutoff && end >= p.cutoff;
                  return (
                    <Row key={r.period}>
                      <Cell kind="main">
                        <span className="font-medium">{label}</span>
                        <span className="ml-2 text-xs text-muted-foreground">
                          {has ? (group === "day" ? "hoje" : "em andamento") : future ? "previsto" : ""}
                        </span>
                      </Cell>
                      <Cell kind="money" label="Entradas">
                        <Split realized={r.realizedIn} forecast={r.forecastIn} />
                      </Cell>
                      <Cell kind="money" label="Saídas">
                        <Split realized={r.realizedOut} forecast={r.forecastOut} />
                      </Cell>
                      <Cell kind="money" lead className="font-semibold">
                        {r.balance === null ? (
                          <span className="font-normal text-muted-foreground">Reservado</span>
                        ) : (
                          <Money value={r.balance} className={r.balance.startsWith("-") ? "text-danger" : ""} />
                        )}
                        {r.other !== null && cents(r.other) !== 0n && (
                          <span className="ml-auto block max-w-40 text-xs font-normal whitespace-normal text-muted-foreground @3xl:max-w-none">
                            inclui <Money value={r.other} signed /> de saldo inicial ou transferência
                          </span>
                        )}
                      </Cell>
                      <Cell kind="action">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-9 px-3"
                          aria-label={`Ver lançamentos: ${label}`}
                          onClick={() =>
                            setExplain({
                              title: label,
                              from: maxDay(r.period, from),
                              to: end,
                              side: null,
                              closing: r.balance,
                            })
                          }
                        >
                          Ver
                        </Button>
                      </Cell>
                    </Row>
                  );
                })}
              </DataTable>
            )}
            <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
              Dias sem movimento ficam fora da lista. Transferência entre contas não é entrada nem saída.
              {p.sharedWith.length > 0 && ` O saldo inclui a conta dividida com ${p.sharedWith.join(", ")}.`}
            </p>
          </Panel>
          <Attention flow={flow} alerts={alerts} />
        </>
      )}
      {explain && <ExplainDrawer explain={explain} cutoff={p?.cutoff ?? today} onClose={() => setExplain(null)} />}
    </FinanceFrame>
  );
}

function Split({ realized, forecast }: { realized: string; forecast: string }) {
  if (realized === "0.00" && forecast === "0.00") return <span className="text-muted-foreground">—</span>;
  return (
    <>
      {realized !== "0.00" && <Money value={realized} />}
      {forecast !== "0.00" && (
        <span className={realized === "0.00" ? "" : "text-xs text-muted-foreground @min-[44rem]:block"}>
          {realized !== "0.00" && " + "}
          <Money value={forecast} />
          {realized !== "0.00" && " previsto"}
        </span>
      )}
    </>
  );
}
function Legend() {
  return (
    <ul className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground", styles.chart)}>
      <li className="flex items-center gap-1.5">
        <span className="size-2.5 rounded-sm bg-[var(--flow-in)]" aria-hidden="true" />
        Entradas
      </li>
      <li className="flex items-center gap-1.5">
        <span className="size-2.5 rounded-sm bg-[var(--flow-out)]" aria-hidden="true" />
        Saídas
      </li>
      <li>Cor cheia: realizado · clara: previsto</li>
    </ul>
  );
}

const compact = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
function FlowChart({
  rows,
  projection: p,
  group,
  to,
}: {
  rows: readonly C.CashFlowProjectionRow[];
  projection: C.CashFlowProjection;
  group: C.CashFlowGroup;
  to: string;
}) {
  const data = useMemo(
    () =>
      rows.map((r) => {
        const end = periodEnd(r.period, group, to);
        const balance = r.balance === null ? null : Number(r.balance);
        return {
          ...r,
          rIn: Number(r.realizedIn),
          fIn: Number(r.forecastIn),
          rOut: -Number(r.realizedOut),
          fOut: -Number(r.forecastOut),
          past: end <= p.cutoff ? balance : null,
          // O previsto começa no último ponto realizado, para a linha não se partir.
          future: end >= p.cutoff || addDays(end, group === "day" ? 1 : 7) > p.cutoff ? balance : null,
        };
      }),
    [rows, group, to, p.cutoff],
  );
  const cut = rows.find((r) => r.period <= p.cutoff && periodEnd(r.period, group, to) >= p.cutoff)?.period;
  const negative =
    p.firstNegative &&
    rows.find((r) => r.period <= p.firstNegative!.on && periodEnd(r.period, group, to) >= p.firstNegative!.on);
  if (!rows.length) return null;
  return (
    <section aria-label="Gráfico do fluxo de caixa" className="rounded-xl border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{p.closing === null ? "Entradas e saídas" : "Saldo dia a dia"}</h2>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <Legend />
          {p.closing !== null && (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="h-0.5 w-4 bg-primary" aria-hidden="true" />
              Saldo (tracejado: previsto)
            </span>
          )}
        </div>
      </div>
      <div aria-hidden="true" className={styles.chart}>
        <ChartContainer config={{ rIn: { label: "Entradas" } }} className="h-56 w-full @2xl:h-72">
          <ComposedChart
            // O desenho é decorativo (a tabela tem os mesmos números): fora da ordem do teclado.
            accessibilityLayer={false}
            data={data}
            stackOffset="sign"
            margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
            barCategoryGap="25%"
          >
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="period"
              tickLine={false}
              minTickGap={24}
              tickFormatter={(v) =>
                group === "month"
                  ? String(v).slice(0, 7).split("-").reverse().join("/")
                  : shortDate(String(v)).slice(0, 5)
              }
            />
            <YAxis width={56} tickLine={false} axisLine={false} tickFormatter={(v) => compact.format(Number(v))} />
            <Tooltip
              cursor={{ fill: "var(--muted)", opacity: 0.5 }}
              content={({ active, payload }) => {
                const r = payload?.[0]?.payload as (typeof data)[number] | undefined;
                return active && r ? (
                  <div className="rounded-lg border bg-popover p-3 text-xs text-popover-foreground shadow-md">
                    <p className="mb-1 font-semibold">{periodLabel(r.period, group, to)}</p>
                    {(
                      [
                        ["Entradas realizadas", r.realizedIn],
                        ["Entradas previstas", r.forecastIn],
                        ["Saídas realizadas", r.realizedOut],
                        ["Saídas previstas", r.forecastOut],
                      ] as const
                    )
                      .filter(([, v]) => v !== "0.00")
                      .map(([label, v]) => (
                        <p key={label} className="flex justify-between gap-4">
                          <span>{label}</span>
                          <Money value={v} className="font-medium" />
                        </p>
                      ))}
                    {r.balance !== null && (
                      <p className="flex justify-between gap-4">
                        <span>Saldo no fim</span>
                        <Money value={r.balance} className="font-semibold" />
                      </p>
                    )}
                  </div>
                ) : null;
              }}
            />
            <ReferenceLine y={0} stroke="var(--muted-foreground)" />
            {cut && (
              <ReferenceLine
                x={cut}
                stroke="var(--muted-foreground)"
                strokeDasharray="3 3"
                label={{ value: "Hoje", position: "insideTopRight", fontSize: 11, fill: "var(--muted-foreground)" }}
              />
            )}
            <Bar dataKey="rIn" stackId="flow" fill="var(--flow-in)" maxBarSize={24} isAnimationActive={false} />
            <Bar
              dataKey="fIn"
              stackId="flow"
              fill="var(--flow-in)"
              fillOpacity={0.45}
              maxBarSize={24}
              isAnimationActive={false}
            />
            <Bar dataKey="rOut" stackId="flow" fill="var(--flow-out)" maxBarSize={24} isAnimationActive={false} />
            <Bar
              dataKey="fOut"
              stackId="flow"
              fill="var(--flow-out)"
              fillOpacity={0.45}
              maxBarSize={24}
              isAnimationActive={false}
            />
            <Line
              dataKey="past"
              type="stepAfter"
              stroke="var(--primary)"
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
            <Line
              dataKey="future"
              type="stepAfter"
              stroke="var(--primary)"
              strokeWidth={2}
              strokeDasharray="5 4"
              dot={false}
              isAnimationActive={false}
            />
            {negative?.balance && (
              <ReferenceDot
                x={negative.period}
                y={Number(negative.balance)}
                r={5}
                fill="var(--danger)"
                stroke="var(--card)"
                strokeWidth={2}
              />
            )}
          </ComposedChart>
        </ChartContainer>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Os valores exatos estão na lista abaixo.</p>
    </section>
  );
}

const ALERT_LINKS: Partial<Record<C.FinanceAlertKind, readonly [string, string, string]>> = {
  title_to_review: ["conta a conferir", "contas a conferir", "/financeiro/pagar?situacao=conferir"],
  payable_to_approve: ["pagamento a aprovar", "pagamentos a aprovar", "/financeiro/pagar?situacao=aprovar"],
  paid_upfront_to_review: [
    "despesa já paga a conferir",
    "despesas já pagas a conferir",
    "/financeiro/pagar?situacao=pagas-conferir",
  ],
  recurring_to_approve: [
    "despesa fixa a aprovar",
    "despesas fixas a aprovar",
    "/financeiro/despesas-fixas?status=pending_approval",
  ],
  refund_to_pay: ["devolução a pagar", "devoluções a pagar", "/financeiro/pagar?origem=refund"],
  deposit_in_transit: ["depósito a confirmar", "depósitos a confirmar", "/financeiro/transferencias?situacao=transito"],
  acquirer_debit_open: [
    "débito de cartão pendente",
    "débitos de cartão pendentes",
    "/financeiro/pagar?origem=acquirer_debit",
  ],
};
/** O que pede decisão, contado uma vez só e com o caminho para resolver. */
function Attention({
  flow,
  alerts,
}: {
  flow: C.CashFlow;
  alerts: { data?: C.FinanceAlertList; error?: unknown; reload: () => void };
}) {
  const { can } = useCommerce();
  const scope = useFinanceScope();
  const items = alerts.data?.items ?? [];
  const grouped = C.FINANCE_ALERT_KINDS.filter((k) => ALERT_LINKS[k] && items.some((a) => a.kind === k)).map((k) => {
    const n = items.filter((a) => a.kind === k).length;
    const [one, many, href] = ALERT_LINKS[k]!;
    return { key: k, text: plural(n, one, many), href: scope.href(href) };
  });
  const single = items.filter((a) =>
    ["title_flagged", "counter_pix_unconfirmed", "ledger_divergence"].includes(a.kind),
  );
  const p = flow.projection;
  const outside = [
    [
      "A receber já vencido",
      p.overdueIn,
      "Fora da previsão: não se sabe quando chega.",
      "/financeiro/receber?prazo=vencidas",
    ],
    ["A pagar já vencido", p.overdueOut, "Contado como saída de hoje.", "/financeiro/pagar?prazo=vencidas"],
    ["A pagar sem vencimento", flow.noDueOut, "Fora da previsão até ter a data.", "/financeiro/pagar?prazo=sem-data"],
    [
      "A receber sem vencimento",
      flow.noDueIn,
      "Fora da previsão até ter a data.",
      "/financeiro/receber?prazo=sem-data",
    ],
    [
      "Dinheiro em trânsito",
      flow.inTransit,
      scope.network && !scope.all
        ? "Sangrias e depósitos desta unidade sem confirmação. A lista abre com todas as unidades."
        : "Sangrias e depósitos ainda sem confirmação.",
      "/financeiro/transferencias?situacao=transito",
    ],
    [
      "Vendas a pessoas em aberto",
      flow.personSalesOpen,
      "Somadas, sem nomes. Entram quando forem pagas.",
      can("sales.read") ? "/vendas" : null,
    ],
  ].filter((i): i is [string, string, string, string | null] => i[1] !== "0.00");
  return (
    <div className="grid gap-4 @3xl:grid-cols-2">
      <Panel title="Falta decidir">
        <Problem state={alerts} />
        {!alerts.data && !alerts.error && <RowsLoading rows={2} />}
        {alerts.data && !grouped.length && !single.length && (
          <p className="p-4 text-sm text-muted-foreground">Nada esperando por você aqui.</p>
        )}
        <ul className="divide-y">
          {grouped.map((g) => (
            <li key={g.key}>
              <Link
                href={g.href}
                className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-sm font-medium outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
              >
                {g.text}
                <ArrowRight className="size-4 text-muted-foreground" aria-hidden="true" />
              </Link>
            </li>
          ))}
          {single.map((a, i) => (
            <li key={`${a.kind}:${a.refId}:${i}`} className="px-4 py-2.5 text-sm">
              {a.refId ? (
                <Link className="text-link underline" href={`/financeiro/titulos/${a.refId}`}>
                  {a.message}
                </Link>
              ) : (
                a.message
              )}
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title="Fora ou no limite da previsão">
        {!outside.length && <p className="p-4 text-sm text-muted-foreground">Nenhum valor nesta situação.</p>}
        <ul className="divide-y">
          {outside.map(([label, value, text, href]) => {
            const content = (
              <>
                <span className="min-w-0">
                  <span className="block font-medium">{label}</span>
                  <span className="block text-xs text-muted-foreground">{text}</span>
                </span>
                <Money value={value} className="font-semibold" />
              </>
            );
            const box = "flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-sm";
            return (
              <li key={label}>
                {href ? (
                  <Link
                    href={scope.href(href)}
                    className={cn(box, "outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring")}
                  >
                    {content}
                  </Link>
                ) : (
                  <div className={box}>{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}

/** Até quantas páginas de 100 contas a explicação soma; acima disso, a lista completa responde melhor. */
const EXPLAIN_PAGES = 5;
/** Os lançamentos por trás de um número: o que já aconteceu e o que está previsto. */
function ExplainDrawer({ explain: e, cutoff, onClose }: { explain: Explain; cutoff: string; onClose: () => void }) {
  const { finance } = useCommerce();
  const scope = useFinanceScope();
  const options = useFinanceOptions();
  const { unitId } = scope;
  const [title, setTitle] = useState<C.FinanceTitleListItem | null>(null);
  const past = e.from <= cutoff;
  const future = e.to >= cutoff;
  const forecastFrom = maxDay(e.from, cutoff);
  const state = useLoad(
    useCallback(async () => {
      const titles = async (direction: C.FinanceTitleDirection) => {
        if (!future || e.side === (direction === "payable" ? "in" : "out")) return null;
        const items: C.FinanceTitleListItem[] = [];
        let cursor: string | undefined;
        for (let n = 0; n < EXPLAIN_PAGES; n++) {
          const page = await finance.searchTitles({
            direction,
            unitId,
            openOnly: true,
            // O que já venceu a pagar pode sair a qualquer momento: conta no dia do corte.
            dueFrom: direction === "payable" && e.from <= cutoff ? null : forecastFrom,
            dueTo: e.to,
            cursor,
            limit: 100,
          });
          items.push(...page.items);
          if (!page.nextCursor) return { items, more: false };
          cursor = page.nextCursor;
        }
        return { items, more: true };
      };
      const [moves, payable, receivable] = await Promise.all([
        past
          ? finance.cashMovements({
              unitId: unitId ?? undefined,
              from: e.from,
              to: minDay(e.to, cutoff),
              side: e.side ?? undefined,
              limit: 100,
            })
          : null,
        titles("payable"),
        titles("receivable"),
      ]);
      return { moves, payable, receivable };
    }, [finance, unitId, e, cutoff, past, future, forecastFrom]),
  );
  const d = state.data;
  const total = (page: { items: readonly C.FinanceTitleListItem[] } | null | undefined) =>
    C.centsToMoney((page?.items ?? []).reduce((n, t) => n + cents(t.openAmount), 0n));
  // Com contas demais para listar, a soma da lista não fecha com o saldo: a conta pronta não aparece.
  const explainsBalance = (!past || e.from === cutoff) && !d?.payable?.more && !d?.receivable?.more;
  return (
    <>
      <Drawer
        title={e.title}
        description={`${shortDate(e.from)}${e.to === e.from ? "" : ` a ${shortDate(e.to)}`} · ${scope.label}`}
        onClose={onClose}
      >
        <Problem state={state} />
        {!d && !state.error && <RowsLoading />}
        {e.sums && <Balance rows={e.sums} />}
        {d && !e.sums && explainsBalance && e.opening && e.closing && e.side === null && (
          <Balance
            rows={[
              ["Saldo de agora", e.opening],
              ["A receber no período", total(d.receivable)],
              ["A pagar no período, com o que já venceu", minus(total(d.payable))],
              ["Saldo previsto", e.closing, "total"],
            ]}
          />
        )}
        {d && (
          <>
            {(["payable", "receivable"] as const).map((direction) => {
              const page = d[direction];
              if (!page || !page.items.length) return null;
              return (
                <section key={direction} className="space-y-2">
                  <h3 className="flex items-baseline justify-between gap-3 text-sm font-semibold">
                    {direction === "payable" ? "Previsto a pagar" : "Previsto a receber"}
                    {page.more ? (
                      <span className="font-normal text-muted-foreground">as {page.items.length} primeiras</span>
                    ) : (
                      <Money value={total(page)} />
                    )}
                  </h3>
                  <ul className="divide-y rounded-xl border bg-card">
                    {page.items.map((t) => (
                      <li key={t.id}>
                        <button
                          type="button"
                          onClick={() => setTitle(t)}
                          className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="min-w-0">
                            <span className="block font-medium break-words">{t.counterparty.name}</span>
                            <span className="block text-xs break-words text-muted-foreground">
                              {t.dueOn && shortDate(t.dueOn)}
                              {t.overdue && <span className="font-medium text-danger"> vencida</span>} · {t.description}
                              {t.status === "partially_settled" && " · saldo de uma conta paga em parte"}
                            </span>
                          </span>
                          <Money value={t.openAmount} className="font-semibold" />
                        </button>
                      </li>
                    ))}
                  </ul>
                  {page.more && (
                    <Link
                      className="text-sm text-link underline"
                      href={scope.href(
                        direction === "payable"
                          ? `/financeiro/pagar?prazo=periodo${e.from <= cutoff ? "" : `&de=${forecastFrom}`}&ate=${e.to}`
                          : `/financeiro/receber?prazo=periodo&de=${forecastFrom}&ate=${e.to}`,
                      )}
                    >
                      Há mais contas: ver a lista completa
                    </Link>
                  )}
                </section>
              );
            })}
            {d.moves && d.moves.items.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-sm font-semibold">Já realizado</h3>
                <ul className="divide-y rounded-xl border bg-card">
                  {d.moves.items.map((m) => (
                    <li key={m.id} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="block font-medium break-words">
                          {m.titles[0]?.counterparty.name ?? C.FINANCE_MOVEMENT_KIND_LABELS[m.kind]}
                          {m.titlesCount > 1 && ` e mais ${m.titlesCount - 1}`}
                        </span>
                        <span className="block text-xs break-words text-muted-foreground">
                          {[shortDate(m.businessDate), m.account.name, m.description].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      <Money value={m.amount} signed className="font-semibold" />
                    </li>
                  ))}
                </ul>
                {d.moves.nextCursor && (
                  <Link className="text-sm text-link underline" href="/financeiro/contas">
                    Há mais lançamentos: ver o extrato da conta
                  </Link>
                )}
              </section>
            )}
            {!d.moves?.items.length && !d.payable?.items.length && !d.receivable?.items.length && (
              <p className="text-sm text-muted-foreground">Nenhum lançamento neste recorte.</p>
            )}
            {!!d.moves?.hiddenRegisters && (
              <p className="text-xs text-muted-foreground">
                {plural(d.moves.hiddenRegisters, "caixa aberto fica", "caixas abertos ficam")} fora desta lista até a
                conferência.
              </p>
            )}
          </>
        )}
      </Drawer>
      {title && (
        <TitleDrawer
          id={title.id}
          direction={title.direction}
          task={null}
          options={options.data}
          onClose={() => setTitle(null)}
          onChange={state.reload}
        />
      )}
    </>
  );
}
