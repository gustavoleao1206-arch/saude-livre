"use client";
import { PackageSalePreview } from "@/features/packages/sale-preview";
import { PackageWarnings } from "@/features/packages/shared";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput, withSaleFieldErrors } from "@/features/sales/validation";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useState, Suspense } from "react";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProblemError } from "@/lib/api/problem";
import {
  CommercePage,
  useCommerce,
  useLoad,
  LoadState,
  allPages,
  Field,
  PersonField,
  Section,
  Notice,
  Result,
  formatMoney,
  moneyInput,
  brazilianMoneySchema,
} from "./shared";
import { SaleActions } from "./detail";
import { useFrontDesk } from "./rollout";
import { usePackageWorkspace } from "@/features/packages/rollout";
import { ReviewQuote, PackageStart, type ChosenOffer } from "@/features/packages/offer-checkout";
import { CatalogReturn, catalogArrival } from "@/features/catalog/workspace/arrival";
import { QuickSale } from "./quick-sale";
import { choiceRequest, savedChoice, type ContractChoice } from "@/features/packages/contract/choice";
import { PartiesField } from "@/features/packages/contract/field";
import { usePatientRedesign } from "@/features/patients/redesign/rollout";

export const discountInput = z
  .object({ kind: C.DiscountKindSchema, value: brazilianMoneySchema() })
  .transform((v) => (v.value === "0.00" ? null : v))
  .nullable();
export const itemInput = z
  .object({
    sourceAppointmentItemId: C.UuidSchema.optional(),
    packageQuote: C.PackageQuoteSchema.optional(),
    itemKind: C.SaleItemKindSchema,
    itemId: z.string(),
    beneficiaryPersonId: z
      .string()
      .nullable()
      .transform((v) => v || null),
    quantity: z.number().int().min(1).max(C.MAX_DOSES_PER_ITEM),
    intent: z
      .string()
      .nullable()
      .transform((v) => v || null),
    discount: discountInput,
    /** (ADR-0065) Só existe com a ficha nova; sem ela, o servidor mantém as escolhas gravadas. */
    parties: z.custom<ContractChoice>().nullish(),
  })
  .transform(({ parties, ...v }) =>
    parties === undefined || v.itemKind !== "package"
      ? v
      : { ...v, parties: choiceRequest(parties, v.beneficiaryPersonId) },
  )
  .transform((v) =>
    v.itemKind === "service"
      ? { ...v, beneficiaryPersonId: null, intent: null }
      : v.itemKind === "package"
        ? { ...v, quantity: 1, intent: null }
        : v,
  )
  .transform(contractInput(C.SaleItemRequestSchema));
const formSchema = z.object({
  customerKind: C.SaleCustomerKindSchema.default("person"),
  contractId: z.string().default(""),
  payerPersonId: z.string(),
  items: z.array(itemInput),
  saleDiscount: discountInput,
  notes: z.string().transform((v) => v || null),
});
export function newItem() {
  return {
    itemKind: "vaccine",
    itemId: "",
    beneficiaryPersonId: "",
    quantity: 1,
    intent: "scheduled",
    discount: { kind: "percent", value: "0,00" },
  };
}
function discountDefaults(discount?: C.Sale["saleDiscount"]) {
  return discount
    ? {
        kind: discount.kind,
        value: discount.kind === "percent" ? discount.value.replace(".", ",") : moneyInput(discount.value),
      }
    : { kind: "percent", value: "0,00" };
}
export function draftDefaults(sale?: C.Sale, contracting = false) {
  return {
    customerKind: sale?.customerKind ?? "person",
    contractId: sale?.company?.contractId ?? "",
    payerPersonId: sale?.payer?.personId ?? "",
    items: sale?.items.map((i) => ({
      ...(i.packageQuote && { packageQuote: i.packageQuote }),
      ...(i.sourceAppointmentItemId && { sourceAppointmentItemId: i.sourceAppointmentItemId }),
      itemKind: i.itemKind,
      itemId: i.itemId,
      beneficiaryPersonId: i.beneficiary?.personId ?? "",
      quantity: i.quantity,
      intent: i.intent ?? "",
      discount: discountDefaults(i.discount),
      ...(contracting && i.package && { parties: savedChoice(i) }),
    })) ?? [newItem()],
    saleDiscount: discountDefaults(sale?.saleDiscount),
    notes: sale?.notes ?? "",
  };
}
export function SaleFormPage({ id }: { id?: string }) {
  const desk = useFrontDesk();
  const packages = usePackageWorkspace();
  const form = (offer?: ChosenOffer) =>
    desk ? <QuickSale id={id} offer={offer} /> : <SaleEditor id={id} offer={offer} />;
  return (
    <CommercePage title={id ? "Editar rascunho" : "Nova venda"} permission="sales.write">
      {packages && !id ? (
        <Suspense fallback={<p>Carregando venda…</p>}>
          <PackageStart>{form}</PackageStart>
        </Suspense>
      ) : (
        form()
      )}
    </CommercePage>
  );
}
function SaleEditor({ id, offer }: { id?: string; offer?: ChosenOffer }) {
  const { sales, unitId, session } = useCommerce();
  const contracting = usePatientRedesign();
  const arrival = catalogArrival(useSearchParams(), session);
  const state = useLoad(useCallback(async () => (id ? sales.get(id) : null), [sales, id]));
  const prices = useLoad(useCallback(() => sales.currentPrices({ unitId }), [sales, unitId]));
  const [saved, setSaved] = useState<C.Sale | null>(null),
    [result, setResult] = useState("");
  const sale = saved ?? state.data ?? undefined;
  const unpriced =
    !id &&
    !!arrival?.vaccineId &&
    !!prices.data &&
    !prices.data.items.some((p) => p.itemKind === "vaccine" && p.itemId === arrival.vaccineId);
  return (
    <>
      {!id && <CatalogReturn arrival={arrival} />}
      {unpriced && <Notice>A vacina do catálogo está sem preço nesta unidade e não entrou na venda.</Notice>}
      <LoadState state={state} />
      <LoadState state={prices} />
      <Result>{result}</Result>
      {!state.loading &&
        !state.error &&
        prices.data &&
        (sale && sale.status !== "draft" ? (
          <>
            <Notice>
              {C.SALE_STATUS_LABELS[sale.status]} · {formatMoney(sale.total)}
            </Notice>
            <Link className="underline" href={`/vendas/${sale.id}`}>
              Abrir detalhes da venda
            </Link>
          </>
        ) : (
          <>
            <SupplyForm
              key={`${sale?.id ?? "new"}:${sale?.version ?? 0}:${prices.data.items.map((p) => p.price).join()}`}
              schema={formSchema}
              defaults={
                !sale && offer
                  ? {
                      ...draftDefaults(),
                      items: [
                        { ...newItem(), itemKind: "package", itemId: offer.id, packageQuote: offer.quote, intent: "" },
                      ],
                    }
                  : !sale && arrival?.vaccineId && !unpriced
                    ? { ...draftDefaults(), items: [{ ...newItem(), itemId: arrival.vaccineId }] }
                    : draftDefaults(sale, contracting)
              }
              label={result.startsWith("A tabela mudou") ? "Gravar o rascunho de novo" : "Salvar rascunho"}
              onSave={async (v) => {
                const input = {
                  ...v,
                  payerPersonId: v.customerKind === "company" ? null : v.payerPersonId,
                  contractId: v.customerKind === "company" ? v.contractId : null,
                };
                const r = sale
                  ? await withSaleFieldErrors(sales.update(sale.id, { ...input, version: sale.version }))
                  : await withSaleFieldErrors(sales.create({ ...input, unitId }));
                setSaved(r);
                setResult("Rascunho salvo. Confira os valores antes de confirmar a venda.");
              }}
            >
              <SaleCustomerFields sale={sale} prices={prices.data.items} limit={prices.data.discountLimitPercent} />
              <Field name="notes" label="Observações" type="textarea" />
            </SupplyForm>
            {sale && (
              <SaleActions
                sale={sale}
                onChange={(r) => {
                  setSaved(r);
                  setResult(C.SALE_STATUS_LABELS[r.status]);
                }}
                onPriceChange={() => {
                  prices.reload();
                  setResult(
                    "A tabela mudou. Os preços atuais foram recarregados. Revise os valores, salve o rascunho e confirme novamente.",
                  );
                }}
              />
            )}
          </>
        ))}
    </>
  );
}
export function ItemsFields({
  prices,
  name = "items",
  initialItems,
  initialPayer,
  company = false,
  excludePackages = false,
}: {
  prices: C.SaleCurrentPrice[];
  name?: string;
  initialItems?: C.SaleItem[];
  initialPayer?: C.Sale["payer"];
  company?: boolean;
  excludePackages?: boolean;
}) {
  const { control } = useFormContext();
  const { fields, append, remove } = useFieldArray({ control, name });
  return (
    <Section title="Itens da venda">
      {fields.map((f, i) => (
        <fieldset key={f.id} className="space-y-4 rounded-lg border p-4">
          <legend className="px-2 font-medium">Item {i + 1}</legend>
          <ItemFields
            company={company}
            excludePackages={excludePackages}
            prices={prices}
            prefix={`${name}.${i}`}
            initialPerson={initialItems?.[i]?.beneficiary}
            initialPayer={initialPayer}
          />
          <Button type="button" variant="outline" disabled={fields.length === 1} onClick={() => remove(i)}>
            Remover item {i + 1}
          </Button>
        </fieldset>
      ))}
      <Button
        type="button"
        variant="outline"
        disabled={fields.length >= C.MAX_SALE_ITEMS}
        onClick={() => append(newItem())}
      >
        Adicionar item
      </Button>
    </Section>
  );
}
function ItemFields({
  prices,
  prefix,
  initialPerson,
  initialPayer,
  company = false,
  excludePackages = false,
}: {
  prices: C.SaleCurrentPrice[];
  prefix: string;
  initialPerson?: C.SaleItem["beneficiary"];
  initialPayer?: C.Sale["payer"];
  company?: boolean;
  excludePackages?: boolean;
}) {
  const { control, setValue } = useFormContext();
  const contracting = usePatientRedesign();
  const packageQuote = useWatch({ control, name: prefix + ".packageQuote" }) as C.PackageQuote | undefined;
  const kind = useWatch({ control, name: prefix + ".itemKind" });
  const itemId = useWatch({ control, name: `${prefix}.itemId` });
  const p = prices.find((p) => p.itemId === itemId && p.itemKind === kind);
  return (
    <>
      <fieldset disabled={!!packageQuote} className="grid gap-3 sm:grid-cols-2">
        <Field
          name={prefix + ".itemKind"}
          label="Tipo do item"
          options={
            company || excludePackages
              ? { vaccine: C.SALE_ITEM_KIND_LABELS.vaccine, service: C.SALE_ITEM_KIND_LABELS.service }
              : C.SALE_ITEM_KIND_LABELS
          }
        />
        <Field
          name={`${prefix}.itemId`}
          label={kind === "package" ? "Pacote" : "Vacina ou serviço"}
          options={Object.fromEntries(prices.filter((p) => p.itemKind === kind).map((p) => [p.itemId, p.itemName]))}
        />
      </fieldset>
      {packageQuote && (
        <ReviewQuote
          model={itemId}
          quote={packageQuote}
          accept={(q) => setValue(prefix + ".packageQuote", q, { shouldDirty: true })}
        />
      )}
      {p ? (
        <p>
          {company ? "Preço fixo do contrato:" : "Preço vigente:"} <strong>{formatMoney(p.price)}</strong> por{" "}
          {kind === "package" ? "pacote" : "dose/unidade"} ·{" "}
          {company ? "Preço não editável" : p.source === "unit" ? "Tabela da unidade" : "Tabela da rede"}
        </p>
      ) : (
        <Notice>
          Selecione um item com preço vigente. Itens sem preço precisam ser cadastrados em Preços e serviços.
        </Notice>
      )}
      {kind === "package" ? (
        <>
          <p>Quantidade: 1 pacote</p>
          {itemId && <PackageSalePreview id={itemId} prices={prices} />}
        </>
      ) : (
        <Field name={`${prefix}.quantity`} label="Quantidade em doses / unidades" type="number" />
      )}
      {kind === "vaccine" || kind === "package" ? (
        <>
          {company && (
            <p className="text-sm text-muted-foreground">
              Beneficiário opcional. Sem identificação, o direito fica com a empresa.
            </p>
          )}
          <PersonField
            name={`${prefix}.beneficiaryPersonId`}
            label="Beneficiário"
            beneficiary
            initialPerson={initialPerson}
          />
          {contracting && kind === "package" && !excludePackages && (
            <PartiesField prefix={prefix} known={[initialPerson, initialPayer]} />
          )}
          {kind === "vaccine" && (
            <Field name={`${prefix}.intent`} label="Quando aplicar" options={C.SALE_ITEM_INTENT_LABELS} />
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">Serviço não precisa de beneficiário.</p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          name={`${prefix}.discount.kind`}
          label="Desconto do item: tipo"
          options={{ percent: "Percentual (%)", amount: "Valor (R$)" }}
        />
        <DiscountValue name={`${prefix}.discount`} label="Desconto do item" />
      </div>
    </>
  );
}
function SalePreview({ prices, discountLimitPercent }: { prices: C.SaleCurrentPrice[]; discountLimitPercent: string }) {
  const { control } = useFormContext();
  const values = useWatch({ control });
  const parsed = formSchema.safeParse(values);
  if (!parsed.success)
    return (
      <p className="text-sm text-muted-foreground">Preencha os itens para calcular o total e o percentual efetivo.</p>
    );
  let gross = 0n,
    discount = 0n;
  for (const i of parsed.data.items) {
    const p = prices.find((p) => p.itemId === i.itemId && p.itemKind === i.itemKind);
    if (!p) return null;
    const line = C.moneyToCents(p.price) * BigInt(i.itemKind === "package" ? 1 : i.quantity);
    gross += line;
    discount += i.discount
      ? i.discount.kind === "amount"
        ? C.moneyToCents(i.discount.value)
        : C.percentOfCents(line, i.discount.value)
      : 0n;
  }
  if (discount > gross) return <Notice>O desconto dos itens ultrapassa o total bruto.</Notice>;
  const d = parsed.data.saleDiscount;
  const saleDiscount = d
    ? d.kind === "amount"
      ? C.moneyToCents(d.value)
      : C.percentOfCents(gross - discount, d.value)
    : 0n;
  discount += saleDiscount;
  if (discount > gross) return <Notice>O desconto da venda ultrapassa o total disponível.</Notice>;
  const effective = C.effectiveDiscountPercent(discount, gross);
  return (
    <Section title="Resumo da venda">
      <p>Bruto: {formatMoney(C.centsToMoney(gross))}</p>
      <p>
        Desconto: {formatMoney(C.centsToMoney(discount))} · percentual efetivo {effective.replace(".", ",")} %
      </p>
      <p className="text-xl font-semibold">Total: {formatMoney(C.centsToMoney(gross - discount))}</p>
      {gross > 0n && gross === discount ? (
        <Notice>Cortesia: sempre exige aprovação de outra pessoa.</Notice>
      ) : discount > 0n ? (
        discount * 10_000n > gross * C.percentToBasisPoints(discountLimitPercent) ? (
          <Notice>
            Desconto de {effective.replace(".", ",")} % acima da sua alçada ({discountLimitPercent.replace(".", ",")}{" "}
            %): ao confirmar, a venda vai para aprovação de outra pessoa.
          </Notice>
        ) : (
          <p className="text-sm text-muted-foreground">
            Dentro da sua alçada ({discountLimitPercent.replace(".", ",")} %).
          </p>
        )
      ) : null}
    </Section>
  );
}
export function PriceChanged({ error, onReload }: { error: unknown; onReload: () => void }) {
  return error instanceof ProblemError && error.code === "sale.price_changed" ? (
    <Notice>
      A tabela de preços mudou.{" "}
      <Button onClick={onReload} variant="outline">
        Recarregar preços
      </Button>
    </Notice>
  ) : null;
}

function DiscountValue({ name, label }: { name: string; label: string }) {
  const kind = useWatch({ name: `${name}.kind` });
  return (
    <Field
      name={`${name}.value`}
      label={label}
      type="money"
      help={kind === "percent" ? "Informe o percentual, com até duas casas decimais." : undefined}
    />
  );
}

function SaleCustomerFields({ sale, prices, limit }: { sale?: C.Sale; prices: C.SaleCurrentPrice[]; limit: string }) {
  const { companies, can, unitId } = useCommerce();
  const { control } = useFormContext();
  const kind = useWatch({ control, name: "customerKind" }),
    contractId = useWatch({ control, name: "contractId" });
  const contracts = useLoad(
    useCallback(
      () =>
        can("companies.read")
          ? allPages((cursor) => companies.contracts({ unitId, status: "active", cursor }))
          : Promise.resolve([]),
      [companies, can, unitId],
    ),
  );
  const detail = useLoad(
    useCallback(
      () => (kind === "company" && contractId ? companies.contract(contractId) : Promise.resolve(null)),
      [companies, kind, contractId],
    ),
  );
  const current =
    kind === "company"
      ? (detail.data?.prices ?? []).map((p) => ({
          ...p,
          source: "network" as const,
          validFrom: detail.data!.createdAt,
          unitPriceOlderThanNetwork: false,
        }))
      : prices;
  return (
    <>
      <Field
        name="customerKind"
        label="Cliente da venda"
        disabled={!!sale}
        options={can("companies.read") ? C.SALE_CUSTOMER_KIND_LABELS : { person: C.SALE_CUSTOMER_KIND_LABELS.person }}
      />
      {sale && <Notice>O tipo de cliente e o contrato não mudam no rascunho. Para trocar, crie outra venda.</Notice>}
      {kind === "company" ? (
        <>
          <LoadState state={contracts} />
          <Field
            name="contractId"
            label="Contrato ativo da unidade"
            disabled={!!sale}
            options={{
              ...Object.fromEntries(
                (contracts.data ?? [])
                  .filter((c) => c.inForce && c.payer === "company")
                  .map((c) => [c.id, `Contrato nº ${c.number} · ${c.company.corporateName}`]),
              ),
              ...(sale?.company
                ? {
                    [sale.company.contractId]:
                      `Contrato nº ${sale.company.contractNumber} · ${sale.company.corporateName}`,
                  }
                : {}),
            }}
          />
          <LoadState state={detail} />
          <Notice>
            Somente os itens do contrato, com preço fixo. A confirmação gera a fatura; o recebimento é feito pelo
            Financeiro.
          </Notice>
        </>
      ) : (
        <PersonField name="payerPersonId" label="Pagador" initialPerson={sale?.payer} />
      )}
      {sale?.items
        .filter((i) => current.some((p) => p.itemId === i.itemId && p.price !== i.listPrice))
        .map((i) => (
          <Notice key={i.id}>
            {i.itemName}: preço salvo {formatMoney(i.listPrice)} → vigente{" "}
            {formatMoney(current.find((p) => p.itemId === i.itemId)!.price)}. Revise e salve antes de confirmar.
          </Notice>
        ))}
      {sale?.items
        .filter((i) => i.package)
        .map((i) => (
          <PackageWarnings key={i.id} item={i} />
        ))}
      <ItemsFields
        prices={current}
        initialItems={sale?.items}
        initialPayer={sale?.payer}
        company={kind === "company"}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          name="saleDiscount.kind"
          label="Desconto na venda: tipo"
          options={{ percent: "Percentual (%)", amount: "Valor (R$)" }}
        />
        <DiscountValue name="saleDiscount" label="Desconto na venda" />
      </div>
      <SalePreview prices={current} discountLimitPercent={limit} />
    </>
  );
}
