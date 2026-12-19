"use client";
import { z } from "zod";
import * as C from "@sl/contracts";
import { CommerceForm } from "@/features/sales/form-errors";
import { Field, Notice } from "@/features/sales/shared";

/** "2026-12" → "dezembro de 2026". */
export const competenceLabel = (month: string) =>
  new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${month}-01T12:00:00Z`),
  );

/** O mês em que a conta entra no resultado (ADR-0056). */
export function CompetenceField({ help }: { help: string }) {
  return <Field name="competence" label="Mês de competência" type="month" help={help} />;
}

/** Depois da baixa, só a competência e o documento que faltava ainda mudam: o fechamento contábil cobra os dois. */
export const lateTitleEditable = (t: C.FinanceTitle) =>
  t.settledAmount !== "0.00" &&
  t.status !== "cancelled" &&
  C.FINANCE_TITLE_EDITABLE_ORIGINS.some((origin) => origin === t.origin);

export function LateTitleForm({
  title,
  onSave,
}: {
  title: C.FinanceTitle;
  onSave: (changes: { competence?: string; documentNumber?: string }) => Promise<void>;
}) {
  return (
    <CommerceForm
      schema={z
        .object({ competence: C.CompetenceMonthSchema, documentNumber: z.string() })
        .transform(({ competence, documentNumber }, ctx) => {
          const changes = {
            ...(competence === title.competence ? {} : { competence }),
            ...(documentNumber.trim() ? { documentNumber: documentNumber.trim() } : {}),
          };
          if (Object.keys(changes).length) return changes;
          ctx.addIssue({ code: "custom", path: ["competence"], message: "Nenhuma alteração para salvar" });
          return z.NEVER;
        })}
      defaults={{ competence: title.competence, documentNumber: "" }}
      label="Salvar"
      onSave={onSave}
    >
      <Notice>
        Este título já tem baixa. O valor, a categoria e o vencimento não mudam mais. Se a conta já entrou num mês
        fechado no Contábil, a competência só muda depois de reabrir o mês.
      </Notice>
      {title.documentNumber === null && (
        <Field name="documentNumber" label="Número do documento" help="O número da nota ou do recibo que faltava." />
      )}
      <CompetenceField help="O mês em que a conta entra no resultado." />
    </CommerceForm>
  );
}
