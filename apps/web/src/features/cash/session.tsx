"use client";
import { SessionMovements, PENDING_REVERSAL_NOTICE } from "./movements";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { useCallback, useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  CommercePage,
  useCommerce,
  useLoad,
  LoadState,
  Section,
  Notice,
  Result,
  Modal,
  Field,
  SupplyBadge,
  brazilianMoneySchema,
  formatMoney,
  optionsFor,
  dateLabel,
} from "@/features/sales/shared";
export function CashPage() {
  return (
    <CommercePage title="Meu caixa" permission="sales.cash.operate">
      <MySession />
    </CommercePage>
  );
}
function MySession() {
  const { cash, unitId } = useCommerce();
  const state = useLoad(
    useCallback(
      async () => ({ current: await cash.current({ unitId }), options: await cash.options({ unitId }) }),
      [cash, unitId],
    ),
  );
  const [openingAnother, setOpeningAnother] = useState(false);
  const [returned, setReturned] = useState<C.CashSessionMine | null>(null),
    [action, setAction] = useState<"withdraw" | "supply" | "expense" | "income" | "submit" | null>(null),
    [result, setResult] = useState("");
  const r = openingAnother ? null : (returned ?? state.data?.current.session);
  const done = (r: C.CashSessionMine, message: string) => {
    setOpeningAnother(false);
    setReturned(r);
    setAction(null);
    setResult(message);
    state.reload();
  };
  return (
    <>
      <LoadState state={state} />
      <Result focusKey={result}>{result}</Result>
      {state.data &&
        (!r ? (
          <Section title="Abrir caixa">
            <Notice>
              Conte o dinheiro disponível. Se a abertura precisar de revisão, outra pessoa fará a recontagem.
            </Notice>
            <CommerceForm
              schema={z
                .object({ registerId: z.string(), countedAmount: brazilianMoneySchema() })
                .transform((v) => ({ ...v, unitId }))
                .transform(contractInput(C.CashSessionOpenRequestSchema))}
              defaults={{ registerId: "", countedAmount: "0,00" }}
              label="Confirmar abertura"
              onSave={async (v) => {
                const r = await cash.open(v);
                done(
                  r,
                  r.status === "opening_review"
                    ? "Abertura em revisão: aguarde a recontagem de outra pessoa."
                    : "Caixa aberto. Você já pode receber vendas.",
                );
              }}
            >
              <Field
                name="registerId"
                label="Caixa da unidade"
                options={optionsFor(state.data.options.registers.filter((r) => !r.busy))}
              />
              <Field name="countedAmount" label="Dinheiro contado na abertura" type="money" />
            </CommerceForm>
          </Section>
        ) : (
          <Section title={r.register.name}>
            <p>
              Dia da sessão: <strong>{dateLabel(r.businessDate)}</strong>
            </p>
            <SupplyBadge>{C.CASH_SESSION_STATUS_LABELS[r.status]}</SupplyBadge>
            {r.dayOver && r.status === "open" && (
              <Notice>Esta sessão é de outro dia. Só aceita sangria e fechamento.</Notice>
            )}
            {r.status === "opening_review" && (
              <Notice>Aguarde outra pessoa recontar a abertura na tela Aprovações.</Notice>
            )}
            {r.status === "submitted" && (
              <>
                <Notice>Contagem enviada. Aguarde a conferência de outra pessoa.</Notice>
                <Button onClick={() => setOpeningAnother(true)}>Abrir outro caixa</Button>
              </>
            )}
            {r.status === "recount" && (
              <Notice>Foi pedida uma recontagem. Conte novamente o dinheiro disponível e envie.</Notice>
            )}
            {r.status === "closed" && (
              <>
                <p>Caixa fechado com sucesso.</p>
                <Button
                  onClick={() => {
                    setReturned(null);
                    state.reload();
                  }}
                >
                  Abrir uma nova sessão
                </Button>
              </>
            )}
            {r.status === "open" && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => setAction("withdraw")}>
                  Sangria para o cofre
                </Button>
                {!r.dayOver && (
                  <>
                    <Button variant="outline" onClick={() => setAction("supply")}>
                      Suprimento
                    </Button>
                    <Button variant="outline" onClick={() => setAction("income")}>
                      Receita extra
                    </Button>
                    <Button variant="outline" onClick={() => setAction("expense")}>
                      Despesa do caixa
                    </Button>
                  </>
                )}
              </div>
            )}
            {["open", "recount"].includes(r.status) && (
              <>
                <Notice>
                  Contagem cega: faça a sangria final e informe somente o dinheiro contado que ficou no caixa.
                </Notice>
                <p>A sessão com despesa ou receita extra vai para a conferência.</p>
                {r.reversalRequests.some((q) => q.status === "pending") && <Notice>{PENDING_REVERSAL_NOTICE}</Notice>}
                <Button
                  disabled={r.reversalRequests.some((q) => q.status === "pending")}
                  onClick={() => setAction("submit")}
                >
                  {r.status === "recount" ? "Enviar recontagem" : "Fechar caixa"}
                </Button>
              </>
            )}
            <SessionMovements session={r} onDone={done} />
            {r.withdrawals.filter((t) => t.status === "pending_receipt").length > 0 && (
              <p>Há sangria a receber no cofre. Outra pessoa deve confirmar o recebimento.</p>
            )}
          </Section>
        ))}
      {action && r && state.data && (
        <Modal
          title={
            {
              withdraw: "Sangria para o cofre",
              supply: "Suprimento do cofre",
              expense: "Despesa do caixa",
              income: "Receita extra",
              submit: r.status === "recount" ? "Recontar caixa" : "Fechar caixa",
            }[action]
          }
          onClose={() => setAction(null)}
        >
          {action === "submit" ? (
            <CommerceForm
              schema={z
                .object({ countedAmount: brazilianMoneySchema() })
                .transform((v) => ({ ...v, version: r.version }))
                .transform(contractInput(C.CashSessionSubmitRequestSchema))}
              defaults={{ countedAmount: "" }}
              label="Enviar contagem"
              onSave={async (v) => {
                const result = await cash.submit(r.id, v);
                done(
                  result,
                  result.status === "closed" ? "Caixa fechado." : "Contagem enviada: aguardando conferência.",
                );
              }}
            >
              <p>Dia da sessão: {dateLabel(r.businessDate)}</p>
              <Field name="countedAmount" label="Dinheiro contado após a sangria final" type="money" />
            </CommerceForm>
          ) : action === "income" ? (
            state.data.options.incomeCategories.length ? (
              <CommerceForm
                schema={z
                  .object({
                    amount: brazilianMoneySchema().refine(
                      (v) => C.moneyToCents(v) <= C.moneyToCents(state.data!.options.cashIncomeLimit),
                      `O limite é ${formatMoney(state.data.options.cashIncomeLimit)}.`,
                    ),
                    categoryId: z.string(),
                    description: z.string(),
                    documentNumber: z.string(),
                  })
                  .transform(contractInput(C.CashIncomeCreateRequestSchema))}
                defaults={{ amount: "", categoryId: "", description: "", documentNumber: "" }}
                label="Confirmar receita extra"
                onSave={async (v) =>
                  done(await cash.income(r.id, v), "Receita extra registrada. O fechamento exigirá conferência.")
                }
              >
                <Notice>
                  Limite por lançamento: {formatMoney(state.data.options.cashIncomeLimit)}. Toda sessão com receita
                  extra exige conferência.
                </Notice>
                <Field name="amount" label="Valor da receita extra" type="money" />
                <Field
                  name="categoryId"
                  label="Categoria"
                  options={Object.fromEntries(
                    state.data.options.incomeCategories.map((c) => [
                      c.id,
                      c.parentName ? `${c.parentName} · ${c.name}` : c.name,
                    ]),
                  )}
                />
                <Field name="description" label="Descrição da receita extra" />
                <Field name="documentNumber" label="Número do comprovante" />
              </CommerceForm>
            ) : (
              <Notice>Nenhuma categoria de receita extra cadastrada. Peça ao Financeiro.</Notice>
            )
          ) : action === "expense" ? (
            <CommerceForm
              schema={z
                .object({
                  amount: brazilianMoneySchema(),
                  categoryId: z.string(),
                  description: z.string(),
                  documentNumber: z.string(),
                })
                .transform(contractInput(C.CashExpenseCreateRequestSchema))}
              defaults={{ amount: "", categoryId: "", description: "", documentNumber: "" }}
              label="Confirmar despesa"
              onSave={async (v) =>
                done(await cash.expense(r.id, v), "Despesa registrada. O fechamento exigirá conferência.")
              }
            >
              <Notice>
                Limite por lançamento: {formatMoney(state.data.options.cashExpenseLimit)}. Teto por sessão:{" "}
                {formatMoney(C.centsToMoney(C.moneyToCents(state.data.options.cashExpenseLimit) * 3n))}. Toda sessão com
                despesa exige conferência.
              </Notice>
              <Field name="amount" label="Valor da despesa" type="money" />
              <Field name="categoryId" label="Categoria" options={optionsFor(state.data.options.expenseCategories)} />
              <Field name="description" label="Descrição da despesa" />
              <Field name="documentNumber" label="Número do comprovante" />
            </CommerceForm>
          ) : (
            <CommerceForm
              schema={z
                .object({
                  amount: brazilianMoneySchema(),
                  note: z.string(),
                })
                .transform(contractInput(C.CashTransferCreateRequestSchema))}
              defaults={{ amount: "", note: "" }}
              label="Confirmar transferência"
              onSave={async (v) =>
                done(
                  await cash[action](r.id, v),
                  action === "withdraw"
                    ? "Sangria registrada: a receber no cofre."
                    : "Suprimento solicitado. O dinheiro chega quando outra pessoa entregar.",
                )
              }
            >
              <Notice>
                {action === "withdraw"
                  ? "O dinheiro sai do caixa agora e fica em trânsito até outra pessoa confirmar o recebimento no cofre."
                  : "Este pedido fica aguardando entrega. Outra pessoa deve entregar o dinheiro ou recusar com uma justificativa."}
              </Notice>
              <Field name="amount" label="Valor da transferência" type="money" />
              <Field name="note" label="Nota da transferência" type="textarea" />
            </CommerceForm>
          )}
        </Modal>
      )}
    </>
  );
}
