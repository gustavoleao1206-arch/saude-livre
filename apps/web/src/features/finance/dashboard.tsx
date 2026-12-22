"use client";
import { Filter } from "@/features/finance/shared";
import Link from "next/link";
import { useCallback, useState } from "react";
import { Line, LineChart, CartesianGrid, XAxis, YAxis } from "recharts";
import * as C from "@sl/contracts";
import { ChartCard } from "@/components/ds/chart-card";
import { ChartContainer } from "@/components/ui/chart";
import {
  CommercePage,
  useCommerce,
  useLoad,
  LoadState,
  Section,
  Table,
  Notice,
  optionsFor,
  dateLabel,
  formatMoney,
} from "@/features/sales/shared";
import { SignedMoney, unitToday } from "./shared";
import { CashFlowWorkspace } from "./workspace/cash-flow";
import { FinanceSwitch } from "./workspace/frame";
import { SettingsWorkspace } from "./workspace/settings";
export const alertLabels: Record<C.FinanceAlertKind, string> = {
  title_to_review: "Títulos a conferir",
  payable_to_approve: "Pagamentos a aprovar",
  title_overdue: "Títulos vencidos",
  title_flagged: "Títulos com marcas",
  refund_to_pay: "Devoluções a pagar",
  deposit_in_transit: "Dinheiro em trânsito",
  counter_pix_unconfirmed: "PIX ou transferência não confirmado",
  acquirer_debit_open: "Débito do adquirente pendente",
  ledger_divergence: "Divergência do razão",
  paid_upfront_to_review: "Despesas já pagas a conferir",
  recurring_to_approve: "Despesas fixas a aprovar",
};
export function FinanceDashboardPage() {
  return (
    <FinanceSwitch
      next={<CashFlowWorkspace />}
      classic={
        <CommercePage title="Fluxo de caixa" finance permission="finance.read">
          <Dashboard />
        </CommercePage>
      }
    />
  );
}
function Dashboard() {
  const { finance, session, unitId, timezone, network, can, canAt } = useCommerce();
  const today = unitToday(timezone);
  const [unit, setUnit] = useState(unitId),
    [from, setFrom] = useState(today.slice(0, 7) + "-01"),
    [to, setTo] = useState(today),
    [group, setGroup] = useState<C.CashFlowGroup>("day");
  const state = useLoad(
    useCallback(
      () => finance.cashFlow({ unitId: unit || undefined, from, to, groupBy: group }),
      [finance, unit, from, to, group],
    ),
  );
  const alerts = useLoad(useCallback(() => finance.alerts({ unitId: unit || undefined }), [finance, unit]));
  const r = state.data;
  return (
    <>
      <Section title="Realizado e previsto">
        <p className="text-sm text-muted-foreground">
          Entradas e saídas pelo dia da unidade. Transferências entre contas ficam fora do realizado.
        </p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Filter
            label="Alcance"
            value={unit || "network"}
            onChange={(v) => setUnit(v === "network" ? "" : v)}
            options={{
              ...(network("finance.read") ? { network: "Consolidado da rede" } : {}),
              ...optionsFor(session.units.filter((u) => canAt(u.id, "finance.read"))),
            }}
          />
          <Filter label="Período de" value={from} onChange={setFrom} type="date" />
          <Filter label="Período até" value={to} onChange={setTo} type="date" />
          <Filter
            label="Agrupamento"
            value={group}
            onChange={(v) => setGroup(v as C.CashFlowGroup)}
            options={C.CASH_FLOW_GROUP_LABELS}
          />
        </div>
        <p className="text-xs text-muted-foreground">Consulte até 400 dias por vez.</p>
        <LoadState state={state} />
        {r && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["Entradas realizadas", r.totals.realizedIn],
              ["Saídas realizadas", r.totals.realizedOut],
              ["Entradas previstas", r.totals.forecastIn],
              ["Saídas previstas", r.totals.forecastOut],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border bg-muted/30 p-4">
                <p className="text-sm text-muted-foreground">{label}</p>
                <p className="mt-2 text-xl font-semibold tabular-nums">{formatMoney(value!)}</p>
              </div>
            ))}
          </div>
        )}
      </Section>
      {r && (
        <>
          <ChartCard
            title="Evolução do caixa"
            description="Valores em reais. A tabela abaixo apresenta os valores exatos e é a fonte acessível."
          >
            <div aria-hidden="true">
              <ChartContainer
                className="h-64 w-full"
                config={{
                  realizedIn: { label: "Entradas realizadas" },
                  realizedOut: { label: "Saídas realizadas" },
                  forecastIn: { label: "Entradas previstas" },
                  forecastOut: { label: "Saídas previstas" },
                  net: { label: "Líquido" },
                }}
              >
                <LineChart
                  accessibilityLayer={false}
                  data={r.rows.map((row) => ({
                    ...row,
                    realizedIn: Number(row.realizedIn),
                    realizedOut: Number(row.realizedOut),
                    forecastIn: Number(row.forecastIn),
                    forecastOut: Number(row.forecastOut),
                    net: Number(row.net),
                  }))}
                >
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="period" tickFormatter={(v) => dateLabel(String(v))} />
                  <YAxis width={65} />
                  <Line dataKey="realizedIn" stroke="var(--color-primary)" dot={false} isAnimationActive={false} />
                  <Line dataKey="realizedOut" stroke="var(--color-danger)" dot={false} isAnimationActive={false} />
                  <Line
                    dataKey="forecastIn"
                    stroke="var(--color-primary)"
                    strokeDasharray="5 3"
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    dataKey="forecastOut"
                    stroke="var(--color-danger)"
                    strokeDasharray="5 3"
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    dataKey="net"
                    stroke="var(--color-muted-foreground)"
                    strokeDasharray="2 3"
                    dot={false}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ChartContainer>
            </div>
            <p className="my-3 text-xs text-muted-foreground">
              Linhas contínuas: realizado · tracejadas: previsto · pontilhada: líquido.
            </p>
            <Table
              caption="Fluxo de caixa: valores exatos em reais"
              labels={[
                "Período",
                "Entradas realizadas",
                "Saídas realizadas",
                "Entradas previstas",
                "Saídas previstas",
                "Líquido",
              ]}
            >
              {r.rows.map((row) => (
                <tr key={row.period}>
                  <td>{dateLabel(row.period)}</td>
                  <td>{formatMoney(row.realizedIn)}</td>
                  <td>{formatMoney(row.realizedOut)}</td>
                  <td>{formatMoney(row.forecastIn)}</td>
                  <td>{formatMoney(row.forecastOut)}</td>
                  <td>
                    <SignedMoney value={row.net} />
                  </td>
                </tr>
              ))}
              <tr>
                <td>Total</td>
                <td>{formatMoney(r.totals.realizedIn)}</td>
                <td>{formatMoney(r.totals.realizedOut)}</td>
                <td>{formatMoney(r.totals.forecastIn)}</td>
                <td>{formatMoney(r.totals.forecastOut)}</td>
                <td>
                  <SignedMoney value={r.totals.net} />
                </td>
              </tr>
            </Table>
          </ChartCard>
          <Section title="Valores fora da série">
            <dl className="grid gap-4 sm:grid-cols-2">
              {[
                ["A receber vencido antes do período", r.overdueIn],
                ["A pagar vencido antes do período", r.overdueOut],
                ["A receber sem vencimento", r.noDueIn],
                ["A pagar sem vencimento", r.noDueOut],
                ["Dinheiro em trânsito", r.inTransit],
                ["Saldo das vendas a pessoas em aberto", r.personSalesOpen],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="text-lg font-semibold">{formatMoney(value!)}</dd>
                </div>
              ))}
            </dl>
            <Notice>Vendas a pessoas aparecem somente somadas, sem nomes ou itens.</Notice>
            {can("sales.read") && (
              <Link href="/vendas" className="underline">
                Consultar vendas
              </Link>
            )}
          </Section>
        </>
      )}
      <Section title="Alertas financeiros">
        <LoadState state={alerts} />
        {alerts.data && !alerts.data.items.length && <p>Nenhum alerta financeiro neste alcance.</p>}
        <ul className="space-y-3">
          {alerts.data?.items.map((a, i) => (
            <li key={`${a.kind}:${a.refId}:${i}`} className="rounded-xl border p-4">
              <p className="font-medium">{alertLabels[a.kind]}</p>
              <p className="mt-1 text-sm">{a.message}</p>
              {(a.refId || ["paid_upfront_to_review", "recurring_to_approve"].includes(a.kind)) && (
                <Link
                  className="mt-2 inline-block underline"
                  href={
                    a.kind === "paid_upfront_to_review"
                      ? "/financeiro/pagar?conferencia=pendente"
                      : a.kind === "recurring_to_approve"
                        ? "/financeiro/despesas-fixas?status=pending_approval"
                        : a.kind === "deposit_in_transit"
                          ? `/financeiro/transferencias#transfer-${a.refId}`
                          : `/financeiro/titulos/${a.refId}`
                  }
                >
                  Consultar{" "}
                  {a.kind === "paid_upfront_to_review"
                    ? "conferências pendentes"
                    : a.kind === "recurring_to_approve"
                      ? "despesas fixas a aprovar"
                      : a.kind === "deposit_in_transit"
                        ? "transferência"
                        : "título"}
                </Link>
              )}
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
export function FinanceConfigurationPage() {
  return <FinanceSwitch next={<SettingsWorkspace />} classic={<ClassicConfiguration />} />;
}
function ClassicConfiguration() {
  return (
    <CommercePage title="Configurações financeiras" finance permission="finance.read">
      <Section title="Configuração da rede">
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            ["contas", "Contas"],
            ["saldo-inicial", "Saldo inicial"],
            ["unidade", "Unidade"],
            ["adquirentes", "Adquirentes"],
            ["categorias", "Categorias"],
          ].map(([path, label]) => (
            <Link
              key={path}
              href={`/financeiro/${path}`}
              className="rounded-xl border p-4 font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              {label}
            </Link>
          ))}
        </div>
      </Section>
    </CommercePage>
  );
}
