"use client";
import Link from "next/link";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { StockPage, Section, Table, SupplyBadge, useLoad, dateTime } from "../shared";
import { DataState, Notes, SelectFilter, cell, fieldErrors, focus, useInsightScope } from "./common";

export const DECISION_NOTICE =
  "A pergunta livre, com inteligência artificial, depende de uma decisão do proprietário (decisão 4). Por enquanto, as respostas saem só desta lista.";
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
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Respostas calculadas com os dados do sistema. Escolha uma pergunta da lista.
        </p>
        <p className="rounded-xl border bg-muted/40 p-4 text-sm">{DECISION_NOTICE}</p>
        <p className="text-xs text-muted-foreground">
          As respostas são calculadas no servidor do sistema. Nenhuma informação é enviada a um provedor de inteligência
          artificial.
        </p>
      </div>
      <Section title="Unidade da consulta">
        <SelectFilter
          label="Unidade"
          value={unit}
          onChange={(unidade) => update({ unidade })}
          options={{ "0": "Todas as unidades", ...Object.fromEntries(units.map((u) => [u.id, u.name])) }}
          errors={fieldErrors(state.error, "unitId", query.success ? [] : query.error.issues)}
        />
      </Section>
      <div className="grid min-w-0 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Section title="Perguntas disponíveis">
          {!costs && (
            <p className="text-sm text-muted-foreground">
              As perguntas sobre custo aparecem só para quem vê os custos.
            </p>
          )}
          <div className="grid min-w-0 gap-2" role="group" aria-label="Perguntas do estoque">
            {C.STOCK_ASSISTANT_QUESTIONS.filter((q) => !C.STOCK_ASSISTANT_CATALOG[q].costs || costs).map((q) => (
              <Button
                key={q}
                variant={question === q ? "secondary" : "outline"}
                aria-pressed={question === q}
                onClick={() => update({ pergunta: q })}
                className="h-auto min-h-11 w-full justify-start whitespace-normal px-3 py-3 text-left"
              >
                {C.STOCK_ASSISTANT_CATALOG[q].label}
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
              <p className="text-sm text-muted-foreground">
                Escolha uma pergunta para consultar a resposta e sua fonte.
              </p>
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
              <p className="text-xl font-semibold leading-relaxed">{data.answer}</p>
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
                href={data.href}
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
