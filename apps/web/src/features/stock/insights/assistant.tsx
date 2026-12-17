"use client";
import Link from "next/link";
import { ArrowUpRight, ChartNoAxesCombined, ChevronRight, ShieldCheck } from "lucide-react";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { StockPage, Section, Table, SupplyBadge, useLoad, dateTime } from "../shared";
import { DataState, Notes, SelectFilter, cell, fieldErrors, focus, useInsightScope } from "./common";

export const DECISION_NOTICE =
  "Consultas calculadas pelo sistema, sem IA externa ou texto livre. O assistente apenas consulta dados.";
export function answerDestination(question: C.StockAssistantQuestion, unitId?: string) {
  const { href } = C.STOCK_ASSISTANT_CATALOG[question];
  const unit = unitId ?? "0";
  const scoped = new URLSearchParams({ unidade: unit });
  switch (question) {
    case "near_expiry":
    case "expiry_loss_30d":
      scoped.set("faixa", "d0_7,d8_15,d16_30");
      if (question === "expiry_loss_30d") scoped.set("risco", "1");
      break;
    case "rupture_7d":
      scoped.set("ordenar", "ruptura");
      break;
    case "excess_stock":
      scoped.set("situacao", "excess");
      break;
    case "no_movement":
      scoped.set("situacao", "no_movement");
      break;
    case "idle_over_60d":
      scoped.set("situacao", "no_movement");
      scoped.set("periodo", "30");
      break;
    case "stock_investment":
    case "best_turnover_unit":
      scoped.set("painel", "indicadores");
      break;
    case "top_margin":
    case "price_review":
      return `${href}?unitId=${unit}&periodDays=90`;
    case "buy_this_week":
      return unitId ? `${href}?unitId=${unitId}` : href;
    case "cheapest_supplier":
    case "transfer_options":
      return href;
    case "cost_increase":
      return `${href}?unitId=${unit}`;
  }
  return `${href}?${scoped.toString()}`;
}
export function StockAssistantPage() {
  return (
    <StockPage title="Assistente do estoque">
      <Assistant />
    </StockPage>
  );
}
function Assistant() {
  const { stock, unit, unitId, units, costs, url, timezone } = useInsightScope();
  const question = String(url.params.get("pergunta") ?? "");
  const parsed = C.StockAssistantQuestionSchema.safeParse(question);
  const query = C.StockAssistantQuerySchema.safeParse({ unitId });
  const valid = Boolean(parsed.success && query.success);
  const state = useLoad(
    useCallback(
      () => (valid ? stock.assistantAnswer(question as C.StockAssistantQuestion, { unitId }) : Promise.resolve(null)),
      [stock, valid, question, unitId],
    ),
  );
  const update = (values: Record<string, string | undefined>) =>
    url.update({
      ...Object.fromEntries([...url.params.keys()].map((key) => [key, undefined])),
      unidade: unit,
      pergunta: question ?? undefined,
      ...values,
    });
  const data = !state.loading && !state.error && valid ? state.data : undefined;
  // Também protege contra dados antigos caso a sessão ou a unidade mude durante uma consulta.
  const forbidden = parsed.success && C.STOCK_ASSISTANT_CATALOG[parsed.data].costs && !costs;
  return (
    <>
      <section
        className="surface grid min-w-0 items-center gap-4 p-4 sm:p-5 lg:grid-cols-[1fr_minmax(14rem,0.4fr)]"
        aria-label="Unidade da consulta"
      >
        <div className="flex min-w-0 items-start gap-3">
          <span className="rounded-xl bg-secondary p-2.5 text-secondary-foreground">
            <ShieldCheck className="size-5" aria-hidden="true" />
          </span>
          <div className="space-y-1">
            <h2 className="font-semibold">Consulta de estoque</h2>
            <p className="text-sm text-muted-foreground">{DECISION_NOTICE}</p>
          </div>
        </div>
        <SelectFilter
          label="Unidade"
          value={unit}
          onChange={(unidade) => update({ unidade })}
          options={{ "0": "Todas as unidades", ...Object.fromEntries(units.map((u) => [u.id, u.name])) }}
          errors={fieldErrors(state.error, "unitId", query.success ? [] : query.error.issues)}
        />
      </section>
      <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(18rem,1fr)_minmax(0,2fr)]">
        <Section title="Perguntas disponíveis">
          {!costs && (
            <p className="text-sm text-muted-foreground">
              As perguntas sobre custo aparecem só para quem vê os custos.
            </p>
          )}
          <div
            className="grid max-h-64 min-w-0 gap-2 overflow-y-auto p-1 sm:grid-cols-2 xl:max-h-[62vh] xl:grid-cols-1"
            role="group"
            aria-label="Perguntas do estoque"
          >
            {C.STOCK_ASSISTANT_QUESTIONS.filter((q) => !C.STOCK_ASSISTANT_CATALOG[q].costs || costs).map((q) => (
              <Button
                key={q}
                variant={question === q ? "secondary" : "outline"}
                aria-pressed={question === q}
                onClick={() => update({ pergunta: q })}
                className="h-auto min-h-11 w-full justify-between whitespace-normal rounded-lg border-border px-3 py-3 text-left aria-pressed:border-primary"
              >
                {C.STOCK_ASSISTANT_CATALOG[q].label}
                <ChevronRight className="size-4" aria-hidden="true" />
              </Button>
            ))}
          </div>
          {question && !parsed.success && (
            <p role="alert" className="text-sm text-danger">
              Escolha uma pergunta da lista.
            </p>
          )}
          {fieldErrors(state.error, "question").map((message) => (
            <p key={message} role="alert">
              {message}
            </p>
          ))}
        </Section>
        <div className="min-w-0 space-y-4" aria-live="polite">
          {!question && (
            <Section title="Resposta">
              <div className="flex flex-col items-center gap-3 rounded-xl bg-muted/50 px-4 py-10 text-center">
                <ChartNoAxesCombined aria-hidden="true" className="size-8 text-link" />
                <p className="font-medium">Escolha uma pergunta para consultar a resposta e sua fonte.</p>
                <p className="text-sm text-muted-foreground">
                  Confira o período, as unidades e o cálculo em cada resposta.
                </p>
              </div>
            </Section>
          )}
          {forbidden ? (
            <p role="alert" className="surface p-6">
              Você não tem permissão para consultar os custos nesta seleção.
            </p>
          ) : (
            valid && <DataState state={state} />
          )}
          {data && !forbidden && (
            <Section title={data.label}>
              {data.method.startsWith("Estimativa") && <SupplyBadge>Estimativa</SupplyBadge>}
              <p className="rounded-xl bg-secondary p-4 text-lg font-semibold leading-relaxed text-secondary-foreground">
                {data.answer}
              </p>
              {data.question === "transfer_options" && unitId && units.length > 1 && (
                <Link
                  className="inline-flex items-center gap-1 text-sm font-medium text-link hover:underline"
                  href="/estoque/assistente?unidade=0&pergunta=transfer_options"
                >
                  Comparar todas as unidades
                  <ArrowUpRight aria-hidden="true" />
                </Link>
              )}
              <dl className="space-y-2 text-sm">
                <div>
                  <dt className="inline font-medium">Fonte: </dt>
                  <dd className="inline">{data.source}</dd>
                </div>
                <div>
                  <dt className="inline font-medium">Período: </dt>
                  <dd className="inline">{data.period.label}</dd>
                </div>
                <div>
                  <dt className="inline font-medium">Unidades: </dt>
                  <dd className="inline">
                    {data.units.map((u) => u.name).join(", ") || "Nenhuma unidade nesta seleção"}
                  </dd>
                </div>
                <div>
                  <dt className="inline font-medium">Como foi calculado: </dt>
                  <dd className="inline">{data.method}</dd>
                </div>
                <div>
                  <dt className="inline font-medium">Gerado em: </dt>
                  <dd className="inline">{dateTime(data.generatedAt, timezone)}</dd>
                </div>
              </dl>
              {data.rows.length ? (
                <Table
                  caption={`Dados da resposta: ${data.label}`}
                  labels={data.columns.filter((c) => !c.cost || costs).map((c) => c.label)}
                >
                  {data.rows.map((row, i) => (
                    <tr key={i}>
                      {data.columns
                        .filter((c) => !c.cost || costs)
                        .map((col) => (
                          <td key={col.key} className="tabular-nums">
                            {cell(row[col.key], col.type)}
                          </td>
                        ))}
                    </tr>
                  ))}
                </Table>
              ) : (
                <p className="text-sm text-muted-foreground">Nenhum registro nesta seleção.</p>
              )}
              {data.truncated && (
                <p className="text-sm">
                  Mostrando as {C.STOCK_ASSISTANT_MAX_ROWS} primeiras. Veja tudo na tela de origem.
                </p>
              )}
              <Notes notes={data.notes} />
              <Link
                href={answerDestination(data.question, unitId)}
                className={`inline-block rounded py-3 font-medium underline underline-offset-4 ${focus}`}
              >
                Abrir {C.STOCK_ASSISTANT_CATALOG[data.question].source.split(" (")[0]}
              </Link>
            </Section>
          )}
        </div>
      </div>
    </>
  );
}
