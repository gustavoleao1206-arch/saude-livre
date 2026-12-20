"use client";
import { useCallback, useState } from "react";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { Field, GroupError, useCommerce, useLoad, allPages, LoadState } from "@/features/sales/shared";
import { CatalogReturn, catalogArrival } from "@/features/catalog/workspace/arrival";
import { PackagesPage, usePackages } from "./shared";
const conditions = { usageMonths: z.number().nullable(), unitIds: z.array(z.string()) };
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
  vaccineId,
  onDone,
  onReload,
}: {
  /** (ADR-0060) A vacina do atalho do catálogo, num pacote novo. */
  vaccineId?: string;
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
        .object({ items, ...conditions })
        .transform((v) => ({ ...v, version: initial!.version }))
        .transform(contractInput(C.VaccinePackageVersionCreateRequestSchema))
    : initial
      ? fields
          .transform((v) => ({ ...v, version: initial.version }))
          .transform(contractInput(C.VaccinePackageUpdateRequestSchema))
      : fields.extend({ items, ...conditions }).transform(contractInput(C.VaccinePackageCreateRequestSchema));
  return (
    <>
      <LoadState state={vaccines} />
      {vaccines.data && (
        <SupplyForm
          key={initial?.version ?? "new"}
          schema={schema}
          onReload={onReload}
          defaults={{
            usageMonths: initial?.current.usageMonths ?? null,
            unitIds: initial?.current.units.map((u) => u.id) ?? [],
            name: initial?.name ?? "",
            description: initial?.description ?? "",
            ageFromMonths: initial?.ageFromMonths ?? null,
            ageToMonths: initial?.ageToMonths ?? null,
            items: initial?.current.items.map((i) => ({
              vaccineId: i.vaccineId,
              doses: i.doses,
              intervalDays: i.intervalDays,
            })) ?? [
              {
                vaccineId: vaccines.data.some((v) => v.id === vaccineId && v.cardGroup) ? vaccineId! : "",
                doses: 1,
                intervalDays: null,
              },
            ],
          }}
          label={compositionOnly ? "Salvar nova versão" : "Salvar pacote"}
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
          {(!initial || compositionOnly) && (
            <>
              <ConditionsFields />
              <CompositionFields vaccines={vaccines.data} />
            </>
          )}
        </SupplyForm>
      )}
    </>
  );
}
function ConditionsFields() {
  const { session } = useCommerce();
  const { control, setValue } = useFormContext();
  const months = useWatch({ control, name: "usageMonths" });
  const selected: string[] = useWatch({ control, name: "unitIds" }) ?? [];
  return (
    <fieldset className="min-w-0 space-y-3 rounded-lg border p-4">
      <legend>Condições comerciais</legend>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={months === null}
          onChange={(e) => setValue("usageMonths", e.target.checked ? null : 12, { shouldValidate: true })}
        />
        Sem prazo
      </label>
      {months !== null && (
        <Field
          name="usageMonths"
          label="Prazo de uso (meses)"
          type="number"
          help={`De 1 a ${C.PACKAGE_USAGE_MAX_MONTHS} meses.`}
        />
      )}
      <p>
        Conta a partir da confirmação da venda. Vencido, a dose não é aplicada nem agendada, e o valor volta pelo
        cancelamento.
      </p>
      <fieldset className="min-w-0 space-y-2">
        <legend>Unidades autorizadas além da unidade da venda</legend>
        <p>Vale para as unidades do mesmo CNPJ da venda.</p>
        {session.units.map((u) => (
          <div key={u.id}>
            <label className="flex min-h-10 items-center gap-2">
              <input
                type="checkbox"
                checked={selected.includes(u.id)}
                disabled={!selected.includes(u.id) && selected.length >= C.PACKAGE_UNITS_MAX}
                onChange={(e) =>
                  setValue("unitIds", e.target.checked ? [...selected, u.id] : selected.filter((id) => id !== u.id), {
                    shouldValidate: true,
                  })
                }
              />
              {u.name}
            </label>
            <GroupError name={`unitIds.${selected.indexOf(u.id)}`} />
          </div>
        ))}
        <GroupError name="unitIds" />
      </fieldset>
    </fieldset>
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
          help="Opcional. O prazo de uso é definido nas condições comerciais."
        />
      )}
    </div>
  );
}
import { usePackageWorkspace } from "./rollout";
import { PlanWizard } from "./plan-wizard";
export function NewPackagePage() {
  return usePackageWorkspace() ? <PlanWizard /> : <ClassicNewPackage />;
}
function ClassicNewPackage() {
  const [saved, setSaved] = useState<C.VaccinePackageDetail>();
  const { session } = useCommerce();
  const arrival = catalogArrival(useSearchParams(), session);
  return (
    <PackagesPage title="Novo pacote" manage>
      <CatalogReturn arrival={arrival} />
      {saved ? (
        <div role="status">
          Pacote criado.{" "}
          <Link className="underline" href={`/pacotes/${saved.id}`}>
            Abrir {saved.name}
          </Link>
        </div>
      ) : (
        <PackageEditor vaccineId={arrival?.vaccineId} onDone={setSaved} />
      )}
    </PackagesPage>
  );
}
