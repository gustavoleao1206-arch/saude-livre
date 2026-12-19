"use client";
import * as C from "@sl/contracts";
import { Field } from "@/features/purchases/shared";
import { NoteHint, type NoteField } from "./note-hint";

const noteFields = (hint: NonNullable<C.ItemNoteHint["hint"]>): NoteField[] => {
  const [ncm, cest] = [C.formatNcm(hint.ncm), hint.cest && C.formatCest(hint.cest)];
  return [
    { name: "ncm", value: ncm, text: `NCM ${ncm}` },
    { name: "cest", value: cest, text: `CEST ${cest}` },
    { name: "taxClassCode", value: hint.taxClassCode, text: `classificação ${hint.taxClassCode}` },
  ];
};
/** Os valores do cadastro no formato dos campos. */
export const taxDefaults = (item?: { ncm: string | null; cest: string | null; taxClassCode: string | null }) => ({
  ncm: item?.ncm ? C.formatNcm(item.ncm) : "",
  cest: item?.cest ? C.formatCest(item.cest) : "",
  taxClassCode: item?.taxClassCode ?? "",
});
/** O que falta ou já está na ficha, para a lista do catálogo. */
export const taxDetails = (item: { ncm: string | null; cest: string | null; taxClassCode: string | null }) => ({
  NCM: item.ncm ? C.formatNcm(item.ncm) : "Não informado",
  CEST: item.cest ? C.formatCest(item.cest) : "Não informado",
  "Classificação da CBS e do IBS": item.taxClassCode ?? "Não informada",
});

/** (ADR-0054 §10) A classificação fiscal da apresentação e do insumo, com o que a última nota em XML traz. */
export function TaxFields({ loadHint }: { loadHint?: () => Promise<C.ItemNoteHint> }) {
  return (
    <fieldset className="space-y-4 rounded-lg border p-4">
      <legend className="px-2 font-medium">Classificação fiscal</legend>
      {loadHint && <NoteHint load={loadHint} fields={noteFields} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="ncm" label="NCM" help="8 dígitos, como na nota do fornecedor." />
        <Field name="cest" label="CEST" help="7 dígitos. Só para item com substituição tributária." />
        <Field
          name="taxClassCode"
          label="Classificação da CBS e do IBS"
          help="6 dígitos, o campo cClassTrib da nota."
        />
      </div>
    </fieldset>
  );
}
