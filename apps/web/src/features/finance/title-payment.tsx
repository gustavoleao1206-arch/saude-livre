"use client";
import { z } from "zod";
import * as C from "@sl/contracts";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { Field, Notice, optionsFor } from "@/features/sales/shared";
import type { FinanceOptions } from "./titles";

/** A conta da apuração (ADR-0057 §3): o valor vem dela, e aqui só muda o que é do pagamento. */
export const paymentOnly = (t: Pick<C.FinanceTitle, "origin">) =>
  C.FINANCE_TITLE_PAYMENT_ONLY_ORIGINS.some((origin) => origin === t.origin);

/** Falta o vencimento, e ele se informa aqui: a conta não vem de uma venda nem de um cartão, e nada foi pago. */
export const missingDue = (
  t: Pick<C.FinanceTitle, "origin" | "direction" | "dueOn" | "status" | "settledAmount">,
): boolean =>
  t.direction === "payable" &&
  !t.dueOn &&
  ["to_review", "open", "approved"].includes(t.status) &&
  t.settledAmount === "0.00" &&
  (paymentOnly(t) || C.FINANCE_TITLE_EDITABLE_ORIGINS.some((origin) => origin === t.origin));

const DueDateSchema = z.object({
  version: z.number(),
  dueOn: z.string().min(1, "Informe o vencimento").pipe(C.IsoDateSchema),
});

/** Só o vencimento que falta: o resto da conta fica como está. */
export function DueDateForm({
  title,
  onSave,
}: {
  title: C.FinanceTitle;
  onSave: (changes: C.FinanceTitleUpdateRequest) => Promise<void>;
}) {
  return (
    <CommerceForm
      schema={DueDateSchema}
      defaults={{ version: title.version, dueOn: "" }}
      label="Salvar vencimento"
      onSave={onSave}
    >
      <Field name="dueOn" label="Vencimento" type="date" required help="Confira no boleto ou no contrato." />
    </CommerceForm>
  );
}

const blank = z.string().transform((v) => v.trim() || null);
const PaymentFormSchema = z
  .object({
    version: z.number(),
    dueOn: z.string(),
    documentNumber: blank,
    paymentCode: blank,
    expectedAccountId: blank,
  })
  .transform(contractInput(C.FinanceTitleUpdateRequestSchema));

export function PaymentOnlyForm({
  title,
  accounts,
  onSave,
}: {
  title: C.FinanceTitle;
  accounts: FinanceOptions["accounts"];
  onSave: (changes: C.FinanceTitleUpdateRequest) => Promise<void>;
}) {
  return (
    <CommerceForm
      schema={PaymentFormSchema}
      defaults={{
        version: title.version,
        dueOn: title.dueOn ?? "",
        documentNumber: title.documentNumber ?? "",
        paymentCode: C.formatDigitableLine(title.paymentCode ?? ""),
        expectedAccountId: title.expectedAccount?.id ?? "",
      }}
      label="Salvar título"
      onSave={onSave}
    >
      <Notice>
        O valor vem da apuração fechada. Para mudar o valor, reabra a apuração em Fiscal › Apuração de CBS e IBS.
      </Notice>
      <Field name="dueOn" label="Vencimento" type="date" required />
      <Field name="documentNumber" label="Número da guia" />
      <Field name="paymentCode" label="Código de pagamento" help="A linha digitável da guia. Opcional." />
      <Field
        name="expectedAccountId"
        label="Conta prevista"
        options={optionsFor(
          accounts.filter(
            (a) =>
              a.status === "active" &&
              ["bank", "safe"].includes(a.kind) &&
              a.legalEntityId === title.legalEntityId &&
              (!a.unitId || a.unitId === title.unitId),
          ),
        )}
      />
    </CommerceForm>
  );
}
