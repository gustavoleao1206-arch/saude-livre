"use client";
import { useId } from "react";
import { useController, useFormContext } from "react-hook-form";
import * as C from "@sl/contracts";
import { Combobox } from "@/components/ui/combobox";

const immunobiologicals = C.RNDS_IMMUNOBIOLOGICALS.filter((item) => !item.inactive);
const options = (items: readonly { code: string; abbreviation: string; name: string }[]) => [
  { value: "", label: "Sem código" },
  ...items.map((item) => ({ value: item.code, label: `${item.code} — ${item.abbreviation} — ${item.name}` })),
];
export function RndsCodeField({
  name,
  label,
  help,
}: {
  name: "sipniCode" | "rndsManufacturerCode";
  label: string;
  help?: string;
}) {
  const { control, formState } = useFormContext();
  const { field, fieldState } = useController({ control, name });
  const id = useId();
  return (
    <fieldset
      className="min-w-0 space-y-2 [&_button[role=combobox]]:h-auto [&_button[role=combobox]]:min-h-10 [&_button[role=combobox]]:whitespace-normal [&_button[role=combobox]]:text-left"
      aria-describedby={`${id}-help${fieldState.error ? ` ${id}-error` : ""}`}
    >
      <legend className="text-sm font-medium">{label} (opcional)</legend>
      <Combobox
        label={label}
        value={field.value ?? ""}
        disabled={formState.isSubmitting}
        options={options(name === "sipniCode" ? immunobiologicals : C.RNDS_MANUFACTURERS)}
        onChange={(value) => {
          field.onChange(value || null);
          field.onBlur();
        }}
      />
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        {help ?? "Selecione o código usado no envio à RNDS."}
      </p>
      {fieldState.error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {fieldState.error.message}
        </p>
      )}
    </fieldset>
  );
}
export function RndsCodes({ row, vaccines }: { row: C.Vaccine | C.VaccineProduct; vaccines: C.Vaccine[] }) {
  const product = "tradeName" in row;
  const inherited = product ? vaccines.find((v) => v.id === row.vaccineId)?.sipniCode : null;
  const code = row.sipniCode ?? inherited;
  const manufacturer = product ? C.RNDS_MANUFACTURERS.find((m) => m.code === row.rndsManufacturerCode) : undefined;
  return (
    <div className="space-y-1 break-words text-sm text-muted-foreground">
      <p>{code ? `SI-PNI: ${code}${!row.sipniCode && inherited ? " (da vacina)" : ""}` : "Sem código do SI-PNI"}</p>
      {product && (
        <p>
          {row.rndsManufacturerCode
            ? `Fabricante na RNDS: ${row.rndsManufacturerCode}${manufacturer ? ` — ${manufacturer.name}` : ""}`
            : "Sem fabricante na RNDS"}
        </p>
      )}
      {(!code || (product && !row.rndsManufacturerCode)) && <p>O envio aguarda os códigos necessários.</p>}
    </div>
  );
}
