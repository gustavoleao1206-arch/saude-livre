"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { readNfeFile, NfeXmlError } from "@/lib/nfe/read-nfe-xml";
import { createCatalogData } from "@/features/catalog/data";
import { Button } from "@/components/ui/button";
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
} from "./shared";
const costLabels = {
  product: "Produto",
  discount: "Desconto",
  freight: "Frete",
  insurance: "Seguro",
  other: "Outras despesas",
  ipi: "IPI",
  icmsSt: "ICMS-ST",
};
const costsSchema = z.object({
  product: brazilianMoneySchema(),
  discount: brazilianMoneySchema(),
  freight: brazilianMoneySchema(),
  insurance: brazilianMoneySchema(),
  other: brazilianMoneySchema(),
  ipi: brazilianMoneySchema(),
  icmsSt: brazilianMoneySchema(),
});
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
    arrivalTemperatureC: z.number(),
    storageEquipmentId: z
      .string()
      .nullable()
      .transform((v) => v || null),
    withoutOrderReason: z.string(),
    items: z.array(
      z.object({
        productId: z.string(),
        orderItemId: z
          .string()
          .nullable()
          .transform((v) => v || null),
        commercialUnit: C.CommercialUnitSchema,
        quantity: z.number(),
        isBonus: z.boolean(),
        costs: costsSchema,
        confirmShortExpiry: z.boolean(),
        lots: z.array(
          z.object({
            lotNumber: z.string(),
            expiresOn: expiry,
            manufacturedOn: z.string().nullable(),
            doses: z.number(),
          }),
        ),
      }),
    ),
    refusals: z.array(C.StockReceiptRefusalRequestSchema),
    installments: C.StockReceiptCreateRequestSchema.shape.installments,
  })
  .transform((v): C.StockReceiptCreateRequest => v)
  .pipe(C.StockReceiptCreateRequestSchema);
const blankLot = { lotNumber: "", expiresOn: "", manufacturedOn: "", doses: 1 };
const blankItem = {
  productId: "",
  orderItemId: null,
  commercialUnit: "dose",
  quantity: 1,
  isBonus: false,
  costs: {
    product: "0,00",
    discount: "0,00",
    freight: "0,00",
    insurance: "0,00",
    other: "0,00",
    ipi: "0,00",
    icmsSt: "0,00",
  },
  lots: [blankLot],
  confirmShortExpiry: false,
};
export function draftFields(draft: C.NfeDraft, products: C.VaccineProduct[]) {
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
    items: draft.items.map((i) => {
      const p = products.find((p) => i.gtin !== null && p.gtin === i.gtin);
      const commercialUnit: C.CommercialUnit | "" = /^(CX|CAIXA|EMB|PACK)$/i.test(i.commercialUnitText)
        ? "pack"
        : /^(FR|FRASCO|VIAL)$/i.test(i.commercialUnitText)
          ? "vial"
          : /^(DOSE|DOS|DOSES)$/i.test(i.commercialUnitText)
            ? "dose"
            : "";
      const factor = p && commercialUnit ? C.dosesPerCommercialUnit(commercialUnit, p) : 1;
      return {
        ...blankItem,
        productId: p?.id ?? "",
        commercialUnit,
        quantity: Number(i.quantity),
        costs: Object.fromEntries(
          Object.keys(costLabels).map((k) => [
            k,
            moneyInput(k === "product" ? i.productValue : i[k as Exclude<keyof C.AcquisitionCostParts, "product">]),
          ]),
        ),
        lots: i.lots.length
          ? i.lots.map((l) => ({
              lotNumber: l.lotNumber,
              expiresOn: l.expiresOn,
              manufacturedOn: l.manufacturedOn ?? "",
              doses: Number(l.quantity) * factor,
            }))
          : [{ ...blankLot, doses: Number(i.quantity) * factor }],
      };
    }),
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
  const catalog = useMemo(() => createCatalogData(session), [session]);
  const data = useLoad(
    useCallback(
      async () => ({
        products: await allPages((cursor) => catalog.listProducts({ cursor, status: "active" })),
        equipment: (await cold.equipments({ unitId, status: "active" })).items,
      }),
      [catalog, cold, unitId],
    ),
  );
  const unit = session.units.find((u) => u.id === unitId)!;
  return (
    <Section title="Conferência da nota e das vacinas">
      <LoadState state={data} />
      {data.data && (
        <StockForm
          schema={receiptFormSchema}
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
            items: [blankItem],
            refusals: [],
            installments: [],
          }}
          label="Confirmar recebimento"
          onSave={async (v) => {
            const r = await stock.createReceipt(v);
            router.push(`/estoque/recebimentos/${r.id}`);
          }}
        >
          <ReceiptFields
            products={data.data.products}
            equipment={data.data.equipment}
            recipient={unit.legalEntityCnpj}
          />
        </StockForm>
      )}
    </Section>
  );
}
function ReceiptFields({
  products,
  equipment,
  recipient,
}: {
  products: C.VaccineProduct[];
  equipment: C.ColdEquipment[];
  recipient: string;
}) {
  const { control, setValue, setError, clearErrors, getFieldState, formState, getValues } = useFormContext();
  const { unitId, stock } = useStock();
  const [warnings, setWarnings] = useState<string[]>([]),
    [imported, setImported] = useState("");
  const importGeneration = useRef(0);
  const importedInvoice = useRef<{ accessKey: string; number: number } | null>(null);
  const invoice = useWatch({ control, name: "invoice" }),
    items = useWatch({ control, name: "items" }) as z.input<typeof receiptFormSchema>["items"],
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
  useEffect(() => {
    setValue("supplierId", supplier?.status === "active" ? supplier.id : "");
  }, [supplier, setValue]);
  const { fields, append, remove } = useFieldArray({ control, name: "items" });
  const outOfRange =
    typeof temperature === "number" &&
    items.some((i) => {
      const p = products.find((p) => p.id === i.productId);
      return p && (temperature < p.storageMinC || temperature > p.storageMaxC);
    });
  const withoutOrder = items.some((i) => !i.isBonus && !i.orderItemId);
  // Decisão 16 (integração, Claude): bonificação ou doação também exige a justificativa.
  const bonus = items.some((i) => i.isBonus);
  const mismatch = C.nfeKeyMismatch(invoice.accessKey ?? "", { ...invoice, issuerCnpj });
  const xmlError = getFieldState("xml", formState).error;
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <label className="grid gap-2 text-sm font-medium">
          Importar XML da NF-e (opcional)
          <input
            type="file"
            accept=".xml"
            aria-invalid={!!xmlError}
            aria-describedby={xmlError ? "xml-error" : undefined}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              const generation = ++importGeneration.current;
              clearErrors("xml");
              setImported("");
              try {
                const draft = await readNfeFile(file);
                if (generation !== importGeneration.current) return;
                const values = draftFields(draft, products);
                importedInvoice.current = { accessKey: values.invoice.accessKey, number: values.invoice.number };
                setValue("installments", values.installments);
                if (
                  C.normalizeCnpj(getValues("invoice.issuerCnpj") ?? "") !== C.normalizeCnpj(values.invoice.issuerCnpj)
                )
                  setValue("supplierId", "");
                setValue("invoice", values.invoice);
                setValue("items", values.items);
                const nextWarnings = [...draft.warnings];
                if (draft.items.some((i) => /^UN$/i.test(i.commercialUnitText)))
                  nextWarnings.push("A nota usa 'UN': escolha se é frasco, embalagem ou dose");
                if (values.items.some((i) => !i.commercialUnit))
                  nextWarnings.push(
                    "Unidade comercial não reconhecida: selecione a unidade e confira as doses dos lotes.",
                  );
                setWarnings(nextWarnings);
                setImported("Dados importados. Confira apresentações, unidades comerciais e doses dos lotes.");
              } catch (error) {
                setError("xml", {
                  message: error instanceof NfeXmlError ? error.message : "Não foi possível ler o arquivo",
                });
              }
            }}
          />
        </label>
        {xmlError && (
          <p id="xml-error" role="alert" className="text-sm text-danger">
            {xmlError.message}
          </p>
        )}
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
        {orders.data && !supplier && (
          <Notice>Fornecedor não cadastrado: peça o cadastro a quem gere fornecedores</Notice>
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
        {supplier && C.isSupplierLicenseBlocking(supplier.licenseStatus) && (
          <Notice>Fornecedor com licença vencida ou sem validade: a entrada vai para a quarentena.</Notice>
        )}
      </fieldset>
      <LoadState state={orders} />
      <fieldset className="space-y-4">
        <legend className="text-lg font-semibold">Itens recebidos</legend>
        {fields.map((f, i) => (
          <fieldset key={f.id} className="min-w-0 rounded-lg border p-4 space-y-4">
            <legend className="font-semibold">
              Item {i + 1} —{" "}
              {products.find((p) => p.id === items[i]?.productId)?.tradeName ?? "Selecione a apresentação"}
            </legend>
            <ItemFields index={i} products={products} orders={orders.data?.orderItems ?? []} />
            {fields.length > 1 && (
              <Button type="button" variant="ghost" onClick={() => remove(i)}>
                Remover item {i + 1}
              </Button>
            )}
          </fieldset>
        ))}
        <Button type="button" variant="outline" onClick={() => append(blankItem)}>
          Adicionar item
        </Button>
      </fieldset>
      <Refusals products={products} />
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
  products,
  orders,
}: {
  index: number;
  products: C.VaccineProduct[];
  orders: C.StockReceiptOrderItemOption[];
}) {
  const { control } = useFormContext(),
    item = useWatch({ control, name: `items.${i}` }) as z.input<typeof receiptFormSchema>["items"][number];
  const p = products.find((p) => p.id === item.productId),
    doses = p && item.commercialUnit ? item.quantity * C.dosesPerCommercialUnit(item.commercialUnit, p) : 0;
  const orderItems = orders.filter((v) => v.productId === item.productId);
  const { setValue } = useFormContext();
  useEffect(() => {
    if (item.orderItemId && (item.isBonus || !orderItems.some((v) => v.itemId === item.orderItemId)))
      setValue(`items.${i}.orderItemId`, null);
  }, [item.orderItemId, item.isBonus, orderItems, i, setValue]);
  const costResult = costsSchema.safeParse(item.costs);
  let cost = 0n,
    ticks = 0n,
    variance: number | null = null;
  if (costResult.success && Number.isSafeInteger(doses) && doses > 0) {
    cost = C.acquisitionCostCents(costResult.data);
    ticks = C.costPerDoseTicks(cost, doses);
    const oi = orderItems.find((v) => v.itemId === item.orderItemId);
    if (oi) variance = C.priceVariancePercent(ticks, C.unitPriceToTicks(oi.packPrice) / BigInt(oi.dosesPerPack));
  }
  const costText = C.centsToMoney(cost),
    tickText = C.ticksToUnitPrice(ticks);
  return (
    <>
      <Field name={`items.${i}.productId`} label="Apresentação" options={optionsFor(products)} />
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
        Conversão: {doseLabel(doses)}
        {p && item.commercialUnit
          ? ` (${C.dosesPerCommercialUnit(item.commercialUnit, p)} doses por unidade comercial)`
          : ""}
      </p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Object.entries(costLabels).map(([key, label]) => (
          <Field key={key} name={`items.${i}.costs.${key}`} label={label} type="money" />
        ))}
      </div>
      <p>
        Custo de aquisição:{" "}
        {C.MoneyValueSchema.safeParse(costText).success ? formatMoney(costText) : "Valor fora do limite"} · Por dose:{" "}
        {C.UnitPriceValueSchema.safeParse(tickText).success ? formatMoney(tickText, 4) : "Valor fora do limite"}
      </p>
      {variance !== null && <p>Variação sobre o pedido: {variance.toLocaleString("pt-BR")}%</p>}
      {variance !== null && variance > 5 && (
        <Notice>Preço acima do pedido em mais de 5%. Confira antes de receber.</Notice>
      )}
      <ReceiptLots index={i} />
      <Check name={`items.${i}.confirmShortExpiry`} label="Confirmar validade curta (menos de 30 dias)" />
    </>
  );
}
function ReceiptLots({ index }: { index: number }) {
  const { control } = useFormContext(),
    { fields, append, remove } = useFieldArray({ control, name: `items.${index}.lots` });
  return (
    <fieldset className="space-y-4">
      <legend className="font-semibold">Lotes do item {index + 1}</legend>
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
