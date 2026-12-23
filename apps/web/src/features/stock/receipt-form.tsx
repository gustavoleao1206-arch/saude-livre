"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { createCatalogData } from "@/features/catalog/data";
import { Button } from "@/components/ui/button";
import { ReceiptQueue, type ReceiptQueueOutcome } from "./automation/receipt-queue";
import { CodeReader, readLotNumber } from "./scan/code-reader";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import {
  blankConsumable,
  ConsumableFields,
  consumableFromDraft,
  consumableLineSchema,
  draftCosts,
  type ConsumableLine,
} from "./receipt-consumables";
import { blankCosts, costLabels, costsSchema, lotDoses, ReceiptReview, SourceLine } from "./receipt-review";
import {
  StockPage,
  useStock,
  useLoad,
  useDebounced,
  LoadState,
  StockForm,
  Field,
  Check,
  Notice,
  Section,
  allPages,
  optionsFor,
  brazilianMoneySchema,
  moneyInput,
  formatMoney,
  doseLabel,
  Result,
  dateLabel,
  SupplyBadge,
} from "./shared";
const expiry = z.string().transform((v) => C.expiryFromMonthYear(v) ?? v);
export const receiptFormSchema = z
  .object({
    unitId: z.string(),
    supplierId: z.string(),
    invoice: z.object({
      accessKey: z.string(),
      number: z.number(),
      series: z.number(),
      issuedOn: z.string(),
      issuerCnpj: z.string(),
      recipientCnpj: z.string(),
      total: brazilianMoneySchema(),
    }),
    arrivalTemperatureC: z.number().nullable(),
    storageEquipmentId: z
      .string()
      .nullable()
      .transform((v) => v || null),
    withoutOrderReason: z.string(),
    branchReason: z.string().default(""),
    items: z.array(
      z.object({
        productId: z.string(),
        invoiceItemNumber: z.number().nullable().default(null),
        supplierCode: z.string().nullable().default(null),
        gtin: z.string().nullable().default(null),
        ncm: z.string().nullable().default(null),
        cfop: z.string().nullable().default(null),
        orderItemId: z
          .string()
          .nullable()
          .transform((v) => v || null),
        commercialUnit: C.CommercialUnitSchema,
        quantity: z.number(),
        isBonus: z.boolean(),
        costs: costsSchema,
        confirmShortExpiry: z.boolean(),
        // Só a conferência por item (ADR-0070) envia; as outras telas seguem com o padrão do contrato.
        refusal: C.StockReceiptItemRefusalSchema.nullable().optional(),
        rememberSupplierCode: z.boolean().optional(),
        invoiceDescription: z.string().nullable().optional(),
        invoiceUnit: z.string().nullable().optional(),
        lots: z.array(
          z
            .object({
              lotNumber: z.string(),
              expiresOn: expiry,
              manufacturedOn: z.string().nullable(),
              doses: z.number(),
              held: z.boolean().optional(),
              holdReason: z.string().nullable().optional(),
            })
            .superRefine((lot, ctx) => {
              if (
                lot.held &&
                (!lot.holdReason || lot.holdReason.trim().length < 3 || lot.holdReason.trim().length > 300)
              )
                ctx.addIssue({
                  code: "custom",
                  path: ["holdReason"],
                  message: "Informe o motivo da retenção com 3 a 300 caracteres",
                });
            })
            .transform(({ held, holdReason, ...lot }) => ({ ...lot, holdReason: held ? holdReason!.trim() : null })),
        ),
      }),
    ),
    consumables: z.array(consumableLineSchema).default([]),
    refusals: z.array(C.StockReceiptRefusalRequestSchema),
    installments: C.StockReceiptCreateRequestSchema.shape.installments,
    draft: z.object({ id: z.string(), version: z.number() }).nullable().optional(),
  })
  // Sem vacina na nota, a temperatura e o equipamento não se aplicam e os campos não aparecem.
  .transform((v): C.StockReceiptCreateRequest =>
    v.items.length ? v : { ...v, arrivalTemperatureC: null, storageEquipmentId: null },
  )
  .pipe(C.StockReceiptCreateRequestSchema);
const blankLot = { lotNumber: "", expiresOn: "", manufacturedOn: "", doses: 1, held: false, holdReason: "" };
const blankItem = {
  productId: "",
  invoiceItemNumber: null,
  supplierCode: null,
  gtin: null,
  ncm: null,
  cfop: null,
  orderItemId: null,
  commercialUnit: "dose",
  quantity: 1,
  isBonus: false,
  costs: blankCosts,
  lots: [blankLot],
  confirmShortExpiry: false,
};
export function draftFields(
  draft: C.NfeDraft,
  products: C.VaccineProduct[],
  _suggestions: readonly { itemNumber: number; productId: string | null }[] = [],
  fromXml = false,
) {
  // Sugestões pelo nome não autorizam a seleção de uma apresentação.
  void _suggestions;
  return {
    installments: draft.installments ?? [],
    invoice: {
      accessKey: draft.accessKey,
      number: draft.number,
      series: draft.series,
      issuedOn: draft.issuedOn,
      issuerCnpj: draft.issuerCnpj,
      recipientCnpj: draft.recipientCnpj,
      total: moneyInput(draft.total),
    },
    items: draft.items.map((item) => vaccineFromDraft(item, products, fromXml)),
  };
}
function vaccineFromDraft(i: C.NfeDraft["items"][number], products: C.VaccineProduct[], fromXml: boolean) {
  const gtin = C.gtin14(i.gtin);
  const matches = gtin ? products.filter((p) => C.gtin14(p.gtin) === gtin) : [];
  const p = matches.length === 1 ? matches[0] : undefined;
  const commercialUnit: C.CommercialUnit | "" = C.commercialUnitFromText(i.commercialUnitText) ?? "";
  const factor = p && commercialUnit ? C.dosesPerCommercialUnit(commercialUnit, p) : null;
  const doses = (value: string) => (!fromXml && !factor ? Number(value) : lotDoses(value, factor));
  return {
    ...blankItem,
    supplierCode: i.supplierCode ?? null,
    gtin: i.gtin,
    ncm: i.ncm ?? null,
    cfop: i.cfop ?? null,
    _sourceNumber: i.itemNumber,
    // Só o XML numera os itens com certeza: a leitura da foto ou do PDF não liga a entrada aos impostos.
    invoiceItemNumber: fromXml ? i.itemNumber : null,
    productId: p?.id ?? "",
    commercialUnit,
    quantity: i.quantity ? Number(i.quantity) : null,
    costs: draftCosts(i),
    lots: i.lots.length
      ? i.lots.map((l) => ({
          ...blankLot,
          lotNumber: l.lotNumber,
          expiresOn: l.expiresOn,
          manufacturedOn: l.manufacturedOn ?? "",
          doses: doses(l.quantity),
        }))
      : [{ ...blankLot, doses: doses(i.quantity) }],
  };
}
export function ReceiptFormPage() {
  return (
    <StockPage title="Novo recebimento" permission="stock.receive">
      <ReceiptForm />
    </StockPage>
  );
}
function ReceiptForm() {
  const { session, unitId, cold, stock } = useStock(),
    router = useRouter();
  const [queued, setQueued] = useState(false);
  const [matching, setMatching] = useState(false);
  const [outcome, setOutcome] = useState<ReceiptQueueOutcome>();
  const [manualResult, setManualResult] = useState<{ id: string; message: string }>();
  const knownReceipt = useCallback(
    (key: string, id: string) => {
      if (queued) setOutcome((old) => ({ key, id, duplicate: true, attempt: (old?.attempt ?? 0) + 1 }));
      else setManualResult({ id, message: "Esta nota já tem recebimento registrado." });
    },
    [queued],
  );
  const catalog = useMemo(() => createCatalogData(session), [session]);
  const data = useLoad(
    useCallback(
      async () => ({
        products: await allPages((cursor) => catalog.listProducts({ cursor, status: "active" })),
        consumables: await allPages((cursor) => catalog.listConsumables({ cursor, status: "active" })),
        equipment: (await cold.equipments({ unitId, status: "active" })).items,
      }),
      [catalog, cold, unitId],
    ),
  );
  const unit = session.units.find((u) => u.id === unitId)!;
  if (manualResult)
    return (
      <Section title="Recebimento identificado">
        <p role="status">{manualResult.message}</p>
        <Link className="text-link underline" href={`/estoque/recebimentos/${manualResult.id}`}>
          Ver recebimento
        </Link>
        <Button variant="outline" type="button" onClick={() => setManualResult(undefined)}>
          Nova conferência
        </Button>
      </Section>
    );
  return (
    <Section title="Conferência da nota">
      <LoadState state={data} />
      <p role="status" className="text-sm text-muted-foreground">
        {matching ? "Identificando apresentações da nota…" : ""}
      </p>
      {data.data && (
        <StockForm
          schema={receiptFormSchema}
          disabled={matching}
          defaults={{
            unitId,
            supplierId: "",
            invoice: {
              accessKey: "",
              number: null,
              series: 1,
              issuedOn: "",
              issuerCnpj: "",
              recipientCnpj: unit.legalEntityCnpj,
              total: "0,00",
            },
            arrivalTemperatureC: null,
            storageEquipmentId: null,
            withoutOrderReason: "",
            branchReason: "",
            items: [blankItem],
            consumables: [],
            refusals: [],
            installments: [],
          }}
          label="Confirmar recebimento"
          onSave={async (v) => {
            try {
              const errors: { path: string; message: string }[] = [];
              if (v.invoice.recipientCnpj !== unit.legalEntityCnpj)
                errors.push({
                  path: "invoice.recipientCnpj",
                  message: "O destinatário não corresponde à unidade ativa.",
                });
              v.items.forEach((item, index) => {
                const p = data.data!.products.find((p) => p.id === item.productId);
                if (!p) return;
                const expected = item.quantity * C.dosesPerCommercialUnit(item.commercialUnit, p);
                if (expected !== item.lots.reduce((sum, l) => sum + l.doses, 0))
                  errors.push({
                    path: `items.${index}.lots.0.doses`,
                    message: `${C.problemCodeInfo("stock.conversion_invalid").message} Distribua ${doseLabel(expected)} entre os lotes.`,
                  });
              });
              if (errors.length) throw new ProblemError(problemFromCode("validation_failed", { errors }));
              const r = await stock.createReceipt(v);
              const warning = r.reservationSyncPending
                ? "Entrada registrada. A agenda tentará reservar as doses na próxima rotina. Não repita a entrada."
                : undefined;
              if (queued)
                setOutcome((old) => ({
                  key: v.invoice.accessKey,
                  id: r.id,
                  warning,
                  attempt: (old?.attempt ?? 0) + 1,
                }));
              else if (warning) setManualResult({ id: r.id, message: warning });
              else router.push(`/estoque/recebimentos/${r.id}`);
            } catch (error) {
              if (error instanceof ProblemError && error.code === "stock.receipt_duplicate") {
                if (error.problem.existingId) return knownReceipt(v.invoice.accessKey, error.problem.existingId);
                if (queued) {
                  setOutcome((old) => ({
                    key: v.invoice.accessKey,
                    duplicate: true,
                    attempt: (old?.attempt ?? 0) + 1,
                  }));
                  return;
                }
              }
              throw error;
            }
          }}
        >
          <ReceiptFields
            onMatching={setMatching}
            onKnown={knownReceipt}
            outcome={outcome}
            onQueued={setQueued}
            products={data.data.products}
            consumables={data.data.consumables}
            equipment={data.data.equipment}
            recipient={unit.legalEntityCnpj}
          />
        </StockForm>
      )}
    </Section>
  );
}
function ReceiptFields({
  onKnown,
  onMatching,
  outcome,
  onQueued,
  products,
  consumables: registered,
  equipment,
  recipient,
}: {
  products: C.VaccineProduct[];
  consumables: C.Consumable[];
  equipment: C.ColdEquipment[];
  recipient: string;
  outcome?: ReceiptQueueOutcome;
  onQueued: (value: boolean) => void;
  onMatching: (value: boolean) => void;
  onKnown: (key: string, id: string) => void;
}) {
  const { control, setValue, getValues } = useFormContext();
  const [sourceDraft, setSourceDraft] = useState<C.NfeDraft>();
  // Os insumos cadastrados durante a conferência entram na lista sem recarregar a nota.
  const [created, setCreated] = useState<C.Consumable[]>([]);
  const consumables = useMemo(() => [...registered, ...created], [registered, created]);
  const { unitId, stock, session } = useStock();
  const unitName = session.units.find((u) => u.id === unitId)!.name;
  const refused = useWatch({ control, name: "refusals" }) as C.StockReceiptCreateRequestParsed["refusals"];
  const installments = useWatch({ control, name: "installments" }) as C.StockReceiptInstallment[];
  const [warnings, setWarnings] = useState<string[]>([]),
    [imported, setImported] = useState("");
  const importedInvoice = useRef<{ accessKey: string; number: number } | null>(null);
  const invoice = useWatch({ control, name: "invoice" }),
    items = useWatch({ control, name: "items" }) as z.input<typeof receiptFormSchema>["items"],
    supplies = useWatch({ control, name: "consumables" }) as ConsumableLine[],
    temperature = useWatch({ control, name: "arrivalTemperatureC" });
  useEffect(() => {
    const source = importedInvoice.current;
    if (source && (invoice.accessKey !== source.accessKey || invoice.number !== source.number)) {
      setValue("installments", []);
      importedInvoice.current = null;
    }
  }, [invoice.accessKey, invoice.number, setValue]);
  const issuerCnpj = C.normalizeCnpj(invoice.issuerCnpj ?? "");
  const settledCnpj = useDebounced(issuerCnpj);
  const lookupCnpj =
    settledCnpj === issuerCnpj && issuerCnpj.length === 14 && C.isValidCnpj(issuerCnpj) ? issuerCnpj : "";
  const orders = useLoad(
    useCallback(
      () => (lookupCnpj ? stock.receiptOptions({ unitId, issuerCnpj: lookupCnpj }) : Promise.resolve(null)),
      [stock, unitId, lookupCnpj],
    ),
  );
  const supplier = orders.data?.supplier;
  const supplierId = useWatch({ control, name: "supplierId" });
  // No perfil operacional o preço do pedido não sai da API. Envie só os custos da nota
  // preenchida, em uma única prévia por edição, e descarte comparações de outra unidade.
  const checks = items.flatMap((item, index) => {
    if (!supplierId || item.isBonus || !item.orderItemId || !item.commercialUnit) return [];
    const oi = orders.data?.orderItems.find((v) => v.itemId === item.orderItemId && v.productId === item.productId);
    if (!oi || oi.packPrice !== null) return [];
    const product = products.find((p) => p.id === item.productId);
    const costs = costsSchema.safeParse(item.costs);
    if (!product || !costs.success) return [];
    const doses = item.quantity * C.dosesPerCommercialUnit(item.commercialUnit, product);
    const amount = C.acquisitionCostCents(costs.data);
    if (!Number.isSafeInteger(doses) || doses <= 0 || amount < 0n) return [];
    const unitCostPerDose = C.ticksToUnitPrice(C.costPerDoseTicks(amount, doses));
    if (!C.UnitPriceValueSchema.safeParse(unitCostPerDose).success) return [];
    return [{ index, check: { orderItemId: oi.itemId, productId: oi.productId, unitCostPerDose } }];
  });
  const payload = checks.length
    ? JSON.stringify({ unitId, supplierId, items: [], orderChecks: checks.map((c) => c.check) })
    : "";
  const delayed = useDebounced(payload, 250);
  const comparison = useLoad(
    useCallback(
      () =>
        delayed ? stock.matchReceiptItems(JSON.parse(delayed) as C.StockReceiptMatchRequest) : Promise.resolve(null),
      [delayed, stock],
    ),
  );
  const flags = new Map(
    checks.map((c, k) => [c.index, delayed === payload ? comparison.data?.aboveOrder?.[k] : undefined]),
  );
  const comparing = !!payload && (delayed !== payload || comparison.loading);

  useEffect(() => {
    if (!supplierId || !sourceDraft?.items.length) return;
    let live = true;
    onMatching(true);
    const existing = structuredClone(getValues("items")) as Array<{
      productId: string;
      _sourceNumber?: number;
      _matchSupplierId?: string;
      _match?: C.StockReceiptMatch["items"][number];
    }>;
    existing.forEach((item, index) => {
      if (item._matchSupplierId && item._matchSupplierId !== supplierId) {
        if (item.productId === item._match?.productId) {
          const source = sourceDraft.items.find((line) => line.itemNumber === item._sourceNumber);
          const product = products.find(
            (p) => source?.gtin && C.gtin14(p.gtin) && C.gtin14(p.gtin) === C.gtin14(source.gtin),
          );
          setValue(`items.${index}.productId`, product?.id ?? "");
        }
        setValue(`items.${index}._match`, undefined);
      }
    });
    const before = structuredClone(getValues("items")) as Array<{
      productId: string;
      commercialUnit: C.CommercialUnit;
      lots: (typeof blankLot)[];
      _sourceNumber?: number;
    }>;
    const known = structuredClone(getValues("consumables")) as ConsumableLine[];
    known.forEach((line, index) => {
      if (!line._matchSupplierId || line._matchSupplierId === supplierId) return;
      if (line.consumableId && line.consumableId === line._match?.consumable?.id)
        setValue(`consumables.${index}.consumableId`, "");
      setValue(`consumables.${index}._match`, undefined);
    });
    void stock
      .matchReceiptItems({
        unitId,
        supplierId,
        ...(C.isValidNfeAccessKey(sourceDraft.accessKey) ? { invoiceKey: sourceDraft.accessKey } : {}),
        items: sourceDraft.items.map((i) => ({
          supplierCode: i.supplierCode ?? null,
          gtin: i.gtin,
          anvisaCode: i.anvisaCode,
          description: i.description,
        })),
      })
      .then(
        (result) => {
          if (!live) return;
          onMatching(false);
          setValue("confirmation", false);
          if (result.existingReceiptId && getValues("invoice.accessKey") === sourceDraft.accessKey) {
            onKnown(sourceDraft.accessKey, result.existingReceiptId);
            return;
          }
          const recognized: ConsumableLine[] = [];
          result.items.forEach((match, index) => {
            const source = sourceDraft.items[index]!;
            const learned = match.consumable && {
              consumableId: match.consumable.id,
              ...(match.consumable.unitsPerPackage ? { unitsPerPackage: match.consumable.unitsPerPackage } : {}),
            };
            const lines = getValues("consumables") as ConsumableLine[];
            const s = lines.findIndex((line) => line._sourceNumber === source.itemNumber);
            if (s >= 0) {
              setValue(`consumables.${s}._match`, match);
              setValue(`consumables.${s}._matchSupplierId`, supplierId);
              if (learned && !lines[s]!.consumableId)
                for (const [field, value] of Object.entries(learned)) setValue(`consumables.${s}.${field}`, value);
              return;
            }
            const current = getValues("items") as Array<{
              productId: string;
              invoiceItemNumber: number | null;
              _sourceNumber?: number;
            }>;
            const i = current.findIndex((item) => item._sourceNumber === source.itemNumber);
            if (i < 0) return;
            setValue(`items.${i}._match`, match);
            setValue(`items.${i}._matchSupplierId`, supplierId);
            const previous = before.find((item) => item._sourceNumber === source.itemNumber);
            const resumed =
              existing.find((line) => line._sourceNumber === source.itemNumber)?._matchSupplierId === supplierId;
            if (resumed || current[i]?.productId !== previous?.productId) return;
            if (learned) {
              recognized.push({
                ...consumableFromDraft(source, current[i]!.invoiceItemNumber !== null),
                ...learned,
                _match: match,
                _matchSupplierId: supplierId,
              });
              return;
            }
            setValue(`items.${i}.productId`, match.conflict ? "" : (match.productId ?? ""));
            if (!match.conflict && match.productId) {
              const stated = previous?.commercialUnit;
              if (stated && match.commercialUnit && stated !== match.commercialUnit) {
                setValue(`items.${i}.commercialUnit`, "");
                setWarnings((old) => [
                  ...old,
                  `Item ${source.itemNumber} com unidade comercial diferente do cadastro do fornecedor. Confira a embalagem e os lotes.`,
                ]);
                return;
              }
              if (match.commercialUnit) setValue(`items.${i}.commercialUnit`, match.commercialUnit);
              const product = products.find((p) => p.id === match.productId);
              const commercialUnit = match.commercialUnit ?? getValues(`items.${i}.commercialUnit`);
              if (product && C.CommercialUnitSchema.safeParse(commercialUnit).success) {
                const factor = C.dosesPerCommercialUnit(commercialUnit, product);
                source.lots.forEach((lot, j) => {
                  if (getValues(`items.${i}.lots.${j}.doses`) === previous?.lots[j]?.doses)
                    setValue(`items.${i}.lots.${j}.doses`, lotDoses(lot.quantity, factor));
                });
              }
            }
          });
          // Só no fim: tirar um item da lista no meio do caminho mudaria a posição dos outros.
          if (recognized.length) {
            const moved = new Set(recognized.map((line) => line._sourceNumber));
            setValue(
              "items",
              (getValues("items") as { _sourceNumber?: number }[]).filter((item) => !moved.has(item._sourceNumber)),
            );
            setValue("consumables", [...(getValues("consumables") as ConsumableLine[]), ...recognized]);
          }
        },
        () => {
          if (live) {
            onMatching(false);
            setWarnings((old) => [
              ...old,
              "Consulta de códigos indisponível. Confira manualmente cada apresentação antes de receber.",
            ]);
          }
        },
      );
    return () => {
      live = false;
      onMatching(false);
    };
  }, [stock, unitId, supplierId, sourceDraft, getValues, setValue, products, onMatching, onKnown]);
  useEffect(() => {
    setValue("supplierId", supplier?.status === "active" && supplier.cnpj === issuerCnpj ? supplier.id : "");
  }, [supplier, issuerCnpj, sourceDraft, setValue]);
  const reloadOrders = orders.reload;
  useEffect(() => {
    if (outcome) reloadOrders();
  }, [outcome, reloadOrders]);
  const { fields, append, remove, replace } = useFieldArray({ control, name: "items" });
  const supplyFields = useFieldArray({ control, name: "consumables" });
  const lineCount = fields.length + supplyFields.fields.length;
  const sourceOf = (number?: number) => sourceDraft?.items.find((line) => line.itemNumber === number);
  const changed = () => setValue("confirmation", false);
  function toConsumable(i: number) {
    const item = getValues(`items.${i}`) as { _sourceNumber?: number; invoiceItemNumber: number | null };
    const source = sourceOf(item._sourceNumber);
    if (!source) return;
    supplyFields.append(consumableFromDraft(source, item.invoiceItemNumber !== null));
    remove(i);
    changed();
  }
  function toVaccine(i: number) {
    const line = getValues(`consumables.${i}`) as ConsumableLine;
    const source = sourceOf(line._sourceNumber);
    if (!source) return;
    append(vaccineFromDraft(source, products, line.invoiceItemNumber !== null));
    supplyFields.remove(i);
    changed();
  }
  function addConsumable() {
    // A nota só de insumos: a vacina em branco que abre o formulário dá lugar ao primeiro insumo.
    const first = getValues("items") as { productId: string; _sourceNumber?: number; lots: { lotNumber: string }[] }[];
    if (first.length === 1 && !first[0]!.productId && !first[0]!._sourceNumber && !first[0]!.lots[0]?.lotNumber)
      remove(0);
    supplyFields.append(blankConsumable);
  }
  const outOfRange =
    typeof temperature === "number" &&
    items.some((i) => {
      const p = products.find((p) => p.id === i.productId);
      return p && (temperature < p.storageMinC || temperature > p.storageMaxC);
    });
  const withoutOrder = items.some((i) => !i.isBonus && !i.orderItemId);
  // Decisão 16 (integração, Claude): bonificação ou doação também exige a justificativa.
  const bonus = [...items, ...supplies].some((i) => i.isBonus);
  const mismatch = C.nfeKeyMismatch(invoice.accessKey ?? "", { ...invoice, issuerCnpj });
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <ReceiptQueue
          outcome={outcome}
          onQueued={onQueued}
          stock={stock}
          onStart={() => {
            setImported("");
            setSourceDraft(undefined);
            setWarnings([]);
          }}
          onRead={(draft, suggestions, messages, success, xml) => {
            setSourceDraft(draft);
            const values = draftFields(draft, products, suggestions, !!xml);
            if (xml?.restoring) {
              importedInvoice.current = { accessKey: values.invoice.accessKey, number: values.invoice.number };
              setWarnings(messages);
              setImported(success);
              return;
            }
            importedInvoice.current = { accessKey: values.invoice.accessKey, number: values.invoice.number };
            setValue("confirmation", false);
            setValue("installments", values.installments);
            if (C.normalizeCnpj(getValues("invoice.issuerCnpj") ?? "") !== C.normalizeCnpj(values.invoice.issuerCnpj))
              setValue("supplierId", "");
            setValue("invoice", values.invoice);
            // `setValue` logo depois do `reset` da fila não redesenha a lista: a nota com dois itens mostrava só o primeiro.
            replace(values.items);
            supplyFields.replace([]);
            const nextWarnings = [...messages];
            if (draft.items.some((i) => /^UN$/i.test(i.commercialUnitText)))
              nextWarnings.push("A nota usa 'UN': escolha se é frasco, embalagem ou dose");
            if (values.items.some((i) => !i.commercialUnit))
              nextWarnings.push("Unidade comercial não reconhecida: selecione a unidade e confira as doses dos lotes.");
            setWarnings(nextWarnings);
            setImported(success);
          }}
        />
        <Result>{imported}</Result>
        {warnings.map((w, i) => (
          <Notice key={i}>{w}</Notice>
        ))}
      </div>
      <fieldset className="space-y-4">
        <legend className="text-lg font-semibold">Dados da nota</legend>
        <Field
          name="supplierId"
          label="Fornecedor identificado pelo CNPJ"
          options={supplier ? { [supplier.id]: supplier.name } : {}}
          disabled
        />
        {orders.data && !supplier && !orders.data.ownNote && (
          <Notice>Fornecedor não cadastrado: peça o cadastro a quem gere fornecedores</Notice>
        )}
        {orders.data?.ownNote && (
          <Notice>
            Esta nota foi emitida por um CNPJ da rede: é transferência, não compra.{" "}
            <Link className="font-medium underline" href="/estoque/transferencias">
              Receba as doses em Transferências
            </Link>
            .
          </Notice>
        )}
        {orders.data?.branchPurchase && !orders.data.ownNote && (
          <>
            <Notice>
              As compras entram pela Matriz ({orders.data.branchPurchase.headOfficeUnit}). Para lançar nesta Filial,
              explique o motivo.
            </Notice>
            <Field name="branchReason" label="Motivo da compra na Filial" type="textarea" required />
          </>
        )}
        {supplier?.status === "inactive" && <Notice>Fornecedor desativado: a nota não pode ser recebida</Notice>}
        <Field name="invoice.accessKey" label="Chave de acesso" format={C.normalizeNfeAccessKey} />
        {invoice.accessKey && !C.isValidNfeAccessKey(invoice.accessKey) && (
          <Notice>Chave inválida: confira os 44 caracteres e o dígito verificador.</Notice>
        )}
        {mismatch && (
          <Notice>
            O campo {{ issuerCnpj: "CNPJ do emitente", number: "número", series: "série" }[mismatch]} não confere com a
            chave.
          </Notice>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field name="invoice.number" label="Número da nota" type="number" />
          <Field name="invoice.series" label="Série" type="number" />
          <Field name="invoice.issuedOn" label="Emissão" type="date" />
          <Field name="invoice.total" label="Total da nota" type="money" />
          <Field name="invoice.issuerCnpj" label="CNPJ do emitente" />
          <Field
            name="invoice.recipientCnpj"
            label="CNPJ do destinatário"
            help={`CNPJ da unidade ativa: ${recipient}`}
          />
        </div>
        {invoice.recipientCnpj && C.normalizeCnpj(invoice.recipientCnpj) !== recipient && (
          <Notice>A nota é de outro CNPJ. Confira o destinatário antes de receber.</Notice>
        )}
      </fieldset>
      <LoadState state={orders} />
      {comparing && <p role="status">Conferindo os itens com o pedido…</p>}
      {!!payload && !comparing && (comparison.error !== undefined || [...flags.values()].some((v) => v == null)) && (
        <Notice>
          Não foi possível comparar todos os itens. Confira o pedido antes de receber.
          <Button type="button" variant="outline" onClick={comparison.reload}>
            Tentar novamente
          </Button>
        </Notice>
      )}
      <fieldset className="space-y-4">
        <legend className="text-lg font-semibold">Vacinas da nota</legend>
        {fields.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma vacina nesta nota.</p>}
        {fields.map((f, i) => (
          <fieldset key={f.id} className="min-w-0 rounded-lg border p-4 space-y-4">
            <legend className="font-semibold">
              Item {i + 1} —{" "}
              {products.find((p) => p.id === items[i]?.productId)?.tradeName ?? "Selecione a apresentação"}
            </legend>
            <ItemFields
              index={i}
              aboveOrder={flags.get(i) === true}
              products={products}
              orders={orders.data?.orderItems ?? []}
              checkingOrders={orders.loading || !lookupCnpj}
              sourceDraft={sourceDraft}
            />
            <div className="flex flex-wrap gap-2">
              {sourceOf((items[i] as { _sourceNumber?: number } | undefined)?._sourceNumber) && (
                <Button type="button" variant="outline" onClick={() => toConsumable(i)}>
                  O item {i + 1} é insumo
                </Button>
              )}
              {lineCount > 1 && (
                <Button type="button" variant="ghost" onClick={() => remove(i)}>
                  Remover item {i + 1}
                </Button>
              )}
            </div>
          </fieldset>
        ))}
        <Button type="button" variant="outline" onClick={() => append(blankItem)}>
          Adicionar item
        </Button>
      </fieldset>
      <fieldset className="space-y-4">
        <legend className="text-lg font-semibold">Insumos da nota</legend>
        <p className="text-sm text-muted-foreground">
          Seringa, agulha, luva e o que mais veio na nota e não é vacina. O fornecedor fica vinculado ao insumo, e a
          próxima nota já vem identificada.
        </p>
        {supplyFields.fields.map((f, i) => (
          <fieldset key={f.id} className="min-w-0 rounded-lg border p-4 space-y-4">
            <legend className="font-semibold">
              Insumo {i + 1} —{" "}
              {consumables.find((c) => c.id === supplies[i]?.consumableId)?.name ?? "Selecione o insumo"}
            </legend>
            {supplies[i] && (
              <ConsumableFields
                index={i}
                consumables={consumables}
                source={sourceOf(supplies[i]!._sourceNumber)}
                onCreated={(saved) => setCreated((old) => [...old, saved])}
              />
            )}
            <div className="flex flex-wrap gap-2">
              {sourceOf(supplies[i]?._sourceNumber) && (
                <Button type="button" variant="outline" onClick={() => toVaccine(i)}>
                  O insumo {i + 1} é vacina
                </Button>
              )}
              {lineCount > 1 && (
                <Button type="button" variant="ghost" onClick={() => supplyFields.remove(i)}>
                  Remover insumo {i + 1}
                </Button>
              )}
            </div>
          </fieldset>
        ))}
        <Button type="button" variant="outline" onClick={addConsumable}>
          Adicionar insumo
        </Button>
      </fieldset>
      {items.some((item) => item.lots.some((lot) => lot.held)) && (
        <Notice>
          <p className="font-semibold">Lotes retidos na conferência</p>
          {items.flatMap((item, i) =>
            item.lots
              .filter((lot) => lot.held)
              .map((lot, j) => (
                <p key={`${i}:${j}`}>
                  Lote {lot.lotNumber || "não informado"}: {lot.holdReason || "Informe o motivo"}
                </p>
              )),
          )}
        </Notice>
      )}
      <Refusals products={products} />
      <ReceiptReview
        unit={unitName}
        items={items}
        consumables={supplies}
        products={products}
        orders={orders.data?.orderItems ?? []}
        refused={!!refused.length}
        installments={installments}
        total={invoice.total}
      />
      {items.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            name="arrivalTemperatureC"
            label="Temperatura de chegada (°C)"
            type="number"
            help="Obrigatória, com até uma casa decimal."
          />
          <Field
            name="storageEquipmentId"
            label="Equipamento de armazenamento (opcional)"
            options={optionsFor(equipment)}
          />
        </div>
      )}
      {outOfRange && <Notice>As doses entram bloqueadas até a liberação pela qualidade.</Notice>}
      {(withoutOrder || bonus) && (
        <>
          <Notice>
            {withoutOrder
              ? "Recebimento sem pedido: a justificativa é obrigatória e o Gerente é alertado."
              : "Bonificação ou doação: a justificativa é obrigatória (quem doou e por quê) e o Gerente é alertado."}
          </Notice>
          <Field
            name="withoutOrderReason"
            label={withoutOrder ? "Justificativa do recebimento sem pedido" : "Justificativa da bonificação ou doação"}
            type="textarea"
          />
        </>
      )}
    </div>
  );
}
function ItemFields({
  index: i,
  aboveOrder,
  products,
  orders,
  sourceDraft,
  checkingOrders,
}: {
  sourceDraft?: C.NfeDraft;
  checkingOrders: boolean;
  aboveOrder: boolean;
  index: number;
  products: C.VaccineProduct[];
  orders: C.StockReceiptOrderItemOption[];
}) {
  const { control } = useFormContext(),
    item = useWatch({ control, name: `items.${i}` }) as z.input<typeof receiptFormSchema>["items"][number];
  const match = useWatch({ control, name: `items.${i}._match` }) as C.StockReceiptMatch["items"][number] | undefined;
  const { can } = useStock();
  const sourceNumber = useWatch({ control, name: `items.${i}._sourceNumber` }) as number | undefined;
  const source = sourceDraft?.items.find((line) => line.itemNumber === sourceNumber);
  const p = products.find((p) => p.id === item.productId),
    doses = p && item.commercialUnit ? item.quantity * C.dosesPerCommercialUnit(item.commercialUnit, p) : 0;
  const orderItems = orders.filter((v) => v.productId === item.productId);
  const { setValue } = useFormContext();
  useEffect(() => {
    if (item.orderItemId && !checkingOrders && (item.isBonus || !orderItems.some((v) => v.itemId === item.orderItemId)))
      setValue(`items.${i}.orderItemId`, null);
  }, [item.orderItemId, item.isBonus, orderItems, checkingOrders, i, setValue]);
  const costResult = costsSchema.safeParse(item.costs);
  let cost = 0n,
    ticks = 0n,
    variance: number | null = null;
  if (costResult.success && Number.isSafeInteger(doses) && doses > 0) {
    cost = item.isBonus ? 0n : C.acquisitionCostCents(costResult.data);
    ticks = C.costPerDoseTicks(cost, doses);
    const oi = orderItems.find((v) => v.itemId === item.orderItemId);
    if (oi && oi.packPrice !== null && !item.isBonus && cost >= 0n)
      variance = C.priceVariancePercent(ticks * BigInt(oi.dosesPerPack), C.unitPriceToTicks(oi.packPrice));
  }
  const allocated = item.lots.reduce((sum, lot) => sum + (Number.isSafeInteger(lot.doses) ? lot.doses : 0), 0);
  const factor = p && item.commercialUnit ? C.dosesPerCommercialUnit(item.commercialUnit, p) : null;
  const distribution = source?.lots.map((lot) => lotDoses(lot.quantity, factor));
  const canDistribute =
    distribution &&
    distribution.length > 0 &&
    distribution.length === item.lots.length &&
    distribution.every(
      (d, j) => d !== null && source!.lots[j]!.lotNumber === C.normalizeLotNumber(item.lots[j]?.lotNumber ?? ""),
    ) &&
    distribution.reduce<number>((sum, d) => sum + (d ?? 0), 0) === doses;
  const costText = C.centsToMoney(cost),
    tickText = C.ticksToUnitPrice(ticks);
  return (
    <>
      {source && (
        <SourceLine source={source}>
          {!p && <p>Apresentação pendente. Confira os códigos antes de calcular as doses.</p>}
        </SourceLine>
      )}
      <Field name={`items.${i}.productId`} label="Apresentação" options={optionsFor(products)} />
      {match?.matchedBy && match.productId === item.productId && !match.conflict && (
        <SupplyBadge>Pela {C.STOCK_MATCH_METHOD_LABELS[match.matchedBy]}</SupplyBadge>
      )}
      {match?.conflict && (
        <Notice>
          O código {item.supplierCode} deste fornecedor já foi usado para{" "}
          {match.suggestions[0]?.tradeName ?? "outra apresentação"}, mas o GTIN/registro da nota aponta para{" "}
          {match.suggestions
            .slice(1)
            .map((p) => p.tradeName)
            .join(" ou ") || "outra apresentação"}
          . Escolha a apresentação certa.
        </Notice>
      )}
      {!!match?.suggestions.length && (!match.productId || match.conflict) && (
        <div className="space-y-2">
          {!match.conflict && <p className="text-sm font-medium">Sugestões pelo nome</p>}
          <div className="flex flex-wrap gap-2">
            {match.suggestions.map((suggestion) => (
              <Button
                key={suggestion.id}
                type="button"
                variant="outline"
                className="h-auto max-w-full whitespace-normal py-2"
                onClick={() => setValue(`items.${i}.productId`, suggestion.id, { shouldDirty: true })}
              >
                {suggestion.tradeName} · {suggestion.manufacturer}
              </Button>
            ))}
          </div>
        </div>
      )}
      {item.supplierCode && p && (!match?.productId || match.productId !== item.productId) && (
        <Notice>
          Ao lançar, o código {item.supplierCode} do fornecedor fica vinculado a {p.tradeName} nas próximas notas.
        </Notice>
      )}
      <Check name={`items.${i}.isBonus`} label="Bonificação ou doação (custo zero, sem pedido)" />
      <Field
        name={`items.${i}.orderItemId`}
        label="Item do pedido (opcional)"
        options={Object.fromEntries(
          orderItems.map((v) => [
            v.itemId,
            `Pedido ${v.orderNumber} · ${v.productName} · ${doseLabel(v.pendingDoses)} pendentes`,
          ]),
        )}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field name={`items.${i}.commercialUnit`} label="Unidade comercial" options={C.COMMERCIAL_UNIT_LABELS} />
        <Field name={`items.${i}.quantity`} label="Quantidade comercial" type="number" />
      </div>
      <p className="font-medium">
        Conversão: {factor && doses > 0 ? doseLabel(doses) : "A conferir"}
        {p && item.commercialUnit
          ? ` (${C.dosesPerCommercialUnit(item.commercialUnit, p)} doses por unidade comercial)`
          : ""}
      </p>
      {factor && doses > 0 && (
        <p aria-live="polite" className={allocated === doses ? "text-sm" : "text-sm font-medium text-danger"}>
          {allocated} de {doseLabel(doses)} distribuídas nos lotes.
          {allocated < doses && ` Faltam ${doseLabel(doses - allocated)}.`}
          {allocated > doses && ` Excesso de ${doseLabel(allocated - doses)}.`}
        </p>
      )}
      {canDistribute && allocated !== doses && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            distribution.forEach((d, j) => setValue(`items.${i}.lots.${j}.doses`, d, { shouldDirty: true }));
            setValue("confirmation", false);
          }}
        >
          Aplicar quantidades da nota aos lotes
        </Button>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Object.entries(costLabels).map(([key, label]) => (
          <Field key={key} name={`items.${i}.costs.${key}`} label={label} type="money" />
        ))}
      </div>
      {can("stock.costs.read") &&
        (costResult.success && doses > 0 && cost >= 0n ? (
          <p>
            Custo de aquisição:{" "}
            {C.MoneyValueSchema.safeParse(costText).success ? formatMoney(costText) : "Valor fora do limite"} · Por
            dose:{" "}
            {C.UnitPriceValueSchema.safeParse(tickText).success ? formatMoney(tickText, 4) : "Valor fora do limite"}
          </p>
        ) : (
          <p>Custo por dose pendente. Confira a apresentação, os valores e a quantidade.</p>
        ))}
      {can("stock.costs.read") && variance !== null && (
        <p>Variação sobre o pedido: {variance.toLocaleString("pt-BR")}%</p>
      )}
      {(aboveOrder || (variance !== null && variance > 5)) && (
        <Notice>Preço acima do pedido em mais de 5%. Confira antes de receber.</Notice>
      )}
      <ReceiptLots index={i} product={p} />
      <Check name={`items.${i}.confirmShortExpiry`} label="Confirmar validade curta (menos de 30 dias)" />
    </>
  );
}
function ReceiptLots({ index, product }: { index: number; product?: C.VaccineProduct }) {
  const { control, setValue, getValues } = useFormContext(),
    { fields, append, remove } = useFieldArray({ control, name: `items.${index}.lots` });
  const lots = useWatch({ control, name: `items.${index}.lots` }) as Array<
    typeof blankLot & { checkedSignature?: string }
  >;
  const [reader, setReader] = useState(false),
    [message, setMessage] = useState("");
  return (
    <fieldset className="space-y-4">
      <legend className="font-semibold">Lotes do item {index + 1}</legend>
      <Button type="button" variant="outline" aria-expanded={reader} onClick={() => setReader((v) => !v)}>
        Conferir com o leitor
      </Button>
      {reader && (
        <CodeReader
          onRead={(value) => {
            setMessage("");
            if (value.reading.gtin && product?.gtin && value.reading.gtin !== C.gtin14(product.gtin)) {
              setMessage("O código é de outra apresentação");
              return;
            }
            const number = readLotNumber(value);
            if (!number) {
              setMessage("Leia um código com lote ou digite o número do lote.");
              return;
            }
            const rows = getValues(`items.${index}.lots`) as typeof lots;
            const j = rows.findIndex((l) => C.normalizeLotNumber(l.lotNumber) === C.normalizeLotNumber(number));
            if (j >= 0) {
              const lot = rows[j]!;
              const expiry = C.expiryFromMonthYear(lot.expiresOn) ?? lot.expiresOn;
              // Validade diferente da nota: avisa e não marca como conferido (nem mantém a marca anterior).
              const mismatch = !!value.reading.expiresOn && value.reading.expiresOn !== expiry;
              setValue(
                `items.${index}.lots.${j}.checkedSignature`,
                mismatch ? undefined : `${lot.lotNumber}:${lot.expiresOn}`,
              );
              setMessage(
                mismatch
                  ? `A validade do código (${dateLabel(value.reading.expiresOn!)}) é diferente da nota (${dateLabel(expiry)})`
                  : `Lote ${number}: Conferido pelo leitor`,
              );
            } else if (!rows.some((l) => l.lotNumber)) {
              const next = {
                ...blankLot,
                lotNumber: C.normalizeLotNumber(number),
                expiresOn: value.reading.expiresOn ?? "",
                doses: null,
              };
              if (rows.length) setValue(`items.${index}.lots.0`, next, { shouldDirty: true });
              else append(next);
              setMessage("Lote lido. Informe as doses e confira a validade.");
            } else setMessage(`O lote ${number} não está na nota deste item`);
          }}
        />
      )}
      <p role="status" className="text-sm text-warning">
        {message}
      </p>
      {fields.map((f, j) => (
        <div key={f.id} className="rounded-lg border p-3 space-y-3">
          <Field
            name={`items.${index}.lots.${j}.lotNumber`}
            label={`Número do lote ${j + 1}`}
            format={C.normalizeLotNumber}
          />
          <Field
            name={`items.${index}.lots.${j}.expiresOn`}
            label={`Validade do lote ${j + 1}`}
            help="aaaa-mm-dd ou mês/ano (ex.: 12/2027)."
          />
          <Field name={`items.${index}.lots.${j}.manufacturedOn`} label={`Fabricação do lote ${j + 1}`} type="date" />
          <Field name={`items.${index}.lots.${j}.doses`} label={`Doses do lote ${j + 1}`} type="number" />
          {lots[j]?.checkedSignature === `${lots[j]?.lotNumber}:${lots[j]?.expiresOn}` && (
            <SupplyBadge>Conferido pelo leitor</SupplyBadge>
          )}
          <Check name={`items.${index}.lots.${j}.held`} label="Reter este lote na conferência" />
          <p className="text-sm text-muted-foreground">
            As doses entram bloqueadas e só ficam disponíveis quando alguém com permissão de bloqueio liberar.
          </p>
          {lots[j]?.held && (
            <Field
              name={`items.${index}.lots.${j}.holdReason`}
              label="Motivo da retenção"
              type="textarea"
              required
              help="De 3 a 300 caracteres."
            />
          )}
          {fields.length > 1 && (
            <Button type="button" variant="ghost" onClick={() => remove(j)}>
              Remover lote {j + 1}
            </Button>
          )}
        </div>
      ))}
      <Button type="button" variant="outline" onClick={() => append(blankLot)}>
        Adicionar lote
      </Button>
    </fieldset>
  );
}
function Refusals({ products }: { products: C.VaccineProduct[] }) {
  const { control } = useFormContext(),
    { fields, append, remove } = useFieldArray({ control, name: "refusals" });
  return (
    <fieldset className="space-y-4">
      <legend className="text-lg font-semibold">Recusas na porta</legend>
      {fields.map((f, i) => (
        <fieldset key={f.id} className="min-w-0 rounded-lg border p-4 space-y-3">
          <legend>Recusa {i + 1}</legend>
          <Field name={`refusals.${i}.productId`} label="Apresentação recusada" options={optionsFor(products)} />
          <Field name={`refusals.${i}.commercialUnit`} label="Unidade da recusa" options={C.COMMERCIAL_UNIT_LABELS} />
          <Field name={`refusals.${i}.quantity`} label="Quantidade recusada" type="number" />
          <Field name={`refusals.${i}.reason`} label="Motivo da recusa" options={C.STOCK_REFUSAL_REASON_LABELS} />
          <Field name={`refusals.${i}.note`} label="Descrição da recusa" type="textarea" />
          <Button type="button" variant="ghost" onClick={() => remove(i)}>
            Remover recusa {i + 1}
          </Button>
        </fieldset>
      ))}
      <Button
        type="button"
        variant="outline"
        onClick={() => append({ productId: "", commercialUnit: "dose", quantity: 1, reason: "damaged", note: "" })}
      >
        Adicionar recusa
      </Button>
    </fieldset>
  );
}
