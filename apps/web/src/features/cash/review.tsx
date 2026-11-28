"use client";
import { ResponsiveFinanceTable as Table } from "@/features/finance/shared";
import { CashReversals, ReversalSummary } from "./reversals";
import { PENDING_REVERSAL_NOTICE } from "./movements";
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
  allPages,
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
    [result, setResult] = useState(""),
    [refuseSupply, setRefuseSupply] = useState(false);
  return (
    <>
      <Result focusKey={result}>{result}</Result>
      {can("sales.approve") && (
        <CashReversals
          onChange={() => {
            sessions.reload();
            transfers.reload();
          }}
        />
      )}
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
      <Section title="Sangrias a receber e suprimentos a entregar">
        {transfers.items.map((t) => (
          <article key={t.id} className="space-y-3 rounded-lg border p-4">
            <p>
              {C.CASH_TRANSFER_KIND_LABELS[t.kind]} · {formatMoney(t.amount)} · <Stamp value={t.created} />
            </p>
            <p>{t.note}</p>
            {t.created.userId !== session.user.id ? (
              t.kind === "cash_supply" ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() => {
                      setRefuseSupply(false);
                      setTransfer(t);
                    }}
                  >
                    Entregar
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setRefuseSupply(true);
                      setTransfer(t);
                    }}
                  >
                    Recusar
                  </Button>
                </div>
              ) : (
                <Button onClick={() => setTransfer(t)}>Confirmar recebimento no cofre</Button>
              )
            ) : (
              <Notice>
                {t.kind === "cash_supply"
                  ? "Quem pediu não confirma o próprio suprimento."
                  : "Quem operou não confirma a própria sangria."}
              </Notice>
            )}
          </article>
        ))}
        <ListState list={transfers} />
      </Section>
      {selected && (
        <Modal title="Conferência da sessão" onClose={() => setSelected(null)}>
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
        <Modal
          title={
            transfer.kind === "cash_supply"
              ? refuseSupply
                ? "Recusar suprimento"
                : "Entregar suprimento"
              : "Receber sangria no cofre"
          }
          onClose={() => setTransfer(null)}
        >
          {transfer.kind === "cash_supply" ? (
            <CommerceForm
              schema={z
                .object({
                  note: refuseSupply
                    ? z.string().trim().min(3, "Explique por que o suprimento foi recusado")
                    : z.string(),
                })
                .transform((v) => ({ receivedAmount: refuseSupply ? "0.00" : transfer.amount, note: v.note || null }))
                .transform(contractInput(C.CashTransferReceiveRequestSchema))}
              defaults={{ note: "" }}
              label={refuseSupply ? "Confirmar recusa" : "Confirmar entrega"}
              onSave={async (v) => {
                await cash.receiveTransfer(transfer.id, v);
                setTransfer(null);
                transfers.reload();
                sessions.reload();
                setResult(
                  refuseSupply
                    ? "Suprimento recusado. A justificativa está disponível para o operador."
                    : "Suprimento entregue e saldo do caixa atualizado.",
                );
              }}
            >
              <p>
                Pedido: {formatMoney(transfer.amount)} · <Stamp value={transfer.created} />
              </p>
              <p>{transfer.note}</p>
              <Field name="note" label={refuseSupply ? "Motivo da recusa" : "Nota da entrega"} type="textarea" />
            </CommerceForm>
          ) : (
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
          )}
        </Modal>
      )}
    </>
  );
}
function SessionReport({ id, onDone }: { id: string; onDone: (message: string) => void }) {
  const { cash, session, can } = useCommerce();
  const state = useLoad(
    useCallback(async () => {
      const current = await cash.session(id);
      if (["open", "recount"].includes(current.status)) {
        const pending = can("sales.approve")
          ? await allPages((cursor) => cash.reversals({ unitId: current.unitId, status: "pending", cursor }))
          : [];
        return { session: current, report: null, pending: pending.some((q) => q.sessionId === id) };
      }
      const report = await cash.report(id);
      return { session: report.session, report, pending: false };
    }, [cash, id, can]),
  );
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
          {state.data.report ? (
            <>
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
                {state.data.report.byMethod.map((m) => (
                  <tr key={m.method}>
                    <td>{C.PAYMENT_METHOD_LABELS[m.method]}</td>
                    <td>{m.count}</td>
                    <td>{formatMoney(m.total)}</td>
                  </tr>
                ))}
              </Table>
              <p>
                Devoluções em dinheiro: {formatMoney(state.data.report.refundsCash)} · Correções:{" "}
                {state.data.report.corrections}
              </p>
              <h3 className="font-medium">Sangrias e suprimentos</h3>
              {[...state.data.report.withdrawals, ...state.data.report.supplies].map((t) => (
                <p key={t.id}>
                  {C.CASH_TRANSFER_KIND_LABELS[t.kind]} · {formatMoney(t.amount)} ·{" "}
                  {t.status === "cancelled"
                    ? "Cancelada"
                    : t.kind === "cash_supply"
                      ? t.status === "pending_receipt"
                        ? "Aguardando entrega"
                        : t.receivedAmount === "0.00"
                          ? "Recusado"
                          : "Entregue"
                      : t.status === "done"
                        ? "Recebida"
                        : "A receber"}{" "}
                  · {t.note} · <Stamp value={t.created} />
                </p>
              ))}
              <h3 className="font-medium">Receitas extras</h3>
              {state.data.report.incomes.map((e) => (
                <div key={e.id} className="space-y-2 rounded-lg border p-3">
                  <p>
                    {e.categoryName} · {e.description} · comprovante {e.documentNumber} · {formatMoney(e.amount)} ·{" "}
                    <Stamp value={e.created} />
                  </p>
                  {e.reversed && <strong>Estornado</strong>}
                  {e.duplicateDocument && <Notice>Outro lançamento usa este comprovante</Notice>}
                </div>
              ))}
              {!state.data.report.incomes.length && <p>Nenhuma receita extra.</p>}
              <h3 className="font-medium">Pedidos de estorno</h3>
              {state.data.report.reversalRequests.map((q) => (
                <ReversalSummary key={q.id} request={q} />
              ))}
              <h3 className="font-medium">Despesas</h3>
              {state.data.report.expenses.length ? (
                state.data.report.expenses.map((e) => (
                  <p key={e.id}>
                    {e.categoryName} · {e.description} · comprovante {e.documentNumber} · {formatMoney(e.amount)} ·{" "}
                    <Stamp value={e.created} />
                    {e.reversed && <strong className="block">Estornado</strong>}
                    {e.duplicateDocument && <strong className="block">Comprovante repetido na unidade</strong>}
                  </p>
                ))
              ) : (
                <p>Nenhuma despesa.</p>
              )}
            </>
          ) : (
            <Notice>
              Contagem cega: o esperado, a diferença e o relatório ficam em sigilo enquanto a sessão está em uso. O
              fechamento forçado exige sessão de outro dia ou sem movimento há 2 horas, com verificação ao confirmar.
            </Notice>
          )}
          {state.data.pending && <Notice>{PENDING_REVERSAL_NOTICE}</Notice>}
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
                        <Button variant="outline" disabled={state.data.pending} onClick={() => setAction("forceClose")}>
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
                      else if (action === "forceClose") {
                        const closed = await cash.forceClose(id, C.CashSessionForceCloseRequestSchema.parse(v));
                        onDone(
                          `Caixa fechado à força. Esperado: ${formatMoney(closed.closingExpected!)} · Contado: ${formatMoney(closed.closingCounted!)} · Diferença: ${formatMoney(closed.difference!)}.`,
                        );
                        return;
                      } else await cash[action](id, C.CashSessionDecisionRequestSchema.parse(v));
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
                  {action === "forceClose" && (
                    <Notice>
                      O fechamento forçado também é recusado se houver pedido de estorno aguardando decisão.
                    </Notice>
                  )}
                  {counts && <Field name="countedAmount" label="Dinheiro recontado" type="money" />}
                  <Field name="note" label="Justificativa da conferência" type="textarea" />
                  <Notice>
                    {action === "recount"
                      ? "O caixa volta para o operador somente para contar novamente."
                      : action === "forceClose"
                        ? "Informe o dinheiro contado e justifique o fechamento. Os valores serão revelados depois de fechar."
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
