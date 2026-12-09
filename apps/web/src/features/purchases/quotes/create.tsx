"use client";
import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { useFieldArray, useFormContext } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { allPages, Field, Filter, SupplyPage, useLoad, useSupplies } from "../shared";
import { QuoteForm, ResourceState, useQuotes } from "./common";

export function QuoteCreatePage() {
  return (
    <SupplyPage title="Nova cotação" permission="purchases.write">
      <QuoteCreateForm />
    </SupplyPage>
  );
}
export function QuoteCreateForm({ initialItems = [] }: { initialItems?: { productId: string; packs: number }[] }) {
  const session = useSession();
  const api = useQuotes();
  const router = useRouter();
  const { catalog, suppliers } = useSupplies();
  const data = useLoad(
    useCallback(
      async () => ({
        products: await allPages((cursor) => catalog.listProducts({ status: "active", cursor, limit: 100 })),
        suppliers: await allPages((cursor) => suppliers.list({ status: "active", cursor, limit: 100 })),
      }),
      [catalog, suppliers],
    ),
  );
  return (
    <>
      <ResourceState state={data} />
      <p>Unidade ativa: {session.units.find((u) => u.id === session.activeUnitId)?.name}</p>
      <p>O envio aos fornecedores é feito por você (e-mail ou WhatsApp): o sistema não envia.</p>
      {data.data && !data.error && (
        <QuoteForm
          schema={C.PurchaseQuoteCreateRequestSchema}
          defaults={{
            unitId: session.activeUnitId,
            title: "",
            notes: "",
            respondBy: "",
            supplierIds: [],
            items: initialItems.length ? initialItems : [{ productId: "", packs: 1 }],
          }}
          label="Criar cotação"
          onSave={async (v) => {
            const quote = await api.create(v);
            router.push(`/compras/cotacoes/${quote.id}`);
          }}
        >
          <Field name="title" label="Título" />
          <Field name="respondBy" label="Prazo de resposta" type="date" />
          <CreateFields products={data.data.products} suppliers={data.data.suppliers} />
          <Field name="notes" label="Observações" type="textarea" />
        </QuoteForm>
      )}
    </>
  );
}
function CreateFields({ products, suppliers }: { products: C.VaccineProduct[]; suppliers: C.SupplierListItem[] }) {
  const form = useFormContext();
  const { fields, append, remove } = useFieldArray({ control: form.control, name: "items" });
  const selected = (form.watch("supplierIds") ?? []) as string[];
  const [productSearch, setProductSearch] = useState("");
  const [supplierSearch, setSupplierSearch] = useState("");
  const chosen = (form.watch("items") ?? []) as { productId: string }[];
  const options = products.filter(
    (p) =>
      chosen.some((i) => i.productId === p.id) ||
      `${p.tradeName} ${p.vaccineName} ${p.manufacturer}`
        .toLocaleLowerCase("pt-BR")
        .includes(productSearch.toLocaleLowerCase("pt-BR")),
  );
  return (
    <>
      <Filter label="Buscar apresentação" value={productSearch} onChange={setProductSearch} />
      {fields.map((f, i) => (
        <fieldset key={f.id} className="min-w-0 space-y-3 rounded-lg border p-3">
          <legend>Item {i + 1}</legend>
          <Field
            name={`items.${i}.productId`}
            label={`Apresentação ${i + 1}`}
            options={Object.fromEntries(
              options.map((p) => [
                p.id,
                `${p.tradeName} · ${p.manufacturer} · ${p.dosesPerVial * p.vialsPerPack} doses/embalagem`,
              ]),
            )}
          />
          <Field name={`items.${i}.packs`} label={`Embalagens ${i + 1}`} type="number" />
          <Button
            className="h-auto min-h-11 max-w-full whitespace-normal"
            type="button"
            variant="ghost"
            disabled={fields.length === 1}
            onClick={() => remove(i)}
          >
            Remover item {i + 1}
          </Button>
        </fieldset>
      ))}
      <Button
        className="h-auto min-h-11 max-w-full whitespace-normal"
        type="button"
        variant="outline"
        disabled={fields.length >= C.PURCHASE_QUOTE_MAX_ITEMS}
        onClick={() => append({ productId: "", packs: 1 })}
      >
        Adicionar item
      </Button>
      <fieldset className="space-y-3">
        <legend>Fornecedores (até {C.PURCHASE_QUOTE_MAX_SUPPLIERS})</legend>
        <Filter label="Buscar fornecedor" value={supplierSearch} onChange={setSupplierSearch} />
        {suppliers
          .filter(
            (s) =>
              selected.includes(s.id) ||
              `${s.tradeName} ${s.corporateName}`
                .toLocaleLowerCase("pt-BR")
                .includes(supplierSearch.toLocaleLowerCase("pt-BR")),
          )
          .map((s) => (
            <label className="flex min-h-11 items-center gap-3" key={s.id}>
              <input
                type="checkbox"
                checked={selected.includes(s.id)}
                disabled={!selected.includes(s.id) && selected.length >= C.PURCHASE_QUOTE_MAX_SUPPLIERS}
                onChange={(e) =>
                  form.setValue(
                    "supplierIds",
                    e.target.checked ? [...selected, s.id] : selected.filter((id) => id !== s.id),
                    { shouldDirty: true },
                  )
                }
              />
              {s.tradeName ?? s.corporateName}
            </label>
          ))}
        {form.formState.errors.supplierIds && (
          <p className="text-danger">{String(form.formState.errors.supplierIds.message)}</p>
        )}
      </fieldset>
    </>
  );
}
