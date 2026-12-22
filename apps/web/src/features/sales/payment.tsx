"use client";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import Link from "next/link";
import { useFrontDesk } from "./rollout";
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
export const paymentInput = z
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
export const paymentDefaults = (openBalance: string) => ({
  method: "cash",
  amount: moneyInput(openBalance),
  tendered: moneyInput(openBalance),
  pixE2eId: "",
  bankReference: "",
  acquirerId: "",
  cardBrand: "visa",
  nsu: "",
  cardMode: "credit",
  installments: 1,
});
export function PaymentForm({ sale, onSave }: { sale: C.Sale; onSave: (r: C.Sale) => void }) {
  const { sales, cash, unitId, session } = useCommerce();
  const desk = useFrontDesk();
  const state = useLoad(
    useCallback(async () => {
      const [current, options] = await Promise.all([cash.current({ unitId }), cash.options({ unitId })]);
      return { current, options };
    }, [cash, unitId]),
  );
  return (
    <>
      <LoadState state={state} />
      {state.data &&
        (state.data.current.session?.status !== "open" ? (
          <Notice>
            É necessário um caixa aberto da sua pessoa para receber.{" "}
            {!state.data.current.session && (
              <Link className="underline" href={desk ? `/caixa?receber=${sale.id}&unidade=${unitId}` : "/caixa"}>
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
            defaults={paymentDefaults(sale.openBalance)}
            label="Confirmar recebimento"
            onSave={async (v) => onSave(await sales.pay(sale.id, { ...v, saleVersion: sale.version }))}
          >
            <p>
              Saldo em aberto: <strong>{formatMoney(sale.openBalance)}</strong>
            </p>
            <Field name="method" label="Forma de pagamento" options={C.PAYMENT_METHOD_LABELS} />
            <Field name="amount" label="Valor a receber" type="money" />
            <PaymentFields options={state.data.options} />
            {desk && (
              <PaymentPreview
                sale={sale}
                operator={session.user.name}
                register={state.data.current.session.register.name}
              />
            )}
          </CommerceForm>
        ))}
    </>
  );
}
/** `inline` (PDV): o valor entregue já está ao lado do valor a receber. */
export function PaymentFields({ options, inline }: { options: C.CashOptions; inline?: boolean }) {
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
          {!inline && <Field name="tendered" label="Valor entregue pelo cliente" type="money" />}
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

export function PaymentPreview({
  sale,
  operator,
  register,
}: {
  sale: Pick<C.Sale, "total" | "openBalance">;
  /** Quem recebe e em qual caixa. No PDV os dois já estão no cabeçalho. */
  operator?: string;
  register?: string;
}) {
  const { control } = useFormContext();
  const [amount, method, installments, mode] = useWatch({
    control,
    name: ["amount", "method", "installments", "cardMode"],
  });
  let paid: bigint;
  try {
    paid = C.moneyToCents(parseBrazilianMoney(amount));
  } catch {
    return <p>Informe o valor recebido para conferir o saldo.</p>;
  }
  const remaining = C.moneyToCents(sale.openBalance) - paid;
  const count =
    method === "credit_card" &&
    mode !== "credit" &&
    Number.isInteger(installments) &&
    installments > 1 &&
    installments <= C.MAX_CARD_INSTALLMENTS
      ? BigInt(installments)
      : 1n;
  const brl = (v: bigint) => formatMoney(C.centsToMoney(v));
  if (remaining < 0n || paid <= 0n)
    return (
      <p role="alert" className="text-danger">
        Informe um valor positivo, até o saldo da venda.
      </p>
    );
  return (
    <div className="space-y-2 rounded-xl border bg-muted/40 p-3 text-sm" aria-live="polite">
      <div className="flex flex-wrap justify-between gap-2 text-xs">
        {register && (
          <span>
            Total <strong className="block">{formatMoney(sale.total)}</strong>
          </span>
        )}
        <span>
          Pago agora <strong className="block">{brl(paid)}</strong>
        </span>
        <span>
          Saldo restante <strong className="block">{brl(remaining)}</strong>
        </span>
      </div>
      {count > 1n && (
        <p>
          {String(count)} parcelas de aproximadamente {brl(paid / count)}. Total de {brl(paid)}.
        </p>
      )}
      {remaining > 0n && <p>Recebimento parcial. Você poderá escolher outra forma para o saldo.</p>}
      {register && (
        <p className="text-xs">
          {operator} · {register}
        </p>
      )}
      {method !== "cash" && (
        <p className="text-xs">
          Confira a transação no banco ou na maquininha antes de registrar. O Financeiro confirma a liquidação no
          extrato.
        </p>
      )}
    </div>
  );
}
