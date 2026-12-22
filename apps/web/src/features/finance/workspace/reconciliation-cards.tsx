"use client";
import Link from "next/link";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import { useCommerce, useLoad } from "@/features/sales/shared";
import { unitToday } from "../shared";
import { addDays } from "./dates";
import {
  Cell,
  Chip,
  Choice,
  DataTable,
  Details,
  Loading,
  Metrics,
  Money,
  MonthBox,
  Panel,
  plural,
  Problem,
  Row,
  shortDate,
  Toolbar,
  type Tone,
} from "./ui";
import { oneOf, useFinanceUrl, validId } from "./url";

const STATUS: Record<C.CardDayStatus, { param: string; tone: Tone }> = {
  overdue: { param: "atrasados", tone: "danger" },
  partial: { param: "em-parte", tone: "warning" },
  upcoming: { param: "a-vencer", tone: "info" },
  received: { param: "recebidos", tone: "success" },
};
const PARAMS = ["atrasados", "a-vencer", "recebidos"] as const;
type CardDay = C.CardReceivablesReport["days"][number];
/** O que falta de um dia recebido em parte é atraso ou vem a vencer pela data, como na soma dos indicadores. */
export const isLate = (day: Pick<CardDay, "dueOn" | "open">, today: string) => !zero(day.open) && day.dueOn < today;
export function cardDayIn(
  view: (typeof PARAMS)[number],
  day: Pick<CardDay, "dueOn" | "open" | "settled">,
  today: string,
) {
  if (view === "recebidos") return !zero(day.settled);
  return view === "atrasados" ? isLate(day, today) : !zero(day.open) && !isLate(day, today);
}
const ORDER: readonly C.CardDayStatus[] = ["overdue", "partial", "upcoming", "received"];
const zero = (value: string) => C.moneyToCents(value) === 0n;
const percent = (value: string | null) => (value === null ? "—" : `${value.replace("-", "−").replace(".", ",")}%`);

/** O mês das maquininhas: primeiro o que já devia ter entrado, depois a taxa de cada uma. */
export function CardPayouts() {
  const { finance, network, session, timezone } = useCommerce();
  const { params, update } = useFinanceUrl();
  const current = unitToday(timezone).slice(0, 7);
  const asked = params.get("mes");
  const month = C.CompetenceMonthSchema.safeParse(asked).success ? asked! : current;
  const entities = Object.fromEntries(session.units.map((u) => [u.legalEntityId, u.legalEntityName]));
  const wanted = validId(params.get("cnpj"));
  const entity = wanted && wanted in entities ? wanted : undefined;
  const view = oneOf(PARAMS, params.get("situacao"));
  const state = useLoad(
    useCallback(() => finance.cardReceivables({ month, legalEntityId: entity }), [finance, month, entity]),
  );
  // O ajuste é do repasse inteiro, de várias unidades: só quem vê o financeiro da rede consulta.
  const adjusted = network("finance.read");
  const report = state.data;
  const today = unitToday(timezone);
  const pick = (value: (typeof PARAMS)[number]) => ({
    active: view === value,
    onSelect: () => update({ situacao: view === value ? null : value }),
  });
  const days = (report?.days ?? [])
    .filter((d) => !view || cardDayIn(view, d, today))
    .toSorted(
      (a, b) =>
        Number(isLate(b, today)) - Number(isLate(a, today)) ||
        ORDER.indexOf(a.status) - ORDER.indexOf(b.status) ||
        a.dueOn.localeCompare(b.dueOn),
    );
  return (
    <>
      <Toolbar>
        <MonthBox label="Mês" value={month} onChange={(v) => update({ mes: v === current ? null : v })} />
        {Object.keys(entities).length > 1 && (
          <Choice
            label="CNPJ"
            value={entity ?? ""}
            options={[["", "Todos"], ...Object.entries(entities).map(([id, name]) => [id, name] as const)]}
            onChange={(v) => update({ cnpj: v })}
          />
        )}
      </Toolbar>
      <Problem state={state} />
      {!report && !state.error && <Loading />}
      {report &&
        (!report.acquirers.length ? (
          <Panel>
            <div className="p-4 sm:p-6">
              <EmptyState
                title="Nenhum cartão neste mês"
                description="Não há parcela vencendo nem repasse recebido. As parcelas nascem das vendas no cartão."
              />
            </div>
          </Panel>
        ) : (
          <>
            <Metrics
              label="Cartões do mês"
              items={[
                {
                  key: "atrasado",
                  label: "Já devia ter entrado",
                  value: <Money value={report.total.due.overdue} />,
                  hint: zero(report.total.due.overdue) ? "nada atrasado" : "confira no banco ou cobre a maquininha",
                  tone: zero(report.total.due.overdue) ? "success" : "danger",
                  ...pick("atrasados"),
                },
                {
                  key: "vencer",
                  label: "Ainda vai entrar",
                  value: <Money value={report.total.due.upcoming} />,
                  hint: "já sem a taxa",
                  ...pick("a-vencer"),
                },
                {
                  key: "recebido",
                  label: "Já entrou",
                  value: <Money value={report.total.due.settled} />,
                  hint: "do que vence no mês",
                  ...pick("recebidos"),
                },
              ]}
            />
            <Panel title="Repasses do mês">
              {days.length > 0 ? (
                <DataTable
                  caption="Repasses de cartão por vencimento"
                  columns={[
                    { label: "Vencimento", kind: "date" },
                    { label: "Maquininha", kind: "main" },
                    { label: "Líquido", kind: "money" },
                    { label: "Falta entrar", kind: "money" },
                    { label: "Situação", kind: "aux" },
                    { label: "Ação", kind: "action" },
                  ]}
                >
                  {days.map((d) => (
                    <Row key={`${d.dueOn}:${d.acquirer.id}`}>
                      <Cell kind="date">{shortDate(d.dueOn)}</Cell>
                      <Cell kind="main">
                        <span className="font-semibold break-words">{d.acquirer.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {plural(d.titles, "parcela", "parcelas")}
                        </span>
                      </Cell>
                      <Cell kind="money" label="Líquido">
                        <Money value={d.net} />
                      </Cell>
                      <Cell kind="money" lead className="font-semibold">
                        <Money value={d.open} />
                      </Cell>
                      <Cell kind="aux">
                        <Chip tone={STATUS[d.status].tone}>{C.CARD_DAY_STATUS_LABELS[d.status]}</Chip>
                      </Cell>
                      <Cell kind="action">
                        {isLate(d, today) && (
                          <Button asChild size="sm" variant="outline" className="h-9 px-3">
                            <Link
                              href={`/financeiro/conciliacao?de=${d.dueOn}&ate=${addDays(d.dueOn, C.BANK_MATCH_WINDOWS.card.to)}`}
                              aria-label={`Procurar no banco o repasse ${d.acquirer.name} de ${shortDate(d.dueOn)}`}
                              onClick={(event) => {
                                event.preventDefault();
                                update({
                                  aba: null,
                                  situacao: null,
                                  mes: null,
                                  cnpj: null,
                                  de: d.dueOn,
                                  ate: addDays(d.dueOn, C.BANK_MATCH_WINDOWS.card.to),
                                });
                              }}
                            >
                              Procurar no banco
                            </Link>
                          </Button>
                        )}
                      </Cell>
                    </Row>
                  ))}
                </DataTable>
              ) : (
                <div className="p-4 sm:p-6">
                  <EmptyState
                    title="Nenhum repasse nesta situação"
                    description="Escolha outro indicador ou veja o mês inteiro."
                    action={
                      view && (
                        <Button variant="outline" onClick={() => update({ situacao: null })}>
                          Ver o mês inteiro
                        </Button>
                      )
                    }
                  />
                </div>
              )}
            </Panel>
            <Details title="Taxa de cada maquininha">
              <DataTable
                caption="Taxa cobrada por maquininha"
                columns={[
                  { label: "Maquininha", kind: "main" },
                  { label: "Vendido", kind: "money" },
                  { label: "Taxa", kind: "money" },
                  { label: "Cancelado", kind: "money" },
                  ...(adjusted ? [{ label: "Ajuste", kind: "money" } as const] : []),
                  { label: "Entrou", kind: "money" },
                ]}
              >
                {report.acquirers.map((a) => (
                  <Row key={a.id}>
                    <Cell kind="main">
                      <span className="font-semibold">{a.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        Taxa do cadastro {percent(a.received.contractedPercent)}
                        {adjusted && ` · cobrada de fato ${percent(a.received.effectivePercent)}`}
                      </span>
                    </Cell>
                    <Cell kind="money" label="Vendido">
                      <Money value={a.received.gross} />
                    </Cell>
                    <Cell kind="money" label="Taxa">
                      <Money value={a.received.fee} />
                    </Cell>
                    <Cell kind="money" label="Cancelado">
                      <Money value={a.received.debits} />
                    </Cell>
                    {adjusted && (
                      <Cell kind="money" label="Ajuste">
                        <Money value={a.received.adjustments} signed />
                      </Cell>
                    )}
                    <Cell kind="money" lead className="font-semibold">
                      <Money value={a.received.amount} />
                    </Cell>
                  </Row>
                ))}
              </DataTable>
              <p className="pt-3 text-sm text-muted-foreground">
                Só os repasses que entraram neste mês.{" "}
                {adjusted
                  ? "A taxa de fato soma os ajustes do repasse: se for maior, a maquininha cobrou acima do combinado. "
                  : ""}
                <Link className="text-link underline" href="/financeiro/adquirentes">
                  Conferir a taxa do cadastro
                </Link>
              </p>
            </Details>
          </>
        ))}
    </>
  );
}
