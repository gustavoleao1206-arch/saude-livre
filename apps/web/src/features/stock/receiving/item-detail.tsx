"use client";
import { useRef, useState, type ReactNode } from "react";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { ChevronRight, CircleCheck, Plus, ScanBarcode, Trash2, TriangleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { CodeReader, readLotNumber } from "../scan/code-reader";
import { costLabels, costsSchema } from "../receipt-review";
import { dateLabel, formatMoney, optionsFor, SupplyBadge, useStock } from "../shared";
import { count, focusClass, number } from "../center/common";
import { byVaccine, useDesk } from "./desk";
import { CheckField, Choices, ExpiryField, fieldId, focusField, MoneyField, RemoteSelect, TextField } from "./fields";
import {
  automaticDoses,
  blankLot,
  dosesOf,
  factorOf,
  redistribute,
  type ItemValue,
  type ReceiptValues,
  type SourceItem,
} from "./form";
import {
  isoExpiry,
  isShort,
  MAX_HOLD_REASON,
  MAX_REASON,
  nextPending,
  noteNumber,
  sourceOf,
  type Line,
  type LineRef,
} from "./model";
import { dataOf } from "./registry";
import { RegisterConsumable, RegisterProduct } from "./register";

const units = ["pack", "vial", "dose"] as const;
const doses = (n: number) => count(n, "dose", "doses");
const matchedBy: Record<C.StockMatchMethod, string> = {
  supplier_code: "código deste fornecedor",
  gtin: "GTIN da nota",
  anvisa: "registro na Anvisa",
};

/** Um item por vez: no computador, ao lado da lista; no celular, na tela inteira. */
export function LineSheet({ line, field, close }: { line: Line; field?: string; close: () => void }) {
  const { lines, openLine, goTo } = useDesk();
  const heading = useRef<HTMLHeadingElement>(null);
  const position = lines.findIndex((l) => l.key === line.key) + 1;
  const next = nextPending(
    lines.filter((l) => l.key !== line.key),
    null,
  );
  const following = nextPending(lines, line);
  const onward = following && following.key !== line.key ? following : next;
  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          // Quem usa teclado cai direto no que falta; no toque, o teclado do aparelho não cobre o item.
          const target = field ?? line.pendencies[0]?.field;
          if (target && !window.matchMedia?.("(pointer: coarse)").matches) focusField(target);
          else heading.current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          // O item saiu da entrada: o foco vai para "Pôr de volta" ou, sem ele, para a lista.
          (
            document.querySelector<HTMLElement>(`[data-line="${line.key}"]`) ??
            document.querySelector<HTMLElement>("[data-outside] button") ??
            document.querySelector<HTMLElement>("[data-line]")
          )?.focus();
        }}
      >
        <header className="space-y-1 border-b px-4 py-3 pr-12 sm:px-6">
          <SheetDescription>
            Item {position} de {lines.length}
            {line.kind === "consumables" && " · insumo"}
          </SheetDescription>
          <SheetTitle ref={heading} tabIndex={-1} className="text-lg font-bold [overflow-wrap:anywhere] outline-none">
            {line.title}
          </SheetTitle>
        </header>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4 sm:px-6">
          <Pendencies line={line} />
          {line.kind === "items" ? (
            <VaccineFields key={line.key} index={line.index} />
          ) : (
            <SupplyFields key={line.key} index={line.index} />
          )}
        </div>
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t bg-popover px-4 py-3 sm:px-6">
          <Button type="button" variant="outline" onClick={close}>
            Voltar à lista
          </Button>
          {onward ? (
            <Button type="button" onClick={() => openLine(onward)}>
              Próxima pendência
              <ChevronRight />
            </Button>
          ) : (
            line.pendencies.length === 0 && (
              <Button type="button" onClick={() => goTo({ step: "revisao", field: "" })}>
                Revisar entrada
                <ChevronRight />
              </Button>
            )
          )}
        </footer>
      </SheetContent>
    </Sheet>
  );
}

function Pendencies({ line }: { line: Line }) {
  if (!line.pendencies.length)
    return (
      <p
        role="status"
        className="flex items-center gap-2 rounded-lg bg-success-soft px-3 py-2 text-sm font-medium text-success"
      >
        <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
        Item conferido
      </p>
    );
  return (
    <ul
      aria-label="Pendências deste item"
      className="divide-y divide-warning/25 rounded-lg bg-warning-soft text-warning"
    >
      {line.pendencies.map((p) => (
        <li key={p.field + p.code}>
          <button
            type="button"
            onClick={() => focusField(p.field)}
            className={`flex w-full cursor-pointer items-start gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium hover:underline ${focusClass}`}
          >
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {p.message}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** O que está escrito na nota, para comparar com o que chegou. */
function FromNote({ source }: { source: SourceItem }) {
  const facts = [
    ["Quantidade", `${noteNumber(source.quantity) || "não lida"} ${source.commercialUnitText || "(sem unidade)"}`],
    ["Código", source.supplierCode ?? "—"],
    ["GTIN", source.gtin ?? "—"],
  ];
  return (
    <section aria-label="Na nota" className="rounded-lg bg-muted px-3 py-2 text-sm">
      <dl className="flex flex-wrap gap-x-5 gap-y-1">
        {facts.map(([label, value]) => (
          <div key={label} className="flex gap-1.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
function Differs({ kind, index }: LineRef) {
  const line = useDesk().lines.find((l) => l.kind === kind && l.index === index);
  return line?.differs ? (
    <p role="status" className="flex items-start gap-2 text-sm font-medium text-warning">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />A nota traz {line.quantity}. Confira a
      quantidade.
    </p>
  ) : null;
}
/** `plain`: o rótulo do primeiro campo já diz o assunto, e o título não se repete na tela. */
function Block({
  title,
  children,
  aside,
  plain = false,
}: {
  title: string;
  children: ReactNode;
  aside?: ReactNode;
  plain?: boolean;
}) {
  return (
    <section aria-label={title} className="space-y-3">
      {!plain && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{title}</h3>
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}
export function Fold({
  title,
  hint,
  open,
  children,
}: {
  title: string;
  hint?: string;
  /** Já aberto quando há algo a resolver aqui dentro. */
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="rounded-lg border" open={open || undefined}>
      <summary className={`cursor-pointer rounded-lg px-3 py-2.5 text-sm font-semibold ${focusClass}`}>
        {title}
        {hint && <span className="ml-2 font-normal text-muted-foreground">{hint}</span>}
      </summary>
      <div className="space-y-4 border-t p-3">{children}</div>
    </details>
  );
}
export function CostFields({
  name,
  source,
}: {
  name: `items.${number}` | `consumables.${number}`;
  source?: SourceItem;
}) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {(Object.keys(costLabels) as (keyof typeof costLabels)[]).map((key) => (
          <MoneyField key={key} name={`${name}.costs.${key}`} label={costLabels[key]} />
        ))}
      </div>
      {!!source?.taxDetails?.length && (
        <div className="text-sm">
          <p className="font-medium">Tributos destacados na nota</p>
          <p className="text-muted-foreground">
            {source.taxDetails.map((tax) => `${tax.label} ${formatMoney(tax.amount)}`).join(" · ")}
          </p>
        </div>
      )}
    </>
  );
}

function VaccineFields({ index }: { index: number }) {
  const { control, getValues, setValue } = useFormContext<ReceiptValues>();
  const { registry, ctx, prices, retryPrices, matching, toConsumable, removeLine, lines } = useDesk();
  const { session, can } = useStock();
  const [creating, setCreating] = useState(false);
  const name = `items.${index}` as const;
  const item = useWatch({ control, name }) as ItemValue | undefined;
  if (!item) return null;
  const products = dataOf(registry.products);
  const product = products.find((p) => p.id === item.productId);
  const source = sourceOf(ctx.source, item._sourceNumber);
  const manage = session.networkPermissions.includes("stock.catalog.manage");
  const match = item._match;
  const factor = factorOf(item, product);
  const total = dosesOf(item, product);
  // O que este fornecedor usou da última vez, só quando a nota não diz: a pessoa confirma com um toque.
  const before =
    match?.commercialUnit && product && match.productId === product.id && !item.commercialUnit
      ? match.commercialUnit
      : null;
  const orders = ctx.orders.filter((o) => o.productId === item.productId);
  // O que a tela mostrava antes da mudança: o formulário troca os valores no próprio objeto.
  const shown = { productId: item.productId, commercialUnit: item.commercialUnit, quantity: item.quantity };
  /** Muda um dado da conversão e leva junto as doses que ninguém digitou. */
  const convert = (change: Partial<ItemValue>, known = products) => {
    const after = getValues(name) as ItemValue;
    const before = { ...after, ...change };
    redistribute(before, after, source, known).forEach((lot, j) => {
      if (lot.doses !== after.lots[j]?.doses) setValue(`${name}.lots.${j}.doses`, lot.doses, { shouldDirty: true });
    });
  };
  /** A apresentação mudou: o pedido de outra vacina sai, e as doses acompanham. */
  function changed(productId: string) {
    const order = getValues(`${name}.orderItemId`);
    if (order && !ctx.orders.some((o) => o.itemId === order && o.productId === productId))
      setValue(`${name}.orderItemId`, null, { shouldDirty: true });
    convert({ productId: shown.productId });
  }
  function pick(productId: string) {
    setValue(`${name}.productId`, productId, { shouldDirty: true });
    changed(productId);
  }
  return (
    <>
      {source && <FromNote source={source} />}
      {item.refused && (
        // Marcada na tela nova: aqui a recusa é registrada em "Recusado na porta", e a marca precisa sair antes.
        <div {...fieldId(`${name}.refused`)} tabIndex={-1} className="space-y-2 rounded-lg border p-3 text-sm">
          <p>
            Este item tem{" "}
            {item.refusedDoses
              ? `${doses(item.refusedDoses)} ${item.refusedDoses === 1 ? "recusada" : "recusadas"}`
              : "uma recusa marcada"}
            . Retire a marca e registre a recusa no fim da lista de itens.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setValue(`${name}.refused`, false, { shouldDirty: true });
              convert({ refused: true });
            }}
          >
            Tirar a marca de recusa
          </Button>
        </div>
      )}
      <Block title="Apresentação" plain>
        {matching && !product && registry.products.status === "ready" && (
          <p role="status" className="text-sm text-muted-foreground">
            Procurando a apresentação pelos códigos da nota…
          </p>
        )}
        <ProductSelect
          index={index}
          onPick={changed}
          action={
            !product &&
            (manage ? (
              <Button type="button" variant="outline" size="sm" onClick={() => setCreating(true)}>
                <Plus />
                Cadastrar apresentação
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">
                Não está na lista? Peça o cadastro a quem gere o catálogo da rede.
              </p>
            ))
          }
        />
        {match?.matchedBy && match.productId === item.productId && !match.conflict && product && (
          <SupplyBadge>Reconhecida pelo {matchedBy[match.matchedBy]}</SupplyBadge>
        )}
        {match?.conflict && !product && (
          <p className="text-sm text-warning">
            O código {item.supplierCode} deste fornecedor já foi usado para{" "}
            {match.suggestions[0]?.tradeName ?? "outra apresentação"}, e o GTIN ou o registro da nota aponta{" "}
            {match.suggestions
              .slice(1)
              .map((p) => p.tradeName)
              .join(" ou ") || "outra"}
            .
          </p>
        )}
        {!product && !!match?.suggestions.length && (
          <div className="space-y-2">
            <p className="text-sm font-medium">{match.conflict ? "Qual das duas chegou?" : "Parecidas pelo nome"}</p>
            <div className="flex flex-wrap gap-2">
              {match.suggestions.map((s) => (
                <Button
                  key={s.id}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-auto min-h-9 max-w-full whitespace-normal py-1.5 text-left"
                  onClick={() => pick(s.id)}
                >
                  {s.tradeName} · {s.manufacturer}
                </Button>
              ))}
            </div>
          </div>
        )}
        {item.supplierCode && product && match?.productId !== item.productId && (
          <p className="text-sm text-muted-foreground">
            Ao confirmar, o código {item.supplierCode} deste fornecedor passa a indicar {product.tradeName}.
          </p>
        )}
      </Block>
      <Block title="Quantidade" plain>
        <Choices
          name={`${name}.commercialUnit`}
          label={
            source?.commercialUnitText && !item.commercialUnit
              ? `O que é "${source.commercialUnitText}" nesta nota?`
              : "Unidade da nota"
          }
          options={units.map((value) => ({
            value,
            label: C.COMMERCIAL_UNIT_LABELS[value],
            hint: product ? doses(C.dosesPerCommercialUnit(value, product)) : undefined,
          }))}
          onPick={() => convert({ commercialUnit: shown.commercialUnit })}
        />
        {before && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
            <p>
              Na última entrada deste código, era <strong>{C.COMMERCIAL_UNIT_LABELS[before].toLowerCase()}</strong>.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setValue(`${name}.commercialUnit`, before, { shouldDirty: true });
                convert({ commercialUnit: shown.commercialUnit });
              }}
            >
              Usar {C.COMMERCIAL_UNIT_LABELS[before].toLowerCase()}
            </Button>
          </div>
        )}
        <TextField
          name={`${name}.quantity`}
          label="Quantidade da nota"
          type="number"
          inputMode="numeric"
          onEdit={() => convert({ quantity: shown.quantity })}
          required
        />
        <Differs index={index} kind="items" />
        <p aria-live="polite" className="rounded-lg border px-3 py-2 text-sm">
          {factor && total !== null ? (
            <>
              {number(item.quantity)} {C.COMMERCIAL_UNIT_LABELS[item.commercialUnit as C.CommercialUnit].toLowerCase()}{" "}
              × {doses(factor)} = <strong className="text-base tabular-nums">{doses(total)}</strong>
            </>
          ) : (
            <span className="text-muted-foreground">
              Doses a calcular: falta{" "}
              {[
                !product && "a apresentação",
                !item.commercialUnit && "a unidade",
                product && item.commercialUnit && "a quantidade",
              ]
                .filter(Boolean)
                .join(" e ")}
              .
            </span>
          )}
        </p>
      </Block>
      <Lots index={index} item={item} product={product} source={source} total={total} />
      {(item.confirmShortExpiry || item.lots.some((lot) => isShort(lot, ctx.today))) && (
        <CheckField
          name={`${name}.confirmShortExpiry`}
          label={`Recebo o lote que vence em menos de ${String(C.STOCK_SHORT_EXPIRY_DAYS)} dias`}
        />
      )}
      <Block title="Pedido de compra">
        <CheckField
          name={`${name}.isBonus`}
          label="Bonificação ou doação (custo zero, sem pedido)"
          onPick={(on) => on && setValue(`${name}.orderItemId`, null, { shouldDirty: true })}
        />
        {!item.isBonus &&
          (orders.length > 0 ? (
            <OrderSelect index={index} orders={orders} />
          ) : (
            <p className="text-sm text-muted-foreground">
              {product
                ? "Nenhum pedido aberto deste fornecedor para esta apresentação."
                : "Escolha antes a apresentação."}
            </p>
          ))}
        {prices.get(index) === true && (
          <p className="flex items-start gap-2 text-sm font-medium text-warning">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            Preço acima do pedido em mais de 5%. Confira antes de receber.
          </p>
        )}
        {prices.get(index) === null && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-warning">
            <p>Não foi possível comparar o preço com o pedido.</p>
            <Button type="button" variant="outline" size="sm" onClick={retryPrices}>
              Tentar de novo
            </Button>
          </div>
        )}
      </Block>
      <Fold title="Valores, despesas e tributos" hint={can("stock.costs.read") ? undefined : "da nota"}>
        <CostFields name={name} source={source} />
        {can("stock.costs.read") && <UnitCost item={item} total={total} />}
      </Fold>
      <div className="flex flex-wrap gap-2 border-t pt-4">
        {source && (
          <Button type="button" variant="outline" size="sm" onClick={() => toConsumable(index)}>
            É insumo, não vacina
          </Button>
        )}
        {lines.length > 1 && (
          <Button type="button" variant="ghost" size="sm" onClick={() => removeLine({ kind: "items", index })}>
            <Trash2 />
            Tirar o item da entrada
          </Button>
        )}
      </div>
      {creating && (
        <RegisterProduct
          source={source}
          onClose={() => setCreating(false)}
          onSaved={(saved) => {
            registry.addProduct(saved);
            setValue(`${name}.productId`, saved.id, { shouldDirty: true });
            convert({ productId: shown.productId }, [...products, saved]);
            setCreating(false);
          }}
        />
      )}
    </>
  );
}

function ProductSelect({ index, onPick, action }: { index: number; onPick: (id: string) => void; action: ReactNode }) {
  const { registry } = useDesk();
  return (
    <RemoteSelect
      name={`items.${index}.productId`}
      label="Apresentação que chegou"
      remote={registry.products}
      what="as apresentações"
      empty="Ainda não há apresentação de vacina cadastrada."
      placeholder="Escolha a apresentação"
      onPick={onPick}
      action={action}
      required
    >
      {(rows) => <ProductOptions rows={rows} />}
    </RemoteSelect>
  );
}
export function ProductOptions({ rows }: { rows: C.VaccineProduct[] }) {
  return byVaccine(rows).map(([vaccine, products]) => (
    <optgroup key={vaccine} label={vaccine}>
      {products.map((p) => (
        <option key={p.id} value={p.id}>
          {p.tradeName} · {p.manufacturer}
        </option>
      ))}
    </optgroup>
  ));
}

function OrderSelect({ index, orders }: { index: number; orders: C.StockReceiptOrderItemOption[] }) {
  const { control, setValue } = useFormContext<ReceiptValues>();
  const name = `items.${index}.orderItemId` as const;
  const value = useWatch({ control, name }) as string | null;
  const text = (o: C.StockReceiptOrderItemOption) =>
    `Pedido ${String(o.orderNumber)} · faltam ${doses(o.pendingDoses)}`;
  const only = orders.length === 1 ? orders[0]! : null;
  return (
    <div className="space-y-2">
      <RemoteSelect
        name={name}
        label="Item do pedido (opcional)"
        remote={{ status: "ready", data: orders, reload: () => {} }}
        what="os pedidos"
        empty=""
        placeholder="Sem pedido"
        onPick={(id) => !id && setValue(name, null)}
      >
        {(rows) =>
          rows.map((o) => (
            <option key={o.itemId} value={o.itemId}>
              {text(o)}
            </option>
          ))
        }
      </RemoteSelect>
      {only && !value && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setValue(name, only.itemId, { shouldDirty: true })}
        >
          Vincular ao pedido {only.orderNumber}
        </Button>
      )}
    </div>
  );
}

function UnitCost({ item, total }: { item: ItemValue; total: number | null }) {
  const { ctx } = useDesk();
  const parts = costsSchema.safeParse(item.costs);
  const cents = parts.success ? (item.isBonus ? 0n : C.acquisitionCostCents(parts.data)) : null;
  if (cents === null || cents < 0n || !total)
    return (
      <p className="text-sm text-muted-foreground">O custo por dose aparece com a conversão e os valores certos.</p>
    );
  const ticks = C.costPerDoseTicks(cents, total);
  const [amount, each] = [C.centsToMoney(cents), C.ticksToUnitPrice(ticks)];
  const order = ctx.orders.find((o) => o.itemId === item.orderItemId);
  const variance =
    order && order.packPrice !== null && !item.isBonus
      ? C.priceVariancePercent(ticks * BigInt(order.dosesPerPack), C.unitPriceToTicks(order.packPrice))
      : null;
  return (
    <p className="text-sm">
      Custo do item {C.MoneyValueSchema.safeParse(amount).success ? formatMoney(amount) : "fora do limite"} · por dose{" "}
      {C.UnitPriceValueSchema.safeParse(each).success ? formatMoney(each, 4) : "fora do limite"}
      {variance !== null && ` · ${variance.toLocaleString("pt-BR")}% sobre o pedido`}
    </p>
  );
}

function Lots({
  index,
  item,
  product,
  source,
  total,
}: {
  index: number;
  item: ItemValue;
  product?: C.VaccineProduct;
  source?: SourceItem;
  total: number | null;
}) {
  const { control, getValues, setValue } = useFormContext<ReceiptValues>();
  const name = `items.${index}.lots` as const;
  const { fields, append, remove } = useFieldArray({ control, name });
  const [reader, setReader] = useState(false);
  const [message, setMessage] = useState("");
  const sum = item.lots.reduce((n, l) => n + (l.doses ?? 0), 0);
  const automatic = automaticDoses(item, source, product);
  const canApply =
    total !== null &&
    sum !== total &&
    automatic.every((d) => d !== null) &&
    automatic.reduce<number>((n, d) => n + (d ?? 0), 0) === total;
  function read(value: Parameters<typeof readLotNumber>[0]) {
    setMessage("");
    if (value.reading.gtin && product?.gtin && value.reading.gtin !== C.gtin14(product.gtin))
      return setMessage("O código é de outra apresentação.");
    const lotNumber = readLotNumber(value);
    if (!lotNumber) return setMessage("Leia um código com lote ou digite o número do lote.");
    const rows = getValues(name);
    const j = rows.findIndex((l) => C.normalizeLotNumber(l.lotNumber) === C.normalizeLotNumber(lotNumber));
    if (j >= 0) {
      const lot = rows[j]!;
      const expiry = isoExpiry(lot.expiresOn) ?? lot.expiresOn;
      // Validade diferente da nota: avisa e não marca como conferido (nem mantém a marca anterior).
      const differs = !!value.reading.expiresOn && value.reading.expiresOn !== expiry;
      setValue(`${name}.${j}.checkedSignature`, differs ? undefined : signature(lot), { shouldDirty: true });
      return setMessage(
        differs
          ? `A validade do código (${dateLabel(value.reading.expiresOn!)}) é diferente da nota (${dateLabel(expiry)}).`
          : `Lote ${lotNumber} conferido pelo leitor.`,
      );
    }
    if (rows.some((l) => l.lotNumber)) return setMessage(`O lote ${lotNumber} não está neste item da nota.`);
    const next = { ...blankLot, lotNumber: C.normalizeLotNumber(lotNumber), expiresOn: value.reading.expiresOn ?? "" };
    if (rows.length) setValue(`${name}.0`, { ...next, doses: rows[0]!.doses }, { shouldDirty: true });
    else append(next);
    setMessage("Lote lido. Confira a validade e as doses.");
  }
  return (
    <Block
      title={fields.length > 1 ? `Lotes (${String(fields.length)})` : "Lote"}
      aside={
        <Button type="button" variant="outline" size="sm" aria-expanded={reader} onClick={() => setReader((v) => !v)}>
          <ScanBarcode />
          Conferir com o leitor
        </Button>
      }
    >
      {reader && <CodeReader onRead={read} />}
      <p role="status" className="text-sm text-warning empty:hidden">
        {message}
      </p>
      <ul className="space-y-3">
        {fields.map((f, j) => {
          const lot = item.lots[j];
          if (!lot) return null;
          const at = `${name}.${j}` as const;
          return (
            <li key={f.id} className="rounded-lg border p-3">
              <fieldset className="min-w-0 space-y-3">
                <legend className="sr-only">Dados do lote {j + 1}</legend>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1.2fr)_6rem]">
                  <TextField
                    name={`${at}.lotNumber`}
                    label={`Lote ${String(j + 1)}`}
                    format={C.normalizeLotNumber}
                    required
                  />
                  <ExpiryField name={`${at}.expiresOn`} required />
                  <TextField name={`${at}.doses`} label="Doses" type="number" inputMode="numeric" required />
                </div>
                {lot.checkedSignature === signature(lot) && <SupplyBadge>Conferido pelo leitor</SupplyBadge>}
                <CheckField name={`${at}.held`} label="Reter este lote: as doses entram bloqueadas" />
                {lot.held && (
                  <TextField
                    name={`${at}.holdReason`}
                    label="Motivo da retenção"
                    type="textarea"
                    maxLength={MAX_HOLD_REASON}
                    required
                  />
                )}
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <details className="min-w-0 text-sm">
                    <summary className={`cursor-pointer rounded text-link ${focusClass}`}>
                      Fabricação{lot.manufacturedOn ? ` ${dateLabel(lot.manufacturedOn)}` : ""}
                    </summary>
                    <div className="pt-2">
                      <TextField name={`${at}.manufacturedOn`} label="Data de fabricação" type="date" />
                    </div>
                  </details>
                  {fields.length > 1 && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => remove(j)}>
                      <Trash2 />
                      Tirar o lote {j + 1}
                    </Button>
                  )}
                </div>
              </fieldset>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => append(blankLot)}>
          <Plus />
          Outro lote
        </Button>
        {total !== null && (
          <p
            aria-live="polite"
            className={`text-sm tabular-nums ${sum === total ? "text-muted-foreground" : "font-semibold text-danger"}`}
          >
            {number(sum)} de {doses(total)} nos lotes
          </p>
        )}
      </div>
      {canApply && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => automatic.forEach((d, j) => setValue(`${name}.${j}.doses`, d, { shouldDirty: true }))}
        >
          Usar as quantidades da nota nos lotes
        </Button>
      )}
    </Block>
  );
}
export const signature = (lot: { lotNumber: string; expiresOn: string }) => `${lot.lotNumber}:${lot.expiresOn}`;

export function SupplyFields({
  index,
  inline = false,
}: {
  index: number;
  /** O cadastro do insumo abre no próprio painel, e não numa janela por cima (tela nova). */
  inline?: boolean;
}) {
  const { control, setValue } = useFormContext<ReceiptValues>();
  const { registry, ctx, toVaccine, removeLine, lines } = useDesk();
  const { session, can } = useStock();
  const [creating, setCreating] = useState(false);
  const name = `consumables.${index}` as const;
  const line = useWatch({ control, name }) as ReceiptValues["consumables"][number] | undefined;
  if (!line) return null;
  const consumables = dataOf(registry.consumables);
  const item = consumables.find((c) => c.id === line.consumableId);
  const source = sourceOf(ctx.source, line._sourceNumber);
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
  const learned = item && line._match?.consumable?.id === item.id ? line._match.matchedBy : null;
  const word = item ? C.consumableQuantityText(2, item.unit).replace(/^2 /, "") : "unidades";
  return (
    <>
      {source && <FromNote source={source} />}
      <Block title="Insumo" plain>
        <RemoteSelect
          name={`${name}.consumableId`}
          label="Insumo que chegou"
          remote={registry.consumables}
          what="os insumos"
          empty="Ainda não há insumo cadastrado."
          placeholder="Escolha o insumo"
          required
          action={
            !item &&
            (manage ? (
              <Button type="button" variant="outline" size="sm" onClick={() => setCreating(true)}>
                <Plus />
                Cadastrar insumo
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">
                Não está na lista? Peça o cadastro a quem gere o catálogo da rede.
              </p>
            ))
          }
        >
          {(rows) =>
            Object.entries(optionsFor(rows)).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))
          }
        </RemoteSelect>
        {learned && <SupplyBadge>Reconhecido pelo {matchedBy[learned]}</SupplyBadge>}
      </Block>
      <Block title="Quantidade" plain>
        <div className="grid grid-cols-2 items-start gap-3">
          <TextField name={`${name}.quantity`} label="Quantidade da nota" type="number" inputMode="numeric" required />
          <TextField
            name={`${name}.unitsPerPackage`}
            label="Quantas vêm em cada uma"
            type="number"
            inputMode="numeric"
            help="Caixa com 100: informe 100."
            required
          />
        </div>
        <Differs index={index} kind="consumables" />
        <p aria-live="polite" className="rounded-lg border px-3 py-2 text-sm">
          {item && counted ? (
            <>
              Entram no estoque: <strong>{C.consumableQuantityText(Math.max(0, total - refused), item.unit)}</strong>
            </>
          ) : (
            <span className="text-muted-foreground">Entram no estoque: a conferir.</span>
          )}
        </p>
        <CheckField name={`${name}.isBonus`} label="Bonificação ou doação (custo zero)" />
        <CheckField name={`${name}.refused`} label="Parte deste insumo foi recusada na porta" />
        {line.refused && (
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField name={`${name}.refusedQuantity`} label={`Recusadas (${word})`} type="number" required />
            <ReasonSelect name={`${name}.refusalReason`} />
            <TextField
              name={`${name}.refusalNote`}
              label="Descrição da recusa (opcional)"
              type="textarea"
              maxLength={MAX_REASON}
            />
          </div>
        )}
      </Block>
      <Fold title="Lote e validade" hint="opcional, para consulta">
        <div className="grid grid-cols-2 gap-3">
          <TextField name={`${name}.lotNumber`} label="Lote" format={C.normalizeLotNumber} />
          <ExpiryField name={`${name}.expiresOn`} />
        </div>
      </Fold>
      <Fold title="Valores, despesas e tributos">
        <CostFields name={name} source={source} />
        {can("stock.costs.read") && split && (
          <p className="text-sm">Custo do que entra: {formatMoney(C.centsToMoney(split.acceptedCents))}</p>
        )}
      </Fold>
      <div className="flex flex-wrap gap-2 border-t pt-4">
        {source && (
          <Button type="button" variant="outline" size="sm" onClick={() => toVaccine(index)}>
            É vacina, não insumo
          </Button>
        )}
        {lines.length > 1 && (
          <Button type="button" variant="ghost" size="sm" onClick={() => removeLine({ kind: "consumables", index })}>
            <Trash2 />
            Tirar o item da entrada
          </Button>
        )}
      </div>
      {creating && (
        <RegisterConsumable
          inline={inline}
          source={source}
          onClose={() => setCreating(false)}
          onSaved={(saved) => {
            registry.addConsumable(saved);
            setValue(`${name}.consumableId`, saved.id, { shouldDirty: true });
            setCreating(false);
          }}
        />
      )}
    </>
  );
}

const reasons = Object.entries(C.STOCK_REFUSAL_REASON_LABELS).map(([id, label]) => ({ id, label }));
export function ReasonSelect({
  name,
}: {
  name: `consumables.${number}.refusalReason` | `refusals.${number}.reason` | `items.${number}.refusalReason`;
}) {
  return (
    <RemoteSelect
      name={name}
      label="Motivo da recusa"
      remote={{ status: "ready", data: reasons, reload: () => {} }}
      what="os motivos"
      empty=""
      required
    >
      {(rows) =>
        rows.map((r) => (
          <option key={r.id} value={r.id}>
            {r.label}
          </option>
        ))
      }
    </RemoteSelect>
  );
}
