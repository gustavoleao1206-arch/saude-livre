"use client";
import { useCallback, useState } from "react";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import Link from "next/link";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { Field, GroupError, useCommerce, useLoad, allPages, LoadState } from "@/features/sales/shared";
import { PackagesPage, usePackages } from "./shared";
const fields = z.object({
  name: z.string(),
  description: z
    .string()
    .nullable()
    .transform((v) => v || null),
  ageFromMonths: z.number().nullable(),
  ageToMonths: z.number().nullable(),
});
const items = z.array(
  z
    .object({ vaccineId: z.string(), doses: z.number(), intervalDays: z.number().nullable() })
    .transform((v) => ({ ...v, intervalDays: v.doses > 1 ? v.intervalDays : null })),
);
export function PackageEditor({
  initial,
  compositionOnly = false,
  onDone,
  onReload,
}: {
  initial?: C.VaccinePackageDetail;
  compositionOnly?: boolean;
  onDone: (p: C.VaccinePackageDetail) => void;
  onReload?: () => void;
}) {
  const api = usePackages();
  const { catalog } = useCommerce();
  const vaccines = useLoad(
    useCallback(() => allPages((cursor) => catalog.listVaccines({ status: "active", cursor, limit: 100 })), [catalog]),
  );
  const schema = compositionOnly
    ? z
        .object({ items })
        .transform((v) => ({ ...v, version: initial!.version }))
        .transform(contractInput(C.VaccinePackageVersionCreateRequestSchema))
    : initial
      ? fields
          .transform((v) => ({ ...v, version: initial.version }))
          .transform(contractInput(C.VaccinePackageUpdateRequestSchema))
      : fields.extend({ items }).transform(contractInput(C.VaccinePackageCreateRequestSchema));
  return (
    <>
      <LoadState state={vaccines} />
      {vaccines.data && (
        <SupplyForm
          key={initial?.version ?? "new"}
          schema={schema}
          onReload={onReload}
          defaults={{
            name: initial?.name ?? "",
            description: initial?.description ?? "",
            ageFromMonths: initial?.ageFromMonths ?? null,
            ageToMonths: initial?.ageToMonths ?? null,
            items: initial?.current.items.map((i) => ({
              vaccineId: i.vaccineId,
              doses: i.doses,
              intervalDays: i.intervalDays,
            })) ?? [{ vaccineId: "", doses: 1, intervalDays: null }],
          }}
          label={compositionOnly ? "Salvar nova composição" : "Salvar pacote"}
          onSave={async (v) => {
            const result = compositionOnly
              ? await api.createVersion(initial!.id, C.VaccinePackageVersionCreateRequestSchema.parse(v))
              : initial
                ? await api.update(initial.id, C.VaccinePackageUpdateRequestSchema.parse(v))
                : await api.create(C.VaccinePackageCreateRequestSchema.parse(v));
            onDone(result);
          }}
        >
          {!compositionOnly && (
            <>
              <Field name="name" label="Nome do pacote" />
              <Field name="description" label="Descrição" type="textarea" />
              <div className="grid gap-3 sm:grid-cols-2">
                <Field name="ageFromMonths" label="Idade inicial (meses)" type="number" />
                <Field name="ageToMonths" label="Idade final (meses)" type="number" />
              </div>
              <AgeHelp />
            </>
          )}
          {(!initial || compositionOnly) && <CompositionFields vaccines={vaccines.data} />}
        </SupplyForm>
      )}
    </>
  );
}
function AgeHelp() {
  const { control } = useFormContext();
  const values = useWatch({ control, name: ["ageFromMonths", "ageToMonths"] });
  const years = (v: number | null) => (v === null ? "sem limite" : `${Math.floor(v / 12)} anos e ${v % 12} meses`);
  return (
    <p className="text-sm text-muted-foreground" aria-live="polite">
      Os dois limites são opcionais. De {years(values[0])} até {years(values[1])}. 12 meses = 1 ano.
    </p>
  );
}
function CompositionFields({ vaccines }: { vaccines: C.Vaccine[] }) {
  const { control } = useFormContext();
  const { fields, append, remove, move } = useFieldArray({ control, name: "items" });
  return (
    <section className="space-y-4">
      <h2 className="font-semibold">Composição e ordem de aplicação</h2>
      <p>Somente vacinas ativas com linha do cartão. Use as doses para repetir uma vacina.</p>
      {fields.map((f, i) => (
        <fieldset key={f.id} className="min-w-0 space-y-3 rounded-lg border p-4">
          <legend>Vacina {i + 1}</legend>
          <Field
            name={`items.${i}.vaccineId`}
            label={`Vacina ${i + 1}`}
            options={Object.fromEntries(
              vaccines
                .filter((v) => v.cardGroup)
                .map((v) => [v.id, `${v.name} · ${C.VACCINE_CARD_GROUP_LABELS[v.cardGroup!]}`]),
            )}
          />
          <DoseFields index={i} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={i === 0} onClick={() => move(i, i - 1)}>
              Subir vacina {i + 1}
            </Button>
            <Button type="button" variant="outline" disabled={i === fields.length - 1} onClick={() => move(i, i + 1)}>
              Descer vacina {i + 1}
            </Button>
            <Button type="button" variant="outline" disabled={fields.length === 1} onClick={() => remove(i)}>
              Remover vacina {i + 1}
            </Button>
          </div>
        </fieldset>
      ))}
      <GroupError name="items" />
      <Button
        type="button"
        variant="outline"
        disabled={fields.length >= C.PACKAGE_ITEMS_MAX}
        onClick={() => append({ vaccineId: "", doses: 1, intervalDays: null })}
      >
        Adicionar vacina
      </Button>
      <p>
        Até {C.PACKAGE_ITEMS_MAX} vacinas; até {C.PACKAGE_DOSES_MAX} doses por vacina.
      </p>
    </section>
  );
}
function DoseFields({ index }: { index: number }) {
  const { control } = useFormContext();
  const doses = useWatch({ control, name: `items.${index}.doses` });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field name={`items.${index}.doses`} label={`Número de doses da vacina ${index + 1}`} type="number" />
      {doses > 1 && (
        <Field
          name={`items.${index}.intervalDays`}
          label={`Intervalo sugerido em dias da vacina ${index + 1}`}
          type="number"
          help="Opcional. As doses não vencem."
        />
      )}
    </div>
  );
}
export function NewPackagePage() {
  const [saved, setSaved] = useState<C.VaccinePackageDetail>();
  return (
    <PackagesPage title="Novo pacote" manage>
      {saved ? (
        <div role="status">
          Pacote criado.{" "}
          <Link className="underline" href={`/pacotes/${saved.id}`}>
            Abrir {saved.name}
          </Link>
        </div>
      ) : (
        <PackageEditor onDone={setSaved} />
      )}
    </PackagesPage>
  );
}
