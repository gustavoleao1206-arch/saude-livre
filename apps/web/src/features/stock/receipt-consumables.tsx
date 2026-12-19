"use client";
import { useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { ConsumableForm } from "@/features/catalog/consumables";
import { Button } from "@/components/ui/button";
import { blankCosts, costLabels, costsSchema, SourceLine } from "./receipt-review";
import { Check, Field, formatMoney, Modal, moneyInput, optionsFor, SupplyBadge, useStock } from "./shared";

const count = (error: string) => z.number({ error });

/** (ADR-0054 §11) Um insumo da nota no formulário. O valor da linha é o da nota inteira, com a parte recusada. */
export const consumableLineSchema = z
  .object({
    consumableId: z.string(),
    invoiceItemNumber: z.number().nullable().default(null),
    supplierCode: z.string().nullable().default(null),
    gtin: z.string().nullable().default(null),
    ncm: z.string().nullable().default(null),
    cfop: z.string().nullable().default(null),
    quantity: count("Informe a quantidade"),
    unitsPerPackage: count("Informe quantas vêm em cada uma"),
    isBonus: z.boolean(),
    costs: costsSchema,
    refused: z.boolean(),
    refusedQuantity: z.number().nullable(),
    refusalReason: z
      .union([C.StockRefusalReasonSchema, z.literal("")])
      .nullable()
      .transform((v) => v || null),
    refusalNote: z.string().nullable(),
    lotNumber: z.string().nullable(),
    expiresOn: z
      .string()
      .nullable()
      .transform((v) => (v && C.expiryFromMonthYear(v)) ?? v),
  })
  .superRefine((line, ctx) => {
    if (line.refused && !line.refusedQuantity)
      ctx.addIssue({ code: "custom", path: ["refusedQuantity"], message: "Informe a quantidade recusada" });
  })
  .transform(({ refused, ...line }) => ({
    ...line,
    refusedQuantity: refused ? (line.refusedQuantity ?? 0) : 0,
    refusalReason: refused ? line.refusalReason : null,
    refusalNote: refused ? line.refusalNote : null,
  }));
export type ConsumableLine = z.input<typeof consumableLineSchema> & {
  _sourceNumber?: number;
  _match?: C.StockReceiptMatch["items"][number];
  _matchSupplierId?: string;
};

export const blankConsumable: ConsumableLine = {
  consumableId: "",
  invoiceItemNumber: null,
  supplierCode: null,
  gtin: null,
  ncm: null,
  cfop: null,
  quantity: 1,
  unitsPerPackage: 1,
  isBonus: false,
  costs: blankCosts,
  refused: false,
  refusedQuantity: null,
  refusalReason: "",
  refusalNote: "",
  lotNumber: "",
  expiresOn: "",
};

/** "UN" e "PAR" já contam a unidade de controle; caixa e pacote pedem o fator. */
const single = /^(UN|UND|UNI|UNID|UNIDADE|PC|PÇ|PECA|PEÇA|PAR|PR)$/i;

/** O item da nota como insumo, com o que o XML, o PDF ou a foto trouxe. */
export function consumableFromDraft(item: C.NfeDraft["items"][number], fromXml: boolean): ConsumableLine {
  const lot = item.lots.length === 1 ? item.lots[0] : undefined;
  return {
    ...blankConsumable,
    _sourceNumber: item.itemNumber,
    invoiceItemNumber: fromXml ? item.itemNumber : null,
    supplierCode: item.supplierCode ?? null,
    gtin: item.gtin,
    ncm: item.ncm ?? null,
    cfop: item.cfop ?? null,
    quantity: (item.quantity ? Number(item.quantity) : null) as number,
    unitsPerPackage: (single.test(item.commercialUnitText.trim()) ? 1 : null) as number,
    costs: draftCosts(item),
    lotNumber: lot?.lotNumber ?? "",
    expiresOn: lot?.expiresOn ?? "",
  };
}
export const draftCosts = (item: C.NfeDraft["items"][number]) =>
  Object.fromEntries(
    Object.keys(costLabels).map((k) => [
      k,
      moneyInput(k === "product" ? item.productValue : item[k as Exclude<keyof C.AcquisitionCostParts, "product">]),
    ]),
  ) as ConsumableLine["costs"];

export function ConsumableFields({
  index: i,
  consumables,
  source,
  onCreated,
}: {
  index: number;
  consumables: C.Consumable[];
  source?: C.NfeDraft["items"][number];
  onCreated: (consumable: C.Consumable) => void;
}) {
  const { control, setValue } = useFormContext();
  const { session, can } = useStock();
  const [creating, setCreating] = useState(false);
  const name = `consumables.${i}`;
  const line = useWatch({ control, name }) as ConsumableLine;
  const item = consumables.find((c) => c.id === line.consumableId);
  const manage = session.networkPermissions.includes("stock.catalog.manage");
  const total = line.quantity * line.unitsPerPackage;
  const counted = Number.isSafeInteger(total) && total > 0;
  const refused = line.refused ? (line.refusedQuantity ?? 0) : 0;
  const parts = costsSchema.safeParse(line.costs);
  const cents = !parts.success ? null : line.isBonus ? 0n : C.acquisitionCostCents(parts.data);
  const split =
    counted && refused >= 0 && refused <= total && cents !== null && cents >= 0n
      ? C.consumableReceiptSplit({ ...line, refusedQuantity: refused }, cents)
      : null;
  const unitCost =
    split && split.accepted > 0 && C.ticksToUnitPrice(C.costPerDoseTicks(split.acceptedCents, split.accepted));
  const learned = item && line._match?.consumable?.id === item.id ? line._match.matchedBy : null;
  return (
    <>
      {source && <SourceLine source={source} />}
      <Field name={`${name}.consumableId`} label="Insumo" options={optionsFor(consumables)} required />
      {learned && <SupplyBadge>Identificado por: {C.STOCK_MATCH_METHOD_LABELS[learned]}</SupplyBadge>}
      {!item &&
        (manage ? (
          <Button type="button" variant="outline" onClick={() => setCreating(true)}>
            Cadastrar insumo novo
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">
            O insumo não está na lista? Peça o cadastro a quem gere o catálogo da rede.
          </p>
        ))}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field name={`${name}.quantity`} label="Quantidade na nota" type="number" required />
        <Field
          name={`${name}.unitsPerPackage`}
          label="Quantas vêm em cada uma"
          type="number"
          help={`Caixa com 100: informe 100. Use 1 quando a nota já conta ${item ? unitWord(item.unit) : "a unidade de controle"}.`}
          required
        />
      </div>
      <p aria-live="polite" className="font-medium">
        {item && counted
          ? `Entram no estoque: ${C.consumableQuantityText(Math.max(0, total - refused), item.unit)}`
          : "Entram no estoque: a conferir"}
      </p>
      <Check name={`${name}.isBonus`} label="Bonificação ou doação (custo zero)" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Object.entries(costLabels).map(([key, label]) => (
          <Field key={key} name={`${name}.costs.${key}`} label={label} type="money" />
        ))}
      </div>
      {can("stock.costs.read") && split && (
        <p>
          Custo do que entra: {formatMoney(C.centsToMoney(split.acceptedCents))}
          {unitCost && C.UnitPriceValueSchema.safeParse(unitCost).success && ` · Cada: ${formatMoney(unitCost, 4)}`}
        </p>
      )}
      <Check name={`${name}.refused`} label="Parte deste insumo foi recusada na porta" />
      {line.refused && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            name={`${name}.refusedQuantity`}
            label="Quantidade recusada"
            type="number"
            help={
              item ? `Em ${unitWord(item.unit)}. O custo cai na mesma proporção.` : "O custo cai na mesma proporção."
            }
            required
          />
          <Field
            name={`${name}.refusalReason`}
            label="Motivo da recusa"
            options={C.STOCK_REFUSAL_REASON_LABELS}
            required
          />
          <Field name={`${name}.refusalNote`} label="Descrição da recusa (opcional)" type="textarea" />
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          name={`${name}.lotNumber`}
          label="Lote (opcional)"
          format={C.normalizeLotNumber}
          help="Fica na nota para consulta. O saldo do insumo não é separado por lote."
        />
        <Field name={`${name}.expiresOn`} label="Validade (opcional)" help="aaaa-mm-dd ou mês/ano (ex.: 12/2027)." />
      </div>
      {creating && (
        <Modal title="Novo insumo" onClose={() => setCreating(false)}>
          {/* O React leva o envio da janela até o formulário da nota: sem isto, cadastrar o insumo confirmaria a entrada. */}
          <div onSubmit={(event) => event.stopPropagation()}>
            <ConsumableForm
              defaults={
                source && {
                  name: source.description.slice(0, 120),
                  gtin: source.gtin ?? "",
                  ncm: source.ncm ?? "",
                }
              }
              onSaved={(saved) => {
                onCreated(saved);
                setValue(`${name}.consumableId`, saved.id, { shouldDirty: true });
                setCreating(false);
              }}
            />
          </div>
        </Modal>
      )}
    </>
  );
}
const unitWord = (unit: C.ConsumableUnit) => C.consumableQuantityText(2, unit).replace(/^2 /, "");
