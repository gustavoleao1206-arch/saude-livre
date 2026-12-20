"use client";
import * as C from "@sl/contracts";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { brazilianMoneySchema, moneyInput, parseBrazilianMoney } from "@/features/purchases/money";
import { Field, Notice, selectClass } from "@/features/purchases/shared";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { formatDate } from "@/lib/format";
import { KIND_OPTIONS, lifeText } from "./asset-shared";
import { useAccounting } from "./shared";

/*
 * O cadastro do bem (ADR-0058): o mesmo formulário na compra do Contas a pagar, no bem que já era da empresa e na correção. O
 * tipo sugere o uso e a vida útil, e o equipamento da cadeia de frio traz a marca, o modelo e o número de série.
 */

const text = z.string();
const DetailsSchema = z.object({
  name: text,
  kind: text,
  use: text,
  cost: brazilianMoneySchema(),
  acquiredOn: text,
  inServiceOn: text,
  lifeMonths: z.number().nullable(),
  firstUsedOn: text,
  manufacturer: text,
  model: text,
  serialNumber: text,
  equipmentId: text,
  note: text,
});
const details = (v: z.output<typeof DetailsSchema>) => ({
  ...v,
  kind: v.kind || undefined,
  use: v.use || undefined,
  lifeMonths: v.lifeMonths ?? undefined,
  inServiceOn: v.inServiceOn || null,
  firstUsedOn: v.firstUsedOn || null,
  equipmentId: v.equipmentId || null,
});
const createSchema = (origin: { source: C.FixedAssetSource; titleId: string | null }) =>
  DetailsSchema.extend({ unitId: text })
    .transform((v) => ({ ...details(v), unitId: v.unitId, ...origin }))
    .transform(contractInput(C.FixedAssetCreateRequestSchema));
const updateSchema = (version: number) =>
  DetailsSchema.transform((v) => ({ ...details(v), version })).transform(
    contractInput(C.FixedAssetUpdateRequestSchema),
  );
const EMPTY = {
  unitId: "",
  name: "",
  kind: "",
  use: "",
  cost: "",
  acquiredOn: "",
  inServiceOn: "",
  lifeMonths: null as number | null,
  firstUsedOn: "",
  manufacturer: "",
  model: "",
  serialNumber: "",
  equipmentId: "",
  note: "",
};
type Equipment = C.FixedAssetOptions["equipments"][number];

export function AssetCreateForm({
  purchase,
  startMonth,
  equipments,
  onSaved,
}: {
  /** A compra do Contas a pagar; sem ela, o bem já era da empresa. */
  purchase?: C.FixedAssetPurchase;
  /** O início do Contábil: antes dele, o bem já era da empresa. */
  startMonth: string;
  equipments: readonly Equipment[];
  onSaved: (asset: C.FixedAsset) => void;
}) {
  const { api, session } = useAccounting();
  const units = purchase ? session.units.filter((u) => u.legalEntityId === purchase.legalEntityId) : session.units;
  return (
    <SupplyForm
      schema={createSchema(
        purchase ? { source: "purchase", titleId: purchase.titleId } : { source: "prior", titleId: null },
      )}
      defaults={{
        ...EMPTY,
        unitId: purchase?.unit.id ?? (units.length === 1 ? units[0]!.id : ""),
        cost: purchase ? moneyInput(purchase.missing) : "",
        acquiredOn: purchase?.issuedOn ?? "",
      }}
      label="Cadastrar o bem"
      onSave={async (input) => onSaved(await api.createFixedAsset(input))}
    >
      <Field
        name="unitId"
        label="Unidade"
        options={Object.fromEntries(units.map((u) => [u.id, u.name]))}
        help={
          purchase
            ? "A compra é deste CNPJ. Se o bem foi para outra unidade, registre a mudança depois do cadastro."
            : "Onde o bem estava quando passou a ser da empresa."
        }
        required
      />
      <DetailFields equipments={equipments} priorTo={purchase ? undefined : startMonth} />
    </SupplyForm>
  );
}

export function AssetEditForm({
  asset,
  equipments,
  onSaved,
  onReload,
}: {
  asset: C.FixedAsset;
  equipments: readonly Equipment[];
  onSaved: (asset: C.FixedAsset) => void;
  onReload: () => void;
}) {
  const { api } = useAccounting();
  const mine = asset.equipment;
  return (
    <SupplyForm
      schema={updateSchema(asset.version)}
      defaults={{
        ...EMPTY,
        name: asset.name,
        kind: asset.kind,
        use: asset.use,
        cost: moneyInput(asset.cost),
        acquiredOn: asset.acquiredOn,
        inServiceOn: asset.inServiceOn ?? "",
        lifeMonths: asset.lifeMonths,
        firstUsedOn: asset.firstUsedOn ?? "",
        manufacturer: asset.manufacturer ?? "",
        model: asset.model ?? "",
        serialNumber: asset.serialNumber ?? "",
        equipmentId: mine?.id ?? "",
        note: asset.note ?? "",
      }}
      label="Salvar a correção"
      preventUnchanged
      onReload={onReload}
      onSave={async (input) => onSaved(await api.updateFixedAsset(asset.id, input))}
    >
      <Notice>
        A correção vale desde o início do bem. O que mudar num mês já fechado entra como diferença no primeiro mês
        aberto.
      </Notice>
      <DetailFields equipments={equipments} linked={mine ? { id: mine.id, name: mine.name } : undefined} />
    </SupplyForm>
  );
}

function DetailFields({
  equipments,
  linked,
  priorTo,
}: {
  equipments: readonly Equipment[];
  linked?: { id: string; name: string };
  priorTo?: string;
}) {
  const form = useFormContext();
  const fill = (name: string, value: unknown) => form.setValue(name, value, { shouldDirty: true });
  const onKind = (kind: string) => {
    const rule = C.FIXED_ASSET_KINDS.find((k) => k.key === kind);
    if (!rule) return;
    fill("use", rule.use);
    fill("lifeMonths", rule.lifeMonths);
  };
  const onEquipment = (id: string) => {
    const equipment = equipments.find((e) => e.id === id);
    if (!equipment) return;
    // Só completa o que está vazio: o que a pessoa já escreveu fica.
    for (const [name, value] of Object.entries({
      name: equipment.name,
      manufacturer: equipment.manufacturer,
      model: equipment.model,
      serialNumber: equipment.serialNumber,
    }))
      if (value && !form.getValues(name)) fill(name, value);
    if (!form.getValues("kind")) {
      fill("kind", "cold_chain");
      onKind("cold_chain");
    }
  };
  const choices = [...(linked ? [linked] : []), ...equipments];
  return (
    <>
      {!!choices.length && (
        <Pick
          name="equipmentId"
          label="Equipamento da cadeia de frio"
          help="Opcional. Liga o bem ao equipamento que já tem a temperatura controlada no Estoque."
          empty="Nenhum"
          options={Object.fromEntries(choices.map((e) => [e.id, e.name]))}
          onPick={onEquipment}
        />
      )}
      <Field name="name" label="Nome do bem" help="Por exemplo: Câmara fria da sala de vacina." required />
      <div className="grid gap-5 sm:grid-cols-2">
        <Pick name="kind" label="Tipo" empty="Selecione" options={KIND_OPTIONS} onPick={onKind} required />
        <Field
          name="use"
          label="Uso"
          options={C.FIXED_ASSET_USE_LABELS}
          help="Na vacinação, a depreciação é custo. No administrativo, é despesa."
          required
        />
        <Field name="cost" label="Custo" type="money" required />
        <Field name="acquiredOn" label="Data da compra" type="date" required />
        <Field
          name="inServiceOn"
          label="Início do uso"
          type="date"
          help="A depreciação começa neste mês. Deixe em branco enquanto o bem não estiver em uso."
        />
        <Field name="firstUsedOn" label="Primeiro uso" type="date" help="Só para o bem comprado usado." />
        <Field name="lifeMonths" label="Vida útil, em meses" type="number" required />
      </div>
      <Advice priorTo={priorTo} />
      <div className="grid gap-5 sm:grid-cols-3">
        <Field name="manufacturer" label="Marca" />
        <Field name="model" label="Modelo" />
        <Field name="serialNumber" label="Número de série" />
      </div>
      <Field name="note" label="Observação" type="textarea" />
    </>
  );
}

/** A vida útil admitida pela Receita e os avisos do cadastro. Nada aqui impede de salvar. */
function Advice({ priorTo }: { priorTo?: string }) {
  const form = useFormContext();
  const [kind, cost, lifeMonths, acquiredOn, firstUsedOn] = useWatch({
    control: form.control,
    name: ["kind", "cost", "lifeMonths", "acquiredOn", "firstUsedOn"],
  }) as [string, string, number | null, string, string];
  if (!kind) return null;
  const type = kind as C.FixedAssetKind;
  const admitted = C.suggestedLifeMonths(type, firstUsedOn && acquiredOn ? { firstUsedOn, acquiredOn } : null);
  let value: string | undefined;
  try {
    value = parseBrazilianMoney(cost);
  } catch {
    value = undefined;
  }
  const notices =
    value && lifeMonths && lifeMonths > 0
      ? C.fixedAssetNotices({
          kind: type,
          cost: value,
          lifeMonths,
          acquiredOn,
          firstUsedOn: acquiredOn && firstUsedOn ? firstUsedOn : null,
          priorTo,
        })
      : [];
  return (
    <div className="space-y-3 text-sm" aria-live="polite">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p>
          {admitted
            ? `Vida útil admitida pela Receita: ${lifeText(admitted)}${firstUsedOn && acquiredOn ? `, contado o uso desde ${formatDate(firstUsedOn)}` : ""}.`
            : "Este tipo não tem vida útil de referência: confirme o prazo com o contador."}
        </p>
        {admitted && lifeMonths !== admitted && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11"
            onClick={() => form.setValue("lifeMonths", admitted, { shouldDirty: true })}
          >
            Usar {admitted} meses
          </Button>
        )}
      </div>
      {notices.map((notice) => (
        <Notice key={notice}>{notice}</Notice>
      ))}
    </div>
  );
}

/** A escolha que preenche outros campos. */
function Pick({
  name,
  label,
  help,
  empty,
  options,
  onPick,
  required,
}: {
  name: string;
  label: string;
  help?: string;
  empty: string;
  options: Record<string, string>;
  onPick: (value: string) => void;
  required?: boolean;
}) {
  const form = useFormContext();
  return (
    <FormField control={form.control} name={name} label={label} help={help}>
      {(field, a11y) => (
        <select
          {...field}
          {...a11y}
          value={String(field.value ?? "")}
          className={selectClass}
          aria-required={required}
          onChange={(event) => {
            field.onChange(event.target.value);
            onPick(event.target.value);
          }}
        >
          <option value="">{empty}</option>
          {Object.entries(options).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}
