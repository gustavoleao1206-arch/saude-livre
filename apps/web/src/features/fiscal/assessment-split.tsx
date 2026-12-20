"use client";
import { useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { ResponsiveFinanceTable } from "@/features/finance/shared";
import { brazilianMoneySchema } from "@/features/purchases/money";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { Field, formatMoney, Section, useFiscal } from "./shared";

const SplitFormSchema = z
  .object({ applicationFee: brazilianMoneySchema() })
  .transform(contractInput(C.AssessmentSplitQuerySchema.pick({ applicationFee: true })));

/** A vacina à parte, com alíquota zero, e só a aplicação tributada (ADR-0057 §7): compara, sem mudar nada. */
export function AssessmentSplit({ company, month }: { company: string; month: string }) {
  const { api } = useFiscal();
  const [result, setResult] = useState<C.AssessmentSplit>();
  return (
    <Section title="E se a vacina saísse separada da aplicação?">
      <p className="text-sm">
        Hoje a nota é uma só, de serviço de vacinação, com 60% de redução. Esta comparação mostra o imposto do mês se a
        vacina fosse vendida à parte, com alíquota zero, e só a aplicação fosse tributada. Nada muda nas notas nem na
        apuração.
      </p>
      <SupplyForm
        schema={SplitFormSchema}
        defaults={{ applicationFee: "" }}
        label="Comparar"
        savedMessage=""
        onSave={async ({ applicationFee }) => setResult(await api.assessmentSplit({ company, month, applicationFee }))}
      >
        <div className="max-w-xs">
          <Field name="applicationFee" label="Valor da aplicação por dose" type="money" required />
        </div>
      </SupplyForm>
      <div role="status" className="space-y-4">
        {result && <SplitResult split={result} />}
      </div>
    </Section>
  );
}

function SplitResult({ split: s }: { split: C.AssessmentSplit }) {
  if (!s.doses) return <p className="text-sm">Nenhuma dose aplicada neste mês.</p>;
  const total = (side: C.AssessmentSplit["together"]) => C.moneyToCents(side.cbs) + C.moneyToCents(side.ibs);
  const difference = total(s.together) - total(s.separate);
  const rows = [
    ["Como é hoje", s.together],
    [`Com a aplicação a ${formatMoney(s.applicationFee)}`, s.separate],
  ] as const;
  return (
    <>
      <ResponsiveFinanceTable
        caption="Imposto com a vacina junto e separada"
        labels={["Forma", "Valor tributado", "CBS", "IBS", "Total"]}
      >
        {rows.map(([label, side]) => (
          <tr key={label}>
            <td>{label}</td>
            <td className="tabular-nums">{formatMoney(side.base)}</td>
            <td className="tabular-nums">{formatMoney(side.cbs)}</td>
            <td className="tabular-nums">{formatMoney(side.ibs)}</td>
            <td className="font-medium tabular-nums">{formatMoney(C.centsToMoney(total(side)))}</td>
          </tr>
        ))}
      </ResponsiveFinanceTable>
      <p className="text-sm">
        {s.doses} {s.doses === 1 ? "dose aplicada" : "doses aplicadas"} no mês.{" "}
        {difference === 0n
          ? "O imposto seria o mesmo."
          : `Separada, o imposto seria ${formatMoney(C.centsToMoney(difference > 0n ? difference : -difference))} ${difference > 0n ? "menor" : "maior"}.`}{" "}
        A conta não inclui ICMS nem a nota de produto, que o CRM não emite: confirme com o contador antes de mudar.
      </p>
      {C.moneyToCents(s.withoutRule) > 0n && (
        <p className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm text-warning">
          {formatMoney(s.withoutRule)} ficaram fora das duas contas: falta a alíquota do dia na Configuração fiscal.
        </p>
      )}
    </>
  );
}
