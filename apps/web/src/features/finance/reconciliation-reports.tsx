"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import {
  formatMoney,
  ListState,
  LoadState,
  Section,
  SupplyBadge,
  useCommerce,
  useCursor,
  useLoad,
} from "@/features/sales/shared";
import { formatDate } from "@/lib/format";
import { linkClass, plural } from "./reconciliation-shared";
import { Filter, ResponsiveFinanceTable, unitToday } from "./shared";

const validMonth = (month: string) => C.CompetenceMonthSchema.safeParse(month).success;
const monthError = (month: string) => (validMonth(month) ? undefined : "Escolha um mês válido.");
const positive = (value: string) => C.moneyToCents(value) > 0n;
const signed = (value: string) =>
  value.startsWith("-") ? `−\u00a0${formatMoney(value.slice(1))}` : formatMoney(value);
const percent = (value: string | null) => (value === null ? "—" : `${value.replace("-", "−").replace(".", ",")}%`);

/** Cartões do mês, pelo vencimento e pelo que entrou: a taxa do cadastro e a que a adquirente cobrou de fato. */
export function CardReceivables() {
  const { session, timezone } = useCommerce();
  const [month, setMonth] = useState(() => unitToday(timezone).slice(0, 7));
  const [entity, setEntity] = useState("");
  const entities = Object.fromEntries(session.units.map((u) => [u.legalEntityId, u.legalEntityName]));
  return (
    <>
      <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Filter label="Mês" type="month" value={month} onChange={setMonth} error={monthError(month)} />
        {Object.keys(entities).length > 1 && (
          <Filter label="CNPJ" emptyLabel="Todos" value={entity} onChange={setEntity} options={entities} />
        )}
      </div>
      {validMonth(month) && <CardMonth key={`${month}:${entity}`} month={month} legalEntityId={entity || undefined} />}
    </>
  );
}
const DAY_WARNING: ReadonlySet<C.CardDayStatus> = new Set(["overdue", "partial"]);

function CardMonth({ month, legalEntityId }: { month: string; legalEntityId?: string }) {
  const { finance, network } = useCommerce();
  // O ajuste é do repasse inteiro, de várias unidades: só quem vê o financeiro da rede consulta, e a taxa de fato depende dele.
  const adjusted = network("finance.read");
  const state = useLoad(
    useCallback(() => finance.cardReceivables({ month, legalEntityId }), [finance, month, legalEntityId]),
  );
  const report = state.data;
  if (!report) return <LoadState state={state} />;
  if (!report.acquirers.length)
    return (
      <EmptyState
        title="Nenhum cartão neste mês"
        description="Não há parcela vencendo nem repasse recebido. As parcelas nascem das vendas no cartão."
      />
    );
  const rows = [
    ...report.acquirers.map((a) => ({ key: a.id, ...a })),
    ...(report.acquirers.length > 1 ? [{ key: "total", id: "", name: "Total", ...report.total }] : []),
  ];
  return (
    <>
      {positive(report.total.due.overdue) && (
        <p className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm text-warning">
          {formatMoney(report.total.due.overdue)} já venceram e ainda não entraram. Confira o repasse no banco ou cobre
          a adquirente.
        </p>
      )}
      <Section title="Vence no mês">
        <ResponsiveFinanceTable
          caption="Parcelas de cartão que vencem no mês"
          labels={["Adquirente", "Vendido", "Taxa", "A receber", "Recebido", "Atrasado", "A vencer"]}
        >
          {rows.map((a) => (
            <tr key={a.key} className={a.key === "total" ? "font-semibold" : undefined}>
              <td>
                {a.name}
                <span className="block text-xs font-normal text-muted-foreground">
                  {plural(a.due.titles, "parcela", "parcelas")}
                </span>
              </td>
              <td className="tabular-nums">{formatMoney(a.due.gross)}</td>
              <td className="tabular-nums">{formatMoney(a.due.fee)}</td>
              <td className="tabular-nums">{formatMoney(a.due.net)}</td>
              <td className="tabular-nums">
                {formatMoney(a.due.settled)}
                {positive(a.due.writtenOff) && (
                  <span className="block text-xs font-normal text-muted-foreground">
                    Perda: {formatMoney(a.due.writtenOff)}
                  </span>
                )}
              </td>
              <td className={positive(a.due.overdue) ? "text-warning tabular-nums" : "tabular-nums"}>
                {formatMoney(a.due.overdue)}
              </td>
              <td className="tabular-nums">{formatMoney(a.due.upcoming)}</td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      </Section>
      <Section title="Entrou no mês">
        <ResponsiveFinanceTable
          caption="Repasses de cartão recebidos no mês"
          labels={[
            "Adquirente",
            "Vendido",
            "Taxa",
            ...(adjusted ? ["Ajustes"] : []),
            "Cancelamentos",
            "Entrou",
            ...(adjusted ? ["Taxa de fato"] : []),
          ]}
        >
          {rows.map((a) => (
            <tr key={a.key} className={a.key === "total" ? "font-semibold" : undefined}>
              <td>{a.name}</td>
              <td className="tabular-nums">{formatMoney(a.received.gross)}</td>
              <td className="tabular-nums">
                {formatMoney(a.received.fee)}
                {a.received.contractedPercent !== null && (
                  <span className="block text-xs font-normal text-muted-foreground">
                    {percent(a.received.contractedPercent)}
                  </span>
                )}
              </td>
              {adjusted && <td className="tabular-nums">{signed(a.received.adjustments)}</td>}
              <td className="tabular-nums">{formatMoney(a.received.debits)}</td>
              <td className="tabular-nums">{signed(a.received.amount)}</td>
              {adjusted && <td className="tabular-nums">{percent(a.received.effectivePercent)}</td>}
            </tr>
          ))}
        </ResponsiveFinanceTable>
        <p className="text-sm text-muted-foreground">
          A taxa é a do cadastro da adquirente.{" "}
          {adjusted
            ? "A taxa de fato soma os ajustes do repasse: se for maior, a adquirente cobrou acima do combinado."
            : "Os ajustes do repasse não aparecem aqui: só quem vê o financeiro da rede consulta."}
        </p>
      </Section>
      {!!report.days.length && (
        <Section title="Dia a dia">
          <ResponsiveFinanceTable
            caption="Vencimentos de cartão do mês"
            labels={["Vencimento", "Adquirente", "A receber", "Recebido", "Falta", "Situação"]}
          >
            {report.days.map((d) => (
              <tr key={`${d.dueOn}:${d.acquirer.id}`}>
                <td>{formatDate(d.dueOn)}</td>
                <td>
                  {d.acquirer.name}
                  <span className="block text-xs text-muted-foreground">{plural(d.titles, "parcela", "parcelas")}</span>
                </td>
                <td className="tabular-nums">{formatMoney(d.net)}</td>
                <td className="tabular-nums">{formatMoney(d.settled)}</td>
                <td className="tabular-nums">{formatMoney(d.open)}</td>
                <td>
                  <SupplyBadge warning={DAY_WARNING.has(d.status)}>{C.CARD_DAY_STATUS_LABELS[d.status]}</SupplyBadge>
                </td>
              </tr>
            ))}
          </ResponsiveFinanceTable>
        </Section>
      )}
    </>
  );
}

/** Despesas do mês sem documento fiscal: a mesma lista que o fechamento do mês cobra (ADR-0056). */
export function MissingDocuments() {
  const { timezone } = useCommerce();
  const [month, setMonth] = useState(() => unitToday(timezone).slice(0, 7));
  return (
    <>
      <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Filter label="Mês de competência" type="month" value={month} onChange={setMonth} error={monthError(month)} />
      </div>
      {validMonth(month) && <DocumentMonth key={month} month={month} />}
    </>
  );
}
function DocumentMonth({ month }: { month: string }) {
  const { finance, can } = useCommerce();
  const [summary, setSummary] = useState<Pick<C.MissingDocumentPage, "count" | "total">>();
  const list = useCursor(
    useCallback(
      async (cursor?: string) => {
        const { count, total, ...page } = await finance.missingDocuments({ month, cursor, limit: 50 });
        setSummary({ count, total });
        return { ...page, items: page.items.map((d) => ({ ...d, id: d.titleId })) };
      },
      [finance, month],
    ),
  );
  return (
    <Section title="Despesas sem documento">
      <p className="text-sm text-muted-foreground">
        {summary?.count ? `${plural(summary.count, "despesa", "despesas")}, ${formatMoney(summary.total)}. ` : ""}
        Abra a conta e informe o número da nota ou do recibo. O mês só fecha depois disso
        {can("accounting.read") ? (
          <>
            , ou com a dispensa no{" "}
            <Link className={linkClass} href="/contabil/fechamento">
              fechamento do mês
            </Link>
          </>
        ) : null}
        .
      </p>
      {!!list.items.length && (
        <ResponsiveFinanceTable
          caption="Despesas sem documento fiscal"
          labels={["Despesa", "Fornecedor", "Unidade", "Data", "Valor", "Situação"]}
        >
          {list.items.map((d) => (
            <tr key={d.id}>
              <td>
                <Link className={linkClass} href={`/financeiro/titulos/${d.titleId}`}>
                  {d.description}
                </Link>
                {d.category && <span className="block text-xs text-muted-foreground">{d.category}</span>}
              </td>
              <td>{d.counterparty}</td>
              <td>{d.unitName}</td>
              <td>{formatDate(d.on)}</td>
              <td className="tabular-nums">{formatMoney(d.amount)}</td>
              <td>{d.paid ? "Paga" : "Em aberto"}</td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      )}
      <ListState
        list={list}
        empty={{ title: "Nenhum documento pendente", description: "Todas as despesas do mês têm documento informado." }}
      />
    </Section>
  );
}
