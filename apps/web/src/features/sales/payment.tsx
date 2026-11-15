"use client";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import Link from "next/link";
import { useCallback } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import {
  Field,
  useCommerce,
  useLoad,
  LoadState,
  Notice,
  formatMoney,
  moneyInput,
  brazilianMoneySchema,
  parseBrazilianMoney,
  optionsFor,
} from "./shared";
const paymentInput = z
  .object({
    method: C.PaymentMethodSchema,
    amount: brazilianMoneySchema(),
    tendered: z.string().optional(),
    pixE2eId: z.string().optional(),
    bankReference: z.string().optional(),
    acquirerId: z.string().optional(),
    cardBrand: z.string().optional(),
    nsu: z.string().optional(),
    cardMode: z.string().optional(),
    installments: z.number().optional(),
  })
  .transform((v, ctx) => {
    if (v.method === "cash") {
      try {
        return { ...v, tendered: parseBrazilianMoney(v.tendered ?? "") };
      } catch {
        ctx.addIssue({ code: "custom", path: ["tendered"], message: "Informe o valor entregue, em reais." });
        return z.NEVER;
      }
    }
    return { ...v, bankReference: v.bankReference || null };
  })
  .transform(contractInput(C.SalePaymentCreateRequestSchema));
export function PaymentForm({ sale, onSave }: { sale: C.Sale; onSave: (r: C.Sale) => void }) {
  const { sales, cash, unitId } = useCommerce();
  const state = useLoad(
    useCallback(
      async () => ({ current: await cash.current({ unitId }), options: await cash.options({ unitId }) }),
      [cash, unitId],
    ),
  );
  return (
    <>
      <LoadState state={state} />
      {state.data &&
        (state.data.current.session?.status !== "open" ? (
          <Notice>
            É necessário um caixa aberto da sua pessoa para receber.{" "}
            {!state.data.current.session && (
              <Link className="underline" href="/vendas/caixa">
                Abrir caixa
              </Link>
            )}
            {state.data.current.session && C.CASH_SESSION_STATUS_LABELS[state.data.current.session.status]}
          </Notice>
        ) : state.data.current.session.dayOver ? (
          <Notice>A sessão é de outro dia. Faça a sangria e o fechamento antes de receber.</Notice>
        ) : (
          <CommerceForm
            schema={paymentInput}
            defaults={{
              method: "cash",
              amount: moneyInput(sale.openBalance),
              tendered: moneyInput(sale.openBalance),
              pixE2eId: "",
              bankReference: "",
              acquirerId: "",
              cardBrand: "visa",
              nsu: "",
              cardMode: "credit",
              installments: 1,
            }}
            label="Confirmar recebimento"
            onSave={async (v) => onSave(await sales.pay(sale.id, v))}
          >
            <p>
              Saldo em aberto: <strong>{formatMoney(sale.openBalance)}</strong>
            </p>
            <Field name="method" label="Forma de pagamento" options={C.PAYMENT_METHOD_LABELS} />
            <Field name="amount" label="Valor a receber" type="money" />
            <PaymentFields options={state.data.options} />
          </CommerceForm>
        ))}
    </>
  );
}
function PaymentFields({ options }: { options: C.CashOptions }) {
  const { control } = useFormContext();
  const method = useWatch({ control, name: "method" });
  const amount = useWatch({ control, name: "amount" });
  const tendered = useWatch({ control, name: "tendered" });
  let change: string | null = null;
  try {
    const a = C.moneyToCents(parseBrazilianMoney(amount)),
      t = C.moneyToCents(parseBrazilianMoney(tendered));
    if (t >= a) change = C.centsToMoney(t - a);
  } catch {
    /* Validation belongs to the submitted field. */
  }
  return (
    <>
      {method === "cash" && (
        <>
          <Field name="tendered" label="Valor entregue pelo cliente" type="money" />
          {change && <p>Troco: {formatMoney(change)}</p>}
        </>
      )}
      {method === "pix" && (
        <>
          <Field
            name="pixE2eId"
            label="Código E2E do PIX"
            help="Abra o comprovante do PIX no aplicativo do banco e copie o identificador da transação: 32 caracteres, começando com E."
          />
          <Notice>O PIX fica a confirmar pelo Financeiro no extrato bancário.</Notice>
        </>
      )}
      {method === "bank_transfer" && <Field name="bankReference" label="Referência da transferência" />}
      {["pix", "bank_transfer"].includes(method) && !options.pixReceivingConfigured && (
        <Notice>A conta de recebimento ainda não foi configurada. Peça ao Financeiro.</Notice>
      )}
      {["debit_card", "credit_card"].includes(method) && (
        <>
          <Field name="acquirerId" label="Maquininha" options={optionsFor(options.acquirers)} />
          <Field name="cardBrand" label="Bandeira" options={C.CARD_BRAND_LABELS} />
          <Field
            name="nsu"
            label="NSU"
            help="Identificador no comprovante da maquininha, entre 4 e 20 letras ou números."
          />
          {method === "credit_card" && (
            <>
              <Field
                name="cardMode"
                label="Modo do crédito"
                options={{
                  credit: C.CARD_MODE_LABELS.credit,
                  installment_merchant: C.CARD_MODE_LABELS.installment_merchant,
                  installment_issuer: C.CARD_MODE_LABELS.installment_issuer,
                }}
              />
              <Field name="installments" label="Parcelas" type="number" />
            </>
          )}
          <Notice>O cartão fica a confirmar até a baixa do adquirente pelo Financeiro.</Notice>
        </>
      )}
    </>
  );
}
