"use client";
import { z } from "zod";
import * as C from "@sl/contracts";
import { brazilianMoneySchema } from "@/features/purchases/money";
import { Field, Notice } from "@/features/purchases/shared";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { optionsFor } from "@/features/stock/shared";

/** A abertura do caixa: a mesma em "Meu caixa" e no painel do atendimento (ADR-0063, 2.8). */
export function OpeningForm({
  unitId,
  registers,
  desk,
  open,
}: {
  unitId: string;
  /** Só os caixas livres. */
  registers: C.CashOptions["registers"];
  desk: boolean;
  open: (input: C.CashSessionOpenRequest) => Promise<unknown>;
}) {
  return (
    <>
      <Notice>Conte o dinheiro disponível. Se a abertura precisar de revisão, outra pessoa fará a recontagem.</Notice>
      <CommerceForm
        schema={z
          .object({ registerId: z.string(), countedAmount: brazilianMoneySchema() })
          .transform((v) => ({ ...v, unitId }))
          .transform(contractInput(C.CashSessionOpenRequestSchema))}
        defaults={{
          registerId: desk && registers.length === 1 ? registers[0]!.id : "",
          countedAmount: desk ? "" : "0,00",
        }}
        label="Confirmar abertura"
        onSave={open}
      >
        <div className={desk ? "grid min-w-0 gap-4 sm:grid-cols-2" : "space-y-5"}>
          <Field name="registerId" label="Caixa da unidade" options={optionsFor(registers)} />
          <Field name="countedAmount" label="Dinheiro contado na abertura" type="money" />
        </div>
      </CommerceForm>
    </>
  );
}
