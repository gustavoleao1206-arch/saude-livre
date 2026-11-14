"use client";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { useCallback, useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { ProblemError } from "@/lib/api/problem";
import { Button } from "@/components/ui/button";
import {
  useCommerce,
  useCursor,
  ListState,
  Section,
  Table,
  Modal,
  Field,
  useLoad,
  LoadState,
  Result,
  Notice,
  formatMoney,
  dateLabel,
  Stamp,
  brazilianMoneySchema,
} from "@/features/sales/shared";
export function CashReview() {
  const { cash, unitId, session, can } = useCommerce();
  const sessions = useCursor(useCallback((cursor?: string) => cash.sessions({ unitId, cursor }), [cash, unitId]));
  const transfers = useCursor(
    useCallback(
      (cursor?: string) =>
        can("sales.approve") || can("finance.write")
          ? cash.transfers({ unitId, status: "pending_receipt", cursor })
          : Promise.resolve({ items: [], nextCursor: null }),
      [cash, unitId, can],
    ),
  );
  const [selected, setSelected] = useState<string | null>(null),
    [transfer, setTransfer] = useState<C.CashTransfer | null>(null),
    [result, setResult] = useState("");
  return (
    <>
      <Result focusKey={result}>{result}</Result>
      <Section title="Caixas da unidade">
        <Table caption="Sessões para conferência" labels={["Caixa", "Operador", "Dia", "Situação", "Relatório"]}>
          {sessions.items.map((r) => (
            <tr key={r.id}>
              <td>{r.register.name}</td>
              <td>{r.operator.name}</td>
              <td>{dateLabel(r.businessDate)}</td>
              <td>{C.CASH_SESSION_STATUS_LABELS[r.status]}</td>
              <td>
                {r.operator.userId !== session.user.id ? (
                  <Button variant="outline" onClick={() => setSelected(r.id)}>
                    Conferir sessão de {r.operator.name} em {dateLabel(r.businessDate)}
                  </Button>
                ) : (
                  "Outra pessoa deve conferir"
                )}
              </td>
            </tr>
          ))}
        </Table>
        <ListState list={sessions} />
      </Section>
      <Section title="Sangrias a receber no cofre">
        {transfers.items.map((t) => (
          <article key={t.id} className="space-y-3 rounded-lg border p-4">
            <p>
              {formatMoney(t.amount)} · <Stamp value={t.created} />
            </p>
            <p>{t.note}</p>
            {t.created.userId !== session.user.id ? (
              <Button onClick={() => setTransfer(t)}>Confirmar recebimento no cofre</Button>
            ) : (
              <Notice>Quem operou não confirma a própria sangria.</Notice>
            )}
          </article>
        ))}
        <ListState list={transfers} />
      </Section>
      {selected && (
        <Modal title="Relatório da sessão" onClose={() => setSelected(null)}>
          <SessionReport
            key={selected}
            id={selected}
            onDone={(message) => {
              setSelected(null);
              sessions.reload();
              setResult(message);
            }}
          />
        </Modal>
      )}
      {transfer && (
        <Modal title="Receber sangria no cofre" onClose={() => setTransfer(null)}>
          <CommerceForm
            schema={z
              .object({ receivedAmount: brazilianMoneySchema(), note: z.string().transform((v) => v || null) })
              .transform(contractInput(C.CashTransferReceiveRequestSchema))
              .refine((v) => C.moneyToCents(v.receivedAmount) <= C.moneyToCents(transfer.amount), {
                path: ["receivedAmount"],
                message: "O valor recebido não pode ultrapassar o enviado.",
              })}
            defaults={{ receivedAmount: "", note: "" }}
            label="Confirmar valor recebido"
            onSave={async (v) => {
              await cash.receiveTransfer(transfer.id, v);
              setTransfer(null);
              transfers.reload();
              setResult("Sangria recebida e saldo do cofre atualizado.");
            }}
          >
            <p>
              Enviado: {formatMoney(transfer.amount)} · <Stamp value={transfer.created} />
            </p>
            <Field
              name="receivedAmount"
              label="Valor recebido no cofre"
              type="money"
              help={`Informe até ${formatMoney(transfer.amount)}, o valor enviado.`}
            />
            <Field
              name="note"
              label="Nota da conferência"
              help="Obrigatória quando o valor recebido for diferente do enviado."
              type="textarea"
            />
          </CommerceForm>
        </Modal>
      )}
    </>
  );
}
function SessionReport({ id, onDone }: { id: string; onDone: (message: string) => void }) {
  const { cash, session, can } = useCommerce();
  const state = useLoad(useCallback(() => cash.report(id), [cash, id]));
  const [action, setAction] = useState<"reviewOpening" | "confirm" | "recount" | "forceClose" | null>(null);
  const [recountBlocked, setRecountBlocked] = useState<string | null>(null);
  const r = state.data?.session;
  const counts = action === "reviewOpening" || action === "forceClose";
  const schema = counts
    ? z
        .object({ countedAmount: brazilianMoneySchema(), note: z.string().min(3, "Explique a conferência") })
        .transform((v) => ({ ...v, version: r!.version }))
    : z.object({ note: z.string().min(3, "Explique a conferência") }).transform((v) => ({ ...v, version: r!.version }));
  return (
    <>
      <LoadState state={state} />
      {state.data && r && (
        <>
          <p>
            {r.register.name} · {r.operator.name} · {dateLabel(r.businessDate)} ·{" "}
            {C.CASH_SESSION_STATUS_LABELS[r.status]}
          </p>
          <Table caption="Valores da conferência" labels={["Momento", "Esperado", "Contado", "Diferença"]}>
            <tr>
              <td>Abertura</td>
              <td>{formatMoney(r.openingExpected)}</td>
              <td>
                {r.openingReview ? (
                  <div className="space-y-2">
                    <p>Contagem do operador: {formatMoney(r.openingCounted)}</p>
                    <p>Recontagem: {formatMoney(r.openingReview.counted)}</p>
                    <p>
                      <Stamp value={r.openingReview.reviewed} />
                    </p>
                    {r.openingReview.note && <p>Observação: {r.openingReview.note}</p>}
                  </div>
                ) : (
                  formatMoney(r.openingCounted)
                )}
              </td>
              <td>{formatMoney(r.openingDifference)}</td>
            </tr>
            <tr>
              <td>Fechamento</td>
              <td>{r.closingExpected ? formatMoney(r.closingExpected) : "Em sigilo até a contagem"}</td>
              <td>{r.closingCounted ? formatMoney(r.closingCounted) : "—"}</td>
              <td>{r.difference ? formatMoney(r.difference) : "—"}</td>
            </tr>
          </Table>
          <Table caption="Recebimentos por forma" labels={["Forma", "Quantidade", "Total"]}>
            {state.data.byMethod.map((m) => (
              <tr key={m.method}>
                <td>{C.PAYMENT_METHOD_LABELS[m.method]}</td>
                <td>{m.count}</td>
                <td>{formatMoney(m.total)}</td>
              </tr>
            ))}
          </Table>
          <p>
            Devoluções em dinheiro: {formatMoney(state.data.refundsCash)} · Correções: {state.data.corrections}
          </p>
          <h3 className="font-medium">Sangrias e suprimentos</h3>
          {[...state.data.withdrawals, ...state.data.supplies].map((t) => (
            <p key={t.id}>
              {C.CASH_TRANSFER_KIND_LABELS[t.kind]} · {formatMoney(t.amount)} ·{" "}
              {t.status === "done" ? "Recebida" : "A receber"} · {t.note} · <Stamp value={t.created} />
            </p>
          ))}
          <h3 className="font-medium">Despesas</h3>
          {state.data.expenses.length ? (
            state.data.expenses.map((e) => (
              <p key={e.id}>
                {e.categoryName} · {e.description} · comprovante {e.documentNumber} · {formatMoney(e.amount)} ·{" "}
                <Stamp value={e.created} />
              </p>
            ))
          ) : (
            <p>Nenhuma despesa.</p>
          )}
          {recountBlocked && <Notice>{recountBlocked}</Notice>}
          {r.confirmationNote && <p>Justificativa: {r.confirmationNote}</p>}
          {can("sales.approve") && r.operator.userId !== session.user.id && r.status !== "closed" && (
            <>
              {!action ? (
                <div className="flex flex-wrap gap-2">
                  {r.status === "opening_review" ? (
                    <Button onClick={() => setAction("reviewOpening")}>Recontar abertura</Button>
                  ) : (
                    <>
                      {r.status === "submitted" && (
                        <>
                          <Button onClick={() => setAction("confirm")}>Conferir fechamento</Button>
                          {!recountBlocked && (
                            <Button variant="outline" onClick={() => setAction("recount")}>
                              Pedir recontagem
                            </Button>
                          )}
                        </>
                      )}
                      {(r.status === "open" || r.status === "recount") && (
                        <Button variant="outline" onClick={() => setAction("forceClose")}>
                          Fechar à força
                        </Button>
                      )}
                    </>
                  )}
                </div>
              ) : (
                <CommerceForm
                  schema={schema}
                  defaults={{ note: "", countedAmount: "" }}
                  label="Confirmar decisão do caixa"
                  onSave={async (v) => {
                    try {
                      if (action === "reviewOpening")
                        await cash.reviewOpening(id, C.CashOpeningReviewRequestSchema.parse(v));
                      else if (action === "forceClose")
                        await cash.forceClose(id, C.CashSessionForceCloseRequestSchema.parse(v));
                      else await cash[action](id, C.CashSessionDecisionRequestSchema.parse(v));
                      onDone("Decisão registrada e caixa atualizado.");
                    } catch (e) {
                      if (e instanceof ProblemError && e.code === "cash.session_already_open") {
                        setRecountBlocked(
                          e.problem.detail ?? "O operador já abriu outro caixa. Confira o fechamento desta sessão.",
                        );
                        setAction(null);
                      }
                      state.reload();
                      throw e;
                    }
                  }}
                >
                  {counts && <Field name="countedAmount" label="Dinheiro recontado" type="money" />}
                  <Field name="note" label="Justificativa da conferência" type="textarea" />
                  <Notice>
                    {action === "recount"
                      ? "O caixa volta para o operador somente para contar novamente."
                      : "Confirme os dados do relatório e o valor contado antes de concluir."}
                  </Notice>
                </CommerceForm>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
