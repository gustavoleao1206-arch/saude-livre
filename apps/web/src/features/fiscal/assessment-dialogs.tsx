"use client";
import { z } from "zod";
import * as C from "@sl/contracts";
import { monthLabel } from "@/features/accounting/shared";
import { brazilianMoneySchema, moneyInput } from "@/features/purchases/money";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { ProblemError } from "@/lib/api/problem";
import { Item } from "./credit-dialog";
import { Field, formatMoney, Modal, useFiscal } from "./shared";

interface Props {
  readonly assessment: C.FiscalAssessment;
  readonly onClose: () => void;
  readonly onDone: (next: C.FiscalAssessment) => void;
}
interface LiveProps extends Props {
  /** A apuração mudou por outra pessoa: a tela de trás mostra a de agora. */
  readonly onStale: () => void;
}
const STALE: C.ProblemCode[] = [
  "fiscal.assessment_changed",
  "fiscal.assessment_blocked",
  "fiscal.assessment_month_closed",
];
async function orStale(operation: Promise<C.FiscalAssessment>, { onDone, onStale }: LiveProps) {
  let next: C.FiscalAssessment;
  try {
    next = await operation;
  } catch (error) {
    if (error instanceof ProblemError && STALE.includes(error.code)) return onStale();
    throw error;
  }
  onDone(next);
}

const CloseFormSchema = z
  .object({ note: z.string() })
  .transform(contractInput(C.AssessmentCloseRequestSchema.pick({ note: true })));
export function CloseAssessmentDialog(props: LiveProps) {
  const { assessment: a, onClose } = props;
  const { api } = useFiscal();
  const payable = C.ASSESSMENT_TAXES.some((tax) => C.moneyToCents(a[tax].payable) > 0n);
  return (
    <Modal
      title={`Fechar a apuração de ${monthLabel(a.month)}`}
      description={
        payable
          ? "Os valores ficam gravados, e o Financeiro recebe uma conta a pagar por imposto."
          : "Os valores ficam gravados. Não há imposto a pagar neste mês."
      }
      onClose={onClose}
    >
      <dl className="grid gap-4 text-sm sm:grid-cols-2">
        {C.ASSESSMENT_TAXES.map((tax) => {
          const recover = C.moneyToCents(a[tax].carriedOut) > 0n;
          return (
            <Item key={tax} label={`${C.ASSESSMENT_TAX_LABELS[tax]} ${recover ? "a recuperar" : "a pagar"}`}>
              {formatMoney(recover ? a[tax].carriedOut : a[tax].payable)}
            </Item>
          );
        })}
      </dl>
      {!!a.issues.length && (
        <section aria-label="Avisos deste fechamento" className="space-y-2 text-sm">
          <h3 className="font-semibold">A apuração fecha com estes avisos</h3>
          <ul className="list-disc space-y-1 pl-5">
            {a.issues.map((i) => (
              <li key={`${i.key}:${i.month ?? ""}`}>
                {[i.label, i.count, i.amount && formatMoney(i.amount), i.month && monthLabel(i.month)]
                  .filter(Boolean)
                  .join(" · ")}
              </li>
            ))}
          </ul>
        </section>
      )}
      <SupplyForm
        schema={CloseFormSchema}
        defaults={{ note: "" }}
        label="Fechar a apuração"
        savedMessage=""
        onSave={({ note }) =>
          orStale(
            api.closeAssessment({
              company: a.company.root,
              month: a.month,
              expected: { cbs: C.assessmentBalance(a.cbs), ibs: C.assessmentBalance(a.ibs) },
              acknowledged: [...new Set(a.issues.map((i) => i.key))],
              note,
            }),
            props,
          )
        }
      >
        <Field name="note" label="Observação (opcional)" type="textarea" />
      </SupplyForm>
    </Modal>
  );
}

const EFFECTS = { increase: "Aumenta o imposto", decrease: "Diminui o imposto" } as const;
const AdjustFormSchema = z
  .object({
    tax: z.string(),
    effect: z.enum(["increase", "decrease"], { error: "Selecione o efeito" }),
    amount: brazilianMoneySchema(),
    reason: z.string(),
  })
  .transform(({ effect, amount, ...v }) => ({ ...v, amount: effect === "decrease" ? `-${amount}` : amount }))
  .transform(contractInput(C.AssessmentAdjustmentCreateRequestSchema.pick({ tax: true, amount: true, reason: true })));
export function AdjustmentDialog(props: LiveProps) {
  const { assessment: a, onClose } = props;
  const { api } = useFiscal();
  return (
    <Modal
      title={`Ajuste em ${monthLabel(a.month)}`}
      description="O ajuste entra na conta do mês e fica com o seu nome e o motivo."
      onClose={onClose}
    >
      <SupplyForm
        schema={AdjustFormSchema}
        defaults={{ tax: "", effect: "", amount: "", reason: "" }}
        label="Lançar ajuste"
        savedMessage=""
        onSave={(value) => orStale(api.adjustAssessment({ ...value, company: a.company.root, month: a.month }), props)}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field name="tax" label="Imposto" options={C.ASSESSMENT_TAX_LABELS} required />
          <Field name="effect" label="Efeito" options={EFFECTS} required />
        </div>
        <Field name="amount" label="Valor" type="money" required />
        <Field name="reason" label="Motivo" type="textarea" required />
      </SupplyForm>
    </Modal>
  );
}

const SIDES = { payable: "A pagar", recover: "A recuperar" } as const;
const officialTax = z
  .object({
    debits: brazilianMoneySchema(),
    credits: brazilianMoneySchema(),
    balance: brazilianMoneySchema(),
    side: z.enum(["payable", "recover"], { error: "Selecione se é a pagar ou a recuperar" }),
  })
  .transform(({ side, balance, ...v }) => ({
    ...v,
    balance: side === "recover" && C.moneyToCents(balance) > 0n ? `-${balance}` : balance,
  }));
const OfficialFormSchema = z.object({ cbs: officialTax, ibs: officialTax });
export function OfficialDialog({ assessment: a, onClose, onDone }: Props) {
  const { api } = useFiscal();
  const defaults = (tax: C.AssessmentTax) => {
    const informed = a.official?.[tax];
    if (!informed) return { debits: "", credits: "", balance: "", side: "payable" };
    return {
      debits: moneyInput(informed.debits),
      credits: moneyInput(informed.credits),
      balance: moneyInput(informed.balance.replace("-", "")),
      side: informed.balance.startsWith("-") ? "recover" : "payable",
    };
  };
  return (
    <Modal
      title={`Valores da Receita em ${monthLabel(a.month)}`}
      description="Copie os valores da apuração assistida. Vale sempre o último informado."
      onClose={onClose}
    >
      <SupplyForm
        schema={OfficialFormSchema}
        defaults={{ cbs: defaults("cbs"), ibs: defaults("ibs") }}
        label="Salvar valores"
        savedMessage=""
        onSave={async (value) =>
          onDone(await api.informOfficialAssessment({ ...value, company: a.company.root, month: a.month }))
        }
      >
        {C.ASSESSMENT_TAXES.map((tax) => {
          const label = C.ASSESSMENT_TAX_LABELS[tax];
          return (
            <fieldset key={tax} className="grid min-w-0 gap-4 sm:grid-cols-2">
              <legend className="mb-3 font-semibold">{label}</legend>
              <Field name={`${tax}.debits`} label={`Débitos de ${label}`} type="money" required />
              <Field name={`${tax}.credits`} label={`Créditos de ${label}`} type="money" required />
              <Field name={`${tax}.balance`} label={`Saldo de ${label}`} type="money" required />
              <Field name={`${tax}.side`} label={`O saldo de ${label} é`} options={SIDES} required />
            </fieldset>
          );
        })}
      </SupplyForm>
    </Modal>
  );
}
