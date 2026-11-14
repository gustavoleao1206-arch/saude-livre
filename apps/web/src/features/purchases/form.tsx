"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LicenseBadge } from "@/features/suppliers/suppliers";
import {
  allPages,
  Field,
  Filter,
  Notice,
  SupplyError,
  SupplyForm,
  SupplyPage,
  useLoad,
  useSupplies,
  useDebounced,
} from "./shared";
import { brazilianMoneySchema, formatMoney, moneyInput, parseBrazilianMoney } from "./money";
const totalLimitMessage = "Total acima do máximo aceito (R$ 999.999.999.999,99): reduza as quantidades ou os preços";
const formSchema = C.PurchaseOrderCreateRequestSchema.extend({
  items: C.PurchaseOrderItemRequestSchema.extend({ packPrice: brazilianMoneySchema(4) })
    .array()
    .min(1, "Inclua ao menos um item")
    .max(50, "Use no máximo 50 itens")
    .refine((items) => C.hasNoDuplicates(items.map((i) => i.productId)), "Cada apresentação aparece uma vez")
    .superRefine((items, ctx) => {
      if (!items.every((i) => Number.isInteger(i.packs) && i.packs > 0 && C.UNIT_PRICE_PATTERN.test(i.packPrice)))
        return;
      const total = C.centsToMoney(items.reduce((sum, i) => sum + C.lineTotalCents(i.packs, i.packPrice), 0n));
      if (!C.MoneyValueSchema.safeParse(total).success) ctx.addIssue({ code: "custom", message: totalLimitMessage });
    }),
});
export function PurchaseFormPage({ id }: { id?: string }) {
  return (
    <SupplyPage title={id ? "Editar rascunho" : "Novo pedido"} permission="purchases.write">
      <PurchaseFormLoader id={id} />
    </SupplyPage>
  );
}
function PurchaseFormLoader({ id }: { id?: string }) {
  const { purchases } = useSupplies();
  const load = useLoad(useCallback(() => (id ? purchases.get(id) : Promise.resolve(null)), [purchases, id]));
  if (load.loading && load.data === undefined) return <p role="status">Carregando pedido…</p>;
  if (load.error && load.data === undefined) return <SupplyError error={load.error} reload={load.reload} />;
  if (load.data && load.data.status !== "draft")
    return (
      <Notice>
        Somente rascunhos podem ser editados.{" "}
        <Link className="underline" href={`/compras/${id}`}>
          Voltar ao pedido
        </Link>
      </Notice>
    );
  return (
    <>
      <SupplyError error={load.error} reload={load.reload} />
      {load.loading && <p role="status">Atualizando pedido…</p>}
      <PurchaseForm key={load.data?.version ?? "new"} order={load.data ?? undefined} onReload={load.reload} />
    </>
  );
}
export function PurchaseForm({ order, onReload }: { order?: C.PurchaseOrder; onReload: () => void }) {
  const [blocked, setBlocked] = useState(false);
  const session = useSession();
  const { purchases, suppliers, catalog } = useSupplies();
  const router = useRouter();
  const sellers = useLoad(
    useCallback(async () => {
      const rows = await allPages((cursor) => suppliers.list({ status: "active", cursor, limit: 100 }));
      if (order && !rows.some((s) => s.id === order.supplier.id)) {
        const page = await suppliers.list({ q: order.supplier.cnpj, limit: 5 });
        const current = page.items.find((s) => s.id === order.supplier.id);
        if (current) rows.push(current);
      }
      return rows;
    }, [suppliers, order]),
  );
  const products = useLoad(
    useCallback(async () => {
      const rows = await allPages((cursor) => catalog.listProducts({ status: "active", cursor, limit: 100 }));
      for (const item of order?.items ?? []) {
        if (!rows.some((p) => p.id === item.productId)) rows.push(await catalog.getProduct(item.productId));
      }
      return rows;
    }, [catalog, order]),
  );
  return (
    <>
      <Link className="text-link underline" href={order ? `/compras/${order.id}` : "/compras"}>
        Voltar
      </Link>
      <SupplyError error={sellers.error} reload={sellers.reload} />
      <SupplyError error={products.error} reload={products.reload} />
      {products.loading && <p role="status">Carregando apresentações…</p>}
      <div className="surface p-4 sm:p-6">
        <SupplyForm
          preventUnchanged={!!order}
          disabled={blocked || sellers.loading || !!sellers.error || products.loading || !!products.error}
          schema={formSchema}
          defaults={
            order
              ? {
                  unitId: order.unitId,
                  supplierId: order.supplier.id,
                  notes: order.notes,
                  expectedOn: order.expectedOn,
                  items: order.items.map((i) => ({
                    productId: i.productId,
                    packs: i.packs,
                    packPrice: moneyInput(i.packPrice),
                  })),
                }
              : {
                  unitId: session.activeUnitId,
                  supplierId: "",
                  notes: "",
                  expectedOn: "",
                  items: [{ productId: "", packs: 1, packPrice: "" }],
                }
          }
          label={order ? "Salvar rascunho" : "Criar pedido"}
          onReload={onReload}
          onSave={async (data) => {
            const saved = order
              ? await purchases.update(order.id, {
                  ...(data.supplierId !== order.supplier.id ? { supplierId: data.supplierId } : {}),
                  ...(JSON.stringify(data.items) !==
                  JSON.stringify(
                    order.items.map((i) => ({
                      productId: i.productId,
                      packs: i.packs,
                      packPrice: C.ticksToUnitPrice(C.unitPriceToTicks(i.packPrice)),
                    })),
                  )
                    ? { items: data.items }
                    : {}),
                  notes: data.notes,
                  expectedOn: data.expectedOn,
                  version: order.version,
                })
              : await purchases.create(data);
            router.push(`/compras/${saved.id}`);
          }}
        >
          <PurchaseFields
            sellers={sellers.data ?? []}
            products={products.data ?? []}
            order={order}
            onBlockingChange={setBlocked}
          />
        </SupplyForm>
      </div>
    </>
  );
}
function PurchaseFields({
  sellers,
  products,
  order,
  onBlockingChange,
}: {
  sellers: C.SupplierListItem[];
  products: C.VaccineProduct[];
  order?: C.PurchaseOrder;
  onBlockingChange: (blocked: boolean) => void;
}) {
  const session = useSession();
  const form = useFormContext();
  const unitId = useWatch({ name: "unitId" });
  const supplierId = useWatch({ name: "supplierId" });
  const seller = sellers.find((s) => s.id === supplierId);
  const fields = useFieldArray({ control: form.control, name: "items" });
  const items = useWatch({ name: "items" }) as { productId: string; packs: number; packPrice: string }[];
  const total = items.reduce((sum, i) => {
    try {
      return sum + C.lineTotalCents(i.packs, parseBrazilianMoney(i.packPrice, 4));
    } catch {
      return sum;
    }
  }, 0n);
  const totalValue = C.centsToMoney(total);
  const totalAboveLimit = !C.MoneyValueSchema.safeParse(totalValue).success;
  const blocking =
    supplierId !== order?.supplier.id &&
    !!seller &&
    (seller.status !== "active" || C.isSupplierLicenseBlocking(seller.licenseStatus));
  useEffect(() => onBlockingChange(blocking || totalAboveLimit), [blocking, totalAboveLimit, onBlockingChange]);
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="unitId"
          label="Unidade"
          options={Object.fromEntries(session.units.map((u) => [u.id, u.name]))}
          disabled={!!order}
          required
        />
        <label className="grid gap-2 text-sm font-medium">
          CNPJ comprador
          <Input
            readOnly
            className="h-11 rounded-lg border bg-muted px-3"
            value={C.formatCnpj(session.units.find((u) => u.id === unitId)?.legalEntityCnpj ?? "")}
          />
        </label>
        <Field
          name="supplierId"
          label="Fornecedor"
          options={{
            ...(order ? { [order.supplier.id]: order.supplier.name } : {}),
            ...Object.fromEntries(
              sellers.map((s) => [
                s.id,
                `${s.tradeName ?? s.corporateName}${s.status === "inactive" ? " (desativado)" : ""}`,
              ]),
            ),
          }}
          required
        />
        <Field name="expectedOn" label="Previsão de entrega" type="date" />
      </div>
      {seller && <LicenseBadge status={seller.licenseStatus} />}
      <div className="space-y-4">
        <h2 className="text-lg font-semibold">Itens do pedido</h2>
        {fields.fields.map((field, index) => (
          <fieldset key={field.id} className="min-w-0 space-y-4 rounded-xl border p-4">
            <legend className="px-2 font-medium">Item {index + 1}</legend>
            <ProductFields index={index} products={products} />
            <Button
              type="button"
              variant="outline"
              disabled={fields.fields.length === 1}
              onClick={() => fields.remove(index)}
            >
              Remover item {index + 1}
            </Button>
          </fieldset>
        ))}
        {form.formState.errors.items && (
          <p role="alert" className="text-sm text-danger">
            {String(form.formState.errors.items.message ?? "Confira os campos dos itens.")}
          </p>
        )}
        <Button
          type="button"
          variant="outline"
          disabled={fields.fields.length >= 50}
          onClick={() => fields.append({ productId: "", packs: 1, packPrice: "" })}
        >
          Adicionar item
        </Button>
        <p className="text-sm text-muted-foreground">De 1 a 50 apresentações, sem repetição.</p>
      </div>
      <Field name="notes" label="Observações" type="textarea" />
      <p className="text-xl font-semibold" aria-live="polite">
        Total do pedido: {totalAboveLimit ? "—" : formatMoney(totalValue)}
      </p>
      {totalAboveLimit && (
        <p role="alert" className="text-danger">
          {totalLimitMessage}
        </p>
      )}
      {(blocking || seller?.status === "inactive") && (
        <p role="alert" className="text-danger">
          {seller?.status === "inactive"
            ? "Fornecedor desativado: reative-o ou escolha outro"
            : "Atualize a licença do fornecedor antes de criar ou enviar o pedido."}
        </p>
      )}
    </>
  );
}
function ProductFields({ index, products }: { index: number; products: C.VaccineProduct[] }) {
  const [q, setQ] = useState("");
  const id = useWatch({ name: `items.${index}.productId` }) as string;
  const packs = useWatch({ name: `items.${index}.packs` }) as number;
  const price = useWatch({ name: `items.${index}.packPrice` }) as string;
  const query = useDebounced(q);
  const normalized = C.normalizeCatalogName(query);
  const digits = query.replace(/\D/g, "");
  const results = products.filter(
    (p) =>
      p.status === "active" &&
      (!query ||
        (!!normalized && [p.tradeName, p.manufacturer].some((v) => C.normalizeCatalogName(v).includes(normalized))) ||
        (digits.length >= 4 && [p.gtin, p.anvisaRegistration].some((v) => v?.includes(digits)))),
  );
  const p = products.find((p) => p.id === id);
  const options = Object.fromEntries(results.map((p) => [p.id, `${p.tradeName} · ${p.manufacturer}`]));
  if (p) options[p.id] = `${p.tradeName} · ${p.manufacturer}`;
  let total = "—";
  try {
    total = formatMoney(C.centsToMoney(C.lineTotalCents(packs, parseBrazilianMoney(price, 4))));
  } catch {}
  return (
    <>
      <Filter label={`Buscar apresentação do item ${index + 1}`} value={q} onChange={setQ} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field
          name={`items.${index}.productId`}
          label={`Apresentação do item ${index + 1}`}
          options={options}
          required
        />
        <Field name={`items.${index}.packs`} label={`Embalagens do item ${index + 1}`} type="number" required />
        <Field
          name={`items.${index}.packPrice`}
          label={`Preço por embalagem do item ${index + 1}`}
          type="money"
          help="Em reais, no formato 1.234,50; até 4 casas decimais (ex.: 123,4567)."
          required
        />
      </div>
      <p className="text-sm text-muted-foreground">
        Doses por embalagem: {p ? p.dosesPerVial * p.vialsPerPack : "—"} · Total da linha: {total}
      </p>
    </>
  );
}
