"use client";
// (ADR-0062) Preço novo: escolhe o item (ou já vem escolhido pela linha), mostra o preço de hoje, a diferença em reais
// e em percentual enquanto se digita, e onde e quando o valor novo vale. Nada é gravado antes de "Cadastrar preço".
import { useCallback, useEffect, useRef, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { suggestedPrice, suggestPrice } from "@/features/packages/price-transfer";
import { usePackages } from "@/features/packages/shared";
import { useCommerce, useLoad, LoadState, Field, Notice, brazilianMoneySchema, moneyInput, allPages } from "../shared";
import { ValidityField } from "../validity-field";
import { futureDate, PackagePriceItem } from "../price-parts";
import { SOURCE_LABELS, dateParts, priceDelta, priceText, type PriceRow } from "./model";

export interface PriceStart {
  itemKind: C.SaleItemKind;
  itemId: string;
  scope?: "network" | "unit";
  price?: string;
}
export interface PriceSaved {
  entry: C.SalePriceEntry;
  itemName: string;
  /** A vigência começa depois de agora: o preço de hoje continua até lá. */
  scheduled: boolean;
}

const collator = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });
const byName = (items: readonly { id: string; name: string }[]) =>
  Object.fromEntries([...items].sort((a, b) => collator.compare(a.name, b.name)).map((v) => [v.id, v.name]));

export function NewPriceForm({
  start,
  rows,
  target,
  onDone,
}: {
  start?: PriceStart;
  /** A tabela que está na tela: o preço de hoje e o agendado de cada item, já pela regra da venda. */
  rows: readonly PriceRow[];
  /** O pacote que veio da tela de pacotes, com o valor sugerido. */
  target?: string;
  onDone: (saved: PriceSaved) => void;
}) {
  const { sales, catalog, unitId, session } = useCommerce();
  const packs = usePackages();
  const [suggestion] = useState(() => (target ? suggestedPrice(session, target) : undefined));
  const state = useLoad(
    useCallback(
      async () => ({
        vaccines: await allPages((cursor) => catalog.listVaccines({ status: "active", limit: 100, cursor })),
        services: await allPages((cursor) => sales.services({ status: "active", limit: 100, cursor })),
        // Só para o nome no resumo e no anúncio: sem a lista de pacotes, o formulário continua (a escolha do pacote
        // carrega a sua própria lista).
        packages: await allPages((cursor) => packs.list({ status: "active", limit: 100, cursor })).catch(() => []),
      }),
      [sales, catalog, packs],
    ),
  );
  const schema = z
    .object({
      itemKind: C.SaleItemKindSchema,
      itemId: z.string(),
      scope: z.enum(["network", "unit"]),
      price: brazilianMoneySchema(),
      validFrom: futureDate,
    })
    .transform((v) => ({ ...v, unitId: v.scope === "network" ? null : unitId }))
    .transform(contractInput(C.SalePriceCreateRequestSchema));
  const names = (kind: C.SaleItemKind, id: string) =>
    rows.find((r) => r.itemKind === kind && r.itemId === id)?.itemName ??
    (kind === "vaccine"
      ? state.data?.vaccines
      : kind === "service"
        ? state.data?.services
        : state.data?.packages
    )?.find((v) => v.id === id)?.name ??
    null;
  return (
    <>
      {suggestion && (
        <Notice>Valor sugerido pelo assistente. Confira o pacote, o preço e a unidade antes de cadastrar.</Notice>
      )}
      <LoadState state={state} />
      {state.data && (
        <CommerceForm
          schema={schema}
          defaults={{
            itemKind: start?.itemKind ?? (target ? "package" : "vaccine"),
            itemId: start?.itemId ?? target ?? "",
            scope: start?.scope ?? "unit",
            price: start?.price ? moneyInput(start.price) : suggestion ? moneyInput(suggestion) : "",
            validFrom: "",
          }}
          label="Cadastrar preço"
          onSave={async (v) => {
            const entry = await sales.createPrice(v);
            if (target) suggestPrice(session, target, null);
            onDone({
              entry,
              itemName: names(v.itemKind, v.itemId) ?? "o item",
              scheduled: Date.parse(entry.validFrom) > Date.now(),
            });
          }}
        >
          <div className="grid gap-x-4 gap-y-5 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
            <Field name="itemKind" label="Tipo do item" options={C.SALE_ITEM_KIND_LABELS} />
            <ItemPicker vaccines={state.data.vaccines} services={state.data.services} />
          </div>
          <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
            <ScopeField />
            <Field name="price" label="Novo preço" type="money" />
          </div>
          <ChangeSummary rows={rows} name={names} />
          <ValidityField />
        </CommerceForm>
      )}
    </>
  );
}

function ScopeField() {
  const { session, unitId } = useCommerce();
  const here = session.units.find((u) => u.id === unitId)?.name ?? "unidade ativa";
  return (
    <Field
      name="scope"
      label="Origem do preço"
      options={{ unit: `Só nesta unidade (${here})`, network: "Toda a rede" }}
    />
  );
}

function ItemPicker({ vaccines, services }: { vaccines: C.Vaccine[]; services: C.SaleService[] }) {
  const { control, setValue, getValues } = useFormContext();
  const kind = useWatch({ control, name: "itemKind" }) as C.SaleItemKind | "";
  // Trocar o tipo limpa o item: um id de vacina nunca segue com o tipo "serviço".
  const previous = useRef(kind);
  useEffect(() => {
    if (previous.current !== kind && getValues("itemId")) setValue("itemId", "");
    previous.current = kind;
  }, [kind, getValues, setValue]);
  if (kind === "package") return <PackagePriceItem />;
  return <Field name="itemId" label="Item" options={byName(kind === "service" ? services : vaccines)} />;
}

/** O resumo antes de confirmar: o item, o preço de hoje, o novo, a diferença, onde e quando vale. */
function ChangeSummary({
  rows,
  name,
}: {
  rows: readonly PriceRow[];
  name: (kind: C.SaleItemKind, id: string) => string | null;
}) {
  const { session, unitId, timezone } = useCommerce();
  const { control } = useFormContext();
  const [kind, itemId, scope, price, validFrom] = useWatch({
    control,
    name: ["itemKind", "itemId", "scope", "price", "validFrom"],
  }) as [C.SaleItemKind, string, "network" | "unit", string, string];
  const [now] = useState(() => Date.now());
  if (!kind || !itemId) return null;
  const here = session.units.find((u) => u.id === unitId)?.name ?? "";
  const row = rows.find((r) => r.itemKind === kind && r.itemId === itemId);
  const current = row?.current ?? null;
  const parsed = brazilianMoneySchema().safeParse(price);
  const next = parsed.success ? parsed.data : null;
  // Rede sobre unidade com preço próprio: o valor daqui não muda, então não há diferença a mostrar.
  const keepsOwn = scope === "network" && current?.source === "unit";
  const delta = keepsOwn ? null : priceDelta(current?.price ?? null, next);
  const later = validFrom && Date.parse(validFrom) > now ? dateParts(validFrom, timezone) : null;
  return (
    <div data-price-summary className="space-y-1.5 rounded-lg border bg-muted/40 p-3 text-sm">
      <p className="font-semibold">{name(kind, itemId) ?? "Item escolhido"}</p>
      <p>
        Hoje em {here}:{" "}
        {current ? (
          <>
            <strong className="whitespace-nowrap tabular-nums">{priceText(current.price)}</strong> (
            {current.source === "network" ? "preço da rede" : "preço da unidade"})
          </>
        ) : (
          "sem preço vigente"
        )}
        . {keepsOwn ? "Novo preço da rede" : "Novo"}:{" "}
        <strong className="whitespace-nowrap tabular-nums text-foreground">
          {next ? priceText(next) : "a definir"}
        </strong>
        {delta?.kind === "change" && current && (
          <span className="whitespace-nowrap">
            {" "}
            · diferença {delta.amount}
            {delta.percent ? ` (${delta.percent})` : ""}
          </span>
        )}
        {delta?.kind === "same" && " · igual ao de hoje"}.
      </p>
      <p>
        Vale {scope === "network" ? "em toda a rede" : `só em ${here}`},{" "}
        {later ? `a partir de ${later.date} às ${later.time}` : "a partir de agora"}.
      </p>
      {delta?.kind === "change" && delta.reason && current && <p className="text-muted-foreground">{delta.reason}</p>}
      {!current && (
        <p className="text-muted-foreground">Sem preço vigente para comparar: não há diferença a mostrar.</p>
      )}
      {keepsOwn && (
        <p className="text-muted-foreground">
          {here} tem preço próprio e continua com ele. O preço da rede vale nas unidades sem preço próprio.
        </p>
      )}
      {scope === "unit" && current?.source === "network" && (
        <p className="text-muted-foreground">
          {here} passa a ter preço próprio: os próximos reajustes da rede não mudam o valor aqui.
        </p>
      )}
      {later && current && (
        <p className="text-muted-foreground">
          Até lá, continua valendo {priceText(current.price)} ({SOURCE_LABELS[current.source].toLowerCase()}).
        </p>
      )}
      {row?.scheduled && (
        <p className="text-muted-foreground">
          Já há troca agendada: {priceText(row.scheduled.price)} a partir de{" "}
          {dateParts(row.scheduled.validFrom, timezone).date} às {dateParts(row.scheduled.validFrom, timezone).time}.
        </p>
      )}
    </div>
  );
}
