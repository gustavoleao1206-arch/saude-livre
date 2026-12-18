"use client";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Banknote, ShieldCheck } from "lucide-react";
import { useFrontDesk } from "@/features/sales/rollout";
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
export function CashPage({ resume }: { resume?: string } = {}) {
  return (
    <CommercePage title="Frente de caixa" permission="sales.cash.operate">
      <MySession resume={resume} />
    </CommercePage>
  );
}
function MySession({ resume }: { resume?: string }) {
  const router = useRouter();
  const { cash, unitId, can, network, session } = useCommerce();
  const desk = useFrontDesk();
  const resumeSale =
    desk && resume && can("sales.write") && can("sales.read") ? `/vendas/${resume}?acao=receber` : null;
  const state = useLoad(
    useCallback(async () => {
      const [current, options] = await Promise.all([cash.current({ unitId }), cash.options({ unitId })]);
      return { current, options };
    }, [cash, unitId]),
  );
  const free = state.data?.options.registers.filter((r) => !r.busy) ?? [];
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
    window.dispatchEvent(new Event("cash-session-changed"));
    state.reload();
  };
  return (
    <>
      <LoadState state={state} />
      <Result focusKey={result}>{result}</Result>
      {resumeSale && r?.status === "open" && !r.dayOver && (
        <Button asChild>
          <Link href={resumeSale}>Voltar ao recebimento</Link>
        </Button>
      )}
      {resumeSale && !r && (
        <p role="status" className="text-sm">
          Após a abertura, confira o saldo atualizado da venda para receber.
        </p>
      )}
      {state.data &&
        (!r ? (
          <div
            className={desk ? "@container grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(14rem,1fr)]" : ""}
          >
            <Section title="Abrir caixa">
              {desk && free.length === 0 ? (
                <div className="space-y-3 text-sm" role="status">
                  {state.data.options.registers.length ? (
                    <p>Todos os caixas desta unidade estão ocupados. Aguarde o encerramento ou consulte a gerência.</p>
                  ) : (
                    <p>O Financeiro precisa cadastrar o primeiro caixa da unidade.</p>
                  )}
                  {!state.data.options.registers.length &&
                    network("finance.settings.manage") &&
                    can("finance.read") && (
                      <Button asChild>
                        <Link href="/financeiro/contas">Cadastrar caixa</Link>
                      </Button>
                    )}
                  <Button
                    variant="outline"
                    onClick={() => {
                      state.reload();
                      window.dispatchEvent(new Event("cash-session-changed"));
                    }}
                  >
                    Consultar de novo
                  </Button>
                </div>
              ) : (
                <>
                  <Notice>
                    Conte o dinheiro disponível. Se a abertura precisar de revisão, outra pessoa fará a recontagem.
                  </Notice>
                  <CommerceForm
                    schema={z
                      .object({ registerId: z.string(), countedAmount: brazilianMoneySchema() })
                      .transform((v) => ({ ...v, unitId }))
                      .transform(contractInput(C.CashSessionOpenRequestSchema))}
                    defaults={{
                      registerId: desk && free.length === 1 ? free[0]!.id : "",
                      countedAmount: desk ? "" : "0,00",
                    }}
                    label="Confirmar abertura"
                    onSave={async (v) => {
                      const r = await cash.open(v);
                      if (resumeSale && r.status === "open" && !r.dayOver) router.replace(resumeSale);
                      done(
                        r,
                        r.status === "opening_review"
                          ? "Abertura em revisão: aguarde a recontagem de outra pessoa."
                          : "Caixa aberto. Você já pode receber vendas.",
                      );
                    }}
                  >
                    <div className={desk ? "grid min-w-0 gap-4 sm:grid-cols-2" : "space-y-5"}>
                      <Field
                        name="registerId"
                        label="Caixa da unidade"
                        options={optionsFor(state.data.options.registers.filter((r) => !r.busy))}
                      />
                      <Field name="countedAmount" label="Dinheiro contado na abertura" type="money" />
                    </div>
                  </CommerceForm>
                </>
              )}
            </Section>
            {desk && (
              <aside className="space-y-4 rounded-xl border bg-card p-5 text-sm shadow-xs">
                <h2 className="flex items-center gap-2 font-semibold">
                  <Banknote className="size-5" aria-hidden />
                  Sessão de atendimento
                </h2>
                <div className="rounded-lg bg-muted/50 p-3">
                  <p className="text-xs text-muted-foreground">{session.units.find((u) => u.id === unitId)?.name}</p>
                  <p className="font-medium">{session.user.name}</p>
                  <p className="mt-2 text-xs">
                    {free.length} de {state.data.options.registers.length} caixas disponíveis
                  </p>
                </div>
                <h3 className="flex items-center gap-2 font-medium">
                  <ShieldCheck className="size-4" aria-hidden />
                  Conferência independente
                </h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Informe apenas o dinheiro contado. Se houver divergência, aguarde a revisão de outra pessoa em
                  Aprovações.
                </p>
                {can("sales.read") && (
                  <Link className="inline-flex min-h-9 items-center font-medium underline" href="/vendas">
                    Voltar ao balcão
                  </Link>
                )}
              </aside>
            )}
          </div>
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
