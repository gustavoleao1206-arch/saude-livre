"use client";
import { useState } from "react";
import type * as C from "@sl/contracts";
import { useFormContext, useWatch } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { SupplyError, useLoad } from "@/features/purchases/shared";

export interface NoteField {
  /** Campo do formulário. */
  readonly name: string;
  /** Valor no formato do campo; nulo quando a nota não traz. */
  readonly value: string | null;
  /** Como o dado aparece na frase, depois do número da nota. */
  readonly text: string;
}
type Note = NonNullable<C.ItemNoteHint["hint"] | C.SupplierNoteHint["hint"]>;

const plain = (value: unknown) => String(value ?? "").replace(/[\s./-]/g, "");

/**
 * (ADR-0054 §10) O que a última nota em XML traz para o cadastro. Nada é gravado sozinho: o botão só preenche o
 * formulário, e o que a nota não informa fica como está.
 */
export function NoteHint<H extends Note>({
  load,
  fields,
}: {
  /** Estável (`useCallback`). */
  load: () => Promise<{ hint: H | null }>;
  fields: (hint: H) => NoteField[];
}) {
  const form = useFormContext();
  const values = useWatch({ control: form.control });
  const result = useLoad(load);
  const [used, setUsed] = useState(false);
  if (result.error) return <SupplyError error={result.error} reload={result.reload} />;
  const hint = result.data?.hint;
  if (!hint) return null;
  const found = fields(hint).filter((f) => f.value !== null);
  if (!found.length) return null;
  const same = found.every((f) => plain(values[f.name]) === plain(f.value));
  return (
    <div className="space-y-3 rounded-lg border bg-muted/40 p-4 text-sm">
      <p>
        Nota nº {hint.noteNumber}, de {formatDate(hint.issuedOn)} ({hint.issuerName}):{" "}
        {found.map((f) => f.text).join(", ")}.
      </p>
      {!same && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            for (const f of found) form.setValue(f.name, f.value, { shouldDirty: true });
            form.clearErrors(found.map((f) => f.name));
            setUsed(true);
          }}
        >
          Usar os dados da nota
        </Button>
      )}
      <p role="status">{used && same ? "Campos preenchidos. Confira e salve." : ""}</p>
    </div>
  );
}
