"use client";
import { PackageCancelFields, packageRefund } from "@/features/packages/refund";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput, withSaleFieldErrors } from "@/features/sales/validation";
import { useCallback, useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { ProblemError } from "@/lib/api/problem";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import {
  Field,
  allPages,
  GroupError,
  Notice,
  useCommerce,
  useLoad,
  LoadState,
  formatMoney,
  brazilianMoneySchema,
  PersonField,
  PixKeyField,
} from "./shared";
import { InvoiceTable } from "./invoice";
import { ItemsFields, itemInput, newItem } from "./form";
const cancelRows = z
  .array(
    z.object({ itemId: z.string(), quantity: z.number().int().min(0), entitlementIds: z.array(z.string()).optional() }),
  )
  .transform((v) => v.filter((i) => i.quantity > 0));
export function CancellationForm({ sale, onSave }: { sale: C.Sale; onSave: () => void }) {
  const { sales, unitId } = useCommerce();
  const doses = useLoad(
    useCallback(
      () =>
        sale.items.some((i) => i.package)
          ? allPages((cursor) => sales.entitlements({ unitId, saleId: sale.id, cursor, limit: 100 }))
          : Promise.resolve([] as C.DoseEntitlement[]),
      [sales, unitId, sale.id, sale.items],
    ),
  );
  const items = sale.items.filter((i) => i.package || i.quantity > i.cancelledQuantity),
    payments = sale.payments.filter((p) => !p.corrected);
  const schema = z
    .object({
      items: cancelRows,
      refundPlan: z.preprocess(
        (value, ctx) => {
          if (Array.isArray(value) && value.length !== payments.length) {
            ctx.addIssue({ code: "custom", path: ["root"], message: "A venda mudou. Feche e abra de novo o pedido." });
            return z.NEVER;
          }
          return value;
        },
        z.array(z.object({ amount: brazilianMoneySchema() })).transform((rows) =>
          rows
            .map((row, index) => ({
              ...row,
              paymentId: payments[index]!.id,
              method: refundMethod(payments[index]!.method),
            }))
            .filter((row) => C.moneyToCents(row.amount) > 0n),
        ),
      ),
      pixKey: z.string().transform((v) => v || null),
      reason: z.string(),
    })
    .transform((v) => ({ ...v, kind: "cancellation" as const, version: sale.version }))
    .transform(contractInput(C.SaleRequestCreateRequestSchema));
  return (
    <CommerceForm
      schema={schema}
      defaults={{
        items: items.map((i) => ({ itemId: i.id, quantity: 0, ...(i.package ? { entitlementIds: [] } : {}) })),
        refundPlan: payments.map(() => ({ amount: "0,00" })),
        pixKey: "",
        reason: "",
      }}
      disabled={sale.items.some((i) => i.package) && (doses.loading || !!doses.error)}
      label="Enviar pedido de cancelamento"
      onSave={async (v) => {
        await sales.createRequest(sale.id, v);
        onSave();
      }}
    >
      <Notice>
        {sale.billing === "invoice"
          ? "A fatura será reduzida a partir da última parcela, sem plano de devolução. O excedente já pago vira crédito a pagar à empresa."
          : "Selecione as doses a cancelar. Outra pessoa confere os itens, o novo total e todo o plano de devolução."}
      </Notice>
      <LoadState state={doses} />
      {items.map((i, index) => (
        <fieldset key={i.id} className="space-y-3 rounded-lg border p-3">
          <legend>
            {i.itemName} · {i.beneficiary?.name}
          </legend>
          <p>
            {i.package ? "Pacote · total vigente" : `${i.quantity - i.cancelledQuantity} restantes`} ·{" "}
            {formatMoney(i.total)}
          </p>
          {i.package ? (
            <PackageCancelFields
              item={i}
              index={index}
              doses={doses.data ?? []}
              paid={["paid", "partially_refunded"].includes(sale.paymentStatus)}
            />
          ) : (
            <Field
              name={`items.${index}.quantity`}
              label={`Doses a cancelar de ${i.itemName}`}
              type="number"
              help="Zero mantém este item."
            />
          )}
        </fieldset>
      ))}
      <GroupError name="items" />
      <CancellationPreview sale={sale} doses={doses.data ?? []} />
      {sale.billing === "counter" && <h3 className="font-semibold">Plano de devolução por pagamento</h3>}
      <GroupError name="refundPlan" />
      {payments.map((p, index) => (
        <fieldset key={p.id} className="space-y-3 rounded-lg border p-3">
          <legend>
            {C.PAYMENT_METHOD_LABELS[p.method]} · recibo {p.receiptNumber}
          </legend>
          <p>Recebido: {formatMoney(p.amount)}</p>
          {(p.method === "pix" || p.method === "bank_transfer") && p.bankConfirmation === "pending" && (
            <Notice>A execução aguardará a confirmação deste pagamento pelo Financeiro.</Notice>
          )}
          <Field name={`refundPlan.${index}.amount`} label={`Devolver do recibo ${p.receiptNumber}`} type="money" />
          <p>Forma original: {C.REFUND_METHOD_LABELS[refundMethod(p.method)]}</p>
        </fieldset>
      ))}
      {sale.billing === "counter" && <RefundKey payments={payments} />}
      <Field name="reason" label="Motivo do cancelamento" type="textarea" />
    </CommerceForm>
  );
}
function refundMethod(method: C.PaymentMethod): C.RefundMethod {
  return method === "credit_card" || method === "debit_card" ? "card_reversal" : method;
}
function RefundKey({ payments }: { payments: C.SalePayment[] }) {
  const { control, setValue } = useFormContext();
  const plan = useWatch({ control, name: "refundPlan" }) as { amount: string }[];
  const needsKey = plan.some(
    (row, index) =>
      (payments[index]?.method === "pix" || payments[index]?.method === "bank_transfer") &&
      !/^[0,\.]+$/.test(row.amount),
  );
  useEffect(() => {
    if (!needsKey) setValue("pixKey", "");
  }, [needsKey, setValue]);
  return needsKey ? (
    <PixKeyField help="Use a chave do titular do pagamento. Após o envio, somente a máscara ficará visível." />
  ) : null;
}
function CancellationPreview({ sale, doses }: { sale: C.Sale; doses: C.DoseEntitlement[] }) {
  const { control } = useFormContext();
  const items = useWatch({ control, name: "items" }) as {
    itemId: string;
    quantity: number;
    entitlementIds?: string[];
  }[];
  let value = 0n;
  try {
    for (const v of items) {
      if (v.quantity > 0) {
        const i = sale.items.find((i) => i.id === v.itemId)!;
        value += i.package
          ? packageRefund(i, doses, v.entitlementIds ?? [])
          : C.cancelledDosesValue(C.moneyToCents(i.total), i.quantity - i.cancelledQuantity, v.quantity);
      }
    }
  } catch {
    return <Notice>Confira as quantidades: só podem ser canceladas doses pendentes.</Notice>;
  }
  const next = C.moneyToCents(sale.total) - value,
    due = C.refundDueCents(
      C.moneyToCents(sale.paidTotal),
      C.moneyToCents(sale.refundedTotal),
      C.moneyToCents(sale.refundPendingTotal),
      next,
    );
  if (sale.billing === "invoice") return <InvoiceTable sale={sale} newTotal={C.centsToMoney(next)} />;
  return (
    <div role="status" className="rounded-lg bg-muted p-4">
      <p>Novo total: {formatMoney(C.centsToMoney(next))}</p>
      <p>
        Valor a devolver: <strong>{formatMoney(C.centsToMoney(due))}</strong>
      </p>
      <p>A soma do plano deve fechar exatamente este valor.</p>
    </div>
  );
}
export function ExchangeForm({
  sale,
  onSave,
  onRequestCancellation,
}: {
  sale: C.Sale;
  onSave: (r: C.Sale) => void;
  onRequestCancellation: () => void;
}) {
  const [needsRefund, setNeedsRefund] = useState(false);
  const { sales, unitId } = useCommerce();
  const prices = useLoad(useCallback(() => sales.currentPrices({ unitId }), [sales, unitId]));
  const schema = z
    .object({ cancel: cancelRows, add: z.array(itemInput), reason: z.string() })
    .transform((v) => ({ ...v, version: sale.version }))
    .transform(contractInput(C.SaleExchangeRequestSchema));
  return (
    <>
      <LoadState state={prices} />
      {prices.data && (
        <CommerceForm
          schema={schema}
          defaults={{
            cancel: sale.items
              .filter((i) => !i.package && i.quantity > i.cancelledQuantity)
              .map((i) => ({ itemId: i.id, quantity: 0 })),
            add: [newItem()],
            reason: "",
          }}
          label="Confirmar troca"
          onSave={async (v) => {
            try {
              onSave(await withSaleFieldErrors(sales.exchange(sale.id, v)));
            } catch (error) {
              if (error instanceof ProblemError && error.code === "sale.exchange_requires_refund") setNeedsRefund(true);
              throw error;
            }
          }}
        >
          {needsRefund && (
            <Notice>
              O novo total exige devolução.{" "}
              <Button type="button" variant="outline" onClick={onRequestCancellation}>
                Pedir cancelamento com devolução
              </Button>
            </Notice>
          )}
          <Notice>
            A troca mantém o novo total igual ou maior que o valor pago. Se o total ficar abaixo, faça um pedido de
            cancelamento com devolução na tela anterior.
          </Notice>
          {sale.items
            .filter((i) => !i.package && i.quantity > i.cancelledQuantity)
            .map((i, index) => (
              <Field
                key={i.id}
                name={`cancel.${index}.quantity`}
                label={`Retirar doses de ${i.itemName}`}
                type="number"
                help={`${i.quantity - i.cancelledQuantity} doses restantes`}
              />
            ))}
          <GroupError name="cancel" />
          <Notice>As doses do pacote saem pelo cancelamento</Notice>
          <ItemsFields prices={prices.data.items.filter((p) => p.itemKind !== "package")} name="add" excludePackages />
          <GroupError name="add" />
          <Field name="reason" label="Motivo da troca" type="textarea" />
        </CommerceForm>
      )}
    </>
  );
}
export function BeneficiaryForm({ entitlement, onSave }: { entitlement: C.DoseEntitlement; onSave: () => void }) {
  const { sales } = useCommerce();
  return (
    <CommerceForm
      schema={C.EntitlementBeneficiaryRequestSchema}
      defaults={{ beneficiaryPersonId: "", reason: "" }}
      label="Confirmar beneficiário"
      onSave={async (v) => {
        await sales.changeBeneficiary(entitlement.id, v);
        onSave();
      }}
    >
      <p>
        {entitlement.vaccineName} · dose {entitlement.doseIndex} · atual: {entitlement.beneficiary?.name}
      </p>
      <PersonField name="beneficiaryPersonId" label="Novo beneficiário" beneficiary />
      <Field name="reason" label="Motivo da mudança" type="textarea" />
    </CommerceForm>
  );
}
export function RefundExecutionForm({ refund, onSave }: { refund: C.SaleRefund; onSave: (r: C.SaleRefund) => void }) {
  const { sales } = useCommerce();
  return (
    <CommerceForm
      schema={C.SaleRefundExecuteRequestSchema}
      defaults={{ reversalNsu: null }}
      label="Confirmar devolução"
      onSave={async (v) => onSave(await sales.executeRefund(refund.id, v))}
    >
      <p>
        {C.REFUND_METHOD_LABELS[refund.method]} · <strong>{formatMoney(refund.amount)}</strong>
      </p>
      {refund.method === "cash" ? (
        <Notice>O dinheiro sairá do seu caixa aberto. Imprima o comprovante e peça a assinatura do cliente.</Notice>
      ) : refund.method === "card_reversal" ? (
        <Field name="reversalNsu" label="NSU do estorno" />
      ) : (
        <Notice>
          O pagamento original precisa estar confirmado pelo Financeiro. A execução encaminha a devolução como conta a
          pagar ao pagador.
        </Notice>
      )}
    </CommerceForm>
  );
}
export function RerouteForm({ refund, onSave }: { refund: C.SaleRefund; onSave: () => void }) {
  const { sales } = useCommerce();
  return (
    <CommerceForm
      schema={C.SaleRefundRerouteRequestSchema}
      defaults={{ method: "cash", pixKey: null, reason: "" }}
      label="Confirmar troca da devolução"
      onSave={async (v) => {
        await sales.rerouteRefund(refund.id, v);
        onSave();
      }}
    >
      <p>
        Venda {refund.saleNumber} · {formatMoney(refund.amount)} · forma atual: {C.REFUND_METHOD_LABELS[refund.method]}
      </p>
      <Field
        name="method"
        label="Nova forma"
        options={{
          cash: "Dinheiro do caixa",
          pix: "PIX para o pagador",
          bank_transfer: "Transferência para o pagador",
        }}
      />
      <RerouteKey />
      <Field name="reason" label="Motivo da troca de forma" type="textarea" />
    </CommerceForm>
  );
}
function RerouteKey() {
  const { control, setValue } = useFormContext();
  const method = useWatch({ control, name: "method" });
  useEffect(() => {
    if (method === "cash") setValue("pixKey", null);
  }, [method, setValue]);
  return method !== "cash" ? <PixKeyField help="Depois de enviada, só a máscara aparece." /> : null;
}
export function PaymentCorrectionForm({
  sale,
  payment,
  onSave,
}: {
  sale: C.Sale;
  payment: C.SalePayment;
  onSave: () => void;
}) {
  const { sales } = useCommerce();
  return (
    <CommerceForm
      schema={C.SaleRequestCreateRequestSchema}
      defaults={{ kind: "payment_correction", version: sale.version, paymentId: payment.id, reason: "" }}
      label="Pedir correção"
      onSave={async (v) => {
        await sales.createRequest(sale.id, v);
        onSave();
      }}
    >
      <p>
        Recibo {payment.receiptNumber} · {C.PAYMENT_METHOD_LABELS[payment.method]} · {formatMoney(payment.amount)}
      </p>
      <Notice>
        A aprovação estorna o lançamento incorreto sem devolver dinheiro. Lance o pagamento correto em seguida. A sessão
        deve continuar aberta.
      </Notice>
      <Field name="reason" label="Motivo da correção" type="textarea" />
    </CommerceForm>
  );
}
