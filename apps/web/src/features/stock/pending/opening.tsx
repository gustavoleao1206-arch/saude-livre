"use client";
import Link from "next/link";
import { useCallback } from "react";
import { useFieldArray, useFormContext } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useStock, useLoad, Notice, Field, optionsFor, brazilianMoneySchema } from "../shared";
import { PendingLoadState } from "./states";
import { integer, LinesError } from "./common";
export const pendingOpeningInput = z.object({
  vaccineId: z.string(),
  sourceDescription: z.string(),
  legacyCode: z.string(),
  lotNumber: z.string(),
  expiresOn: z.string().transform((v) => C.expiryFromMonthYear(v) ?? v),
  doses: z.number({ error: "Informe as doses" }),
  unitCostPerDose: z.union([z.literal(""), brazilianMoneySchema(4)]),
});
export function PendingOpeningNotice() {
  const { stock, unitId, can } = useStock();
  const readable = can("stock.read");
  const state = useLoad(
    useCallback(
      () => (readable ? stock.pendingItems({ unitId, status: "open" }) : Promise.resolve(null)),
      [stock, unitId, readable],
    ),
  );
  return (
    <>
      <PendingLoadState state={state} />
      {state.data && state.data.totalDosesRemaining > 0 && (
        <Notice>
          Esta unidade tem {integer(state.data.totalDosesRemaining)} doses com cadastro pendente.{" "}
          <Link className="underline" href="/estoque/cadastro-pendente">
            Ver cadastros pendentes
          </Link>
        </Notice>
      )}
    </>
  );
}
export function PendingOpeningLines({ vaccines }: { vaccines: C.Vaccine[] }) {
  const { control } = useFormContext();
  const { fields, append, remove } = useFieldArray({ control, name: "pendingLines" });
  return (
    <section className="min-w-0 space-y-4" aria-labelledby="pending-opening-title">
      <h3 id="pending-opening-title" className="font-semibold">
        Linhas com cadastro pendente
      </h3>
      <p className="text-sm">
        Use quando a planilha não tem a apresentação (fabricante e nome comercial). As doses entram no estoque físico,
        mas ficam bloqueadas até alguém completar o cadastro.
      </p>
      <LinesError name="pendingLines" />
      {fields.map((field, i) => (
        <fieldset key={field.id} className="min-w-0 space-y-3 rounded-lg border p-4">
          <legend>Linha pendente {i + 1}</legend>
          <Field name={`pendingLines.${i}.vaccineId`} label="Vacina" options={optionsFor(vaccines)} />
          <Field
            name={`pendingLines.${i}.sourceDescription`}
            label="Descrição na planilha"
            help="Ex.: Hepatite A adulto"
          />
          <Field name={`pendingLines.${i}.legacyCode`} label="Código no sistema antigo (opcional)" />
          <Field name={`pendingLines.${i}.lotNumber`} label="Lote (opcional)" format={C.normalizeLotNumber} />
          <Field name={`pendingLines.${i}.expiresOn`} label="Validade (opcional, aaaa-mm-dd ou mês/ano)" />
          <Field name={`pendingLines.${i}.doses`} label="Quantidade de doses" type="number" />
          <Field name={`pendingLines.${i}.unitCostPerDose`} label="Custo por dose (opcional)" type="money" />
          <Button type="button" variant="ghost" onClick={() => remove(i)}>
            Remover linha pendente {i + 1}
          </Button>
        </fieldset>
      ))}
      <Button
        type="button"
        variant="outline"
        disabled={fields.length >= 200}
        onClick={() =>
          append({
            vaccineId: "",
            sourceDescription: "",
            legacyCode: "",
            lotNumber: "",
            expiresOn: "",
            doses: 1,
            unitCostPerDose: "",
          })
        }
      >
        Adicionar linha pendente
      </Button>
    </section>
  );
}
