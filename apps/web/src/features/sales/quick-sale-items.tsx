"use client";
import { useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Barcode, Boxes, CirclePlus, Search, Trash2 } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ContractParties, type OpenRecord } from "@/features/packages/contract/parties";
import { PackageSalePreview } from "@/features/packages/sale-preview";
import { usePatientRedesign } from "@/features/patients/redesign/rollout";
import { formatMoney, useCommerce } from "./shared";
import { PersonPicker } from "./quick-sale-people";
import {
  available,
  catalogSearch,
  countLabel,
  itemKey,
  type Choice,
  type Discount,
  type Person,
  type Price,
  type Row,
  type Stock,
} from "./quick-sale-model";

export function DiscountField({
  label,
  value,
  change,
}: {
  label: string;
  value: Discount;
  change: (next: Discount) => void;
}) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <div className="grid min-w-0 grid-cols-[4.25rem_minmax(0,1fr)]">
        <select
          aria-label={"Tipo de " + label.toLowerCase()}
          className="h-10 w-full min-w-0 rounded-l-md border border-input bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
          value={value.kind}
          onChange={(e) => change({ kind: C.DiscountKindSchema.parse(e.target.value), value: "" })}
        >
          <option value="percent">%</option>
          <option value="amount">R$</option>
        </select>
        <Input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          className="rounded-l-none border-l-0 tabular-nums"
          placeholder="0,00"
          value={value.value}
          maxLength={18}
          onChange={(e) => change({ ...value, value: e.target.value })}
        />
      </div>
    </div>
  );
}
const source = (price: Price, company: boolean) =>
  price.agreement ? "Convênio" : company ? "Contrato" : price.source === "unit" ? "Unidade" : "Rede";
function PriceHelp({ company, unknown = false }: { company: boolean; unknown?: boolean }) {
  const { can } = useCommerce();
  return (
    <span className="text-xs text-muted-foreground">
      {unknown
        ? "Confira o cadastro e a vigência da tabela."
        : company
          ? "Fora da tabela do contrato."
          : "Sem preço vigente na rede e na unidade."}{" "}
      {(!company || can("companies.read")) && (
        <Link
          target="_blank"
          rel="noopener noreferrer"
          className="text-link underline"
          href={company ? "/empresas/contratos" : "/vendas/precos"}
        >
          {company ? "Ver contratos" : "Preços e serviços"}
        </Link>
      )}
    </span>
  );
}
function StockInfo({ stock: v }: { stock: Stock }) {
  const { can } = useCommerce();
  const reasons = [
    v.pending && countLabel(v.pending, "pendente") + " de cadastro",
    v.expired && countLabel(v.expired, "vencida"),
    v.blocked && countLabel(v.blocked, "bloqueada"),
    v.quarantine && v.quarantine + " em quarentena",
    v.recalled && countLabel(v.recalled, "recolhida"),
    v.inTransit && v.inTransit + " em trânsito",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p className="break-words">
        <strong className={available(v) > 0 ? "text-primary" : "text-warning"}>
          {available(v)} para aplicar agora
        </strong>
        {" · "}
        {countLabel(v.physical, "dose física", "doses físicas")} ·{" "}
        {countLabel(v.available, "disponível", "disponíveis")} · {countLabel(v.reserved, "reservada")}
        {!!v.ownReserved && " · " + v.ownReserved + " para este paciente"}
        {!!v.promised && " · " + countLabel(v.promised, "compromisso") + " de hoje sem reserva"}
      </p>
      {!!reasons && <p>{reasons}</p>}
      {available(v) === 0 && (
        <p className="text-warning">
          {v.pending > 0
            ? "Confira os cadastros pendentes e a apresentação no estoque."
            : v.physical
              ? "Nenhuma dose liberada para este atendimento."
              : "Sem saldo físico na unidade."}{" "}
          {can("stock.read") && (
            <Link
              className="text-link underline"
              href={v.pending ? "/estoque/cadastro-pendente" : "/estoque/atual"}
              target="_blank"
              rel="noopener noreferrer"
            >
              Regularizar no estoque
            </Link>
          )}
        </p>
      )}
      <details>
        <summary className="cursor-pointer py-1 font-medium">Apresentações e lotes</summary>
        {v.products.map((p) => (
          <p className="py-0.5" key={p.id}>
            {p.name} · {countLabel(p.available, "disponível", "disponíveis")}
          </p>
        ))}
        {!v.products.length && <p>Nenhuma apresentação disponível para consulta.</p>}
        <p>A venda registra a vacina. A sala confere a apresentação, o lote e a validade na aplicação.</p>
        {can("stock.read") && (
          <Link target="_blank" rel="noopener noreferrer" href="/estoque/lotes" className="text-link underline">
            Conferir lotes
          </Link>
        )}
      </details>
    </div>
  );
}

export function ItemFinder({
  prices,
  stocks,
  company,
  add,
  full,
  beneficiary,
}: {
  prices: Price[];
  stocks: Stock[];
  company: boolean;
  add: (item: Choice) => void;
  full: boolean;
  beneficiary: Person | null;
}) {
  const [query, setQuery] = useState(""),
    [opened, setOpened] = useState(false),
    [index, setIndex] = useState(0);
  const [filter, setFilter] = useState<C.SaleItemKind>();
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const { results, issue } = useMemo(
    () => catalogSearch(prices, stocks, query, company),
    [prices, stocks, query, company],
  );
  const matches = filter ? results.filter((r) => r.item.itemKind === filter) : results;
  const table = useMemo(() => new Map(prices.map((p) => [itemKey(p), p])), [prices]);
  function select(choice: Choice) {
    if (!table.has(itemKey(choice)) || full) return;
    add(choice);
    setQuery("");
    setIndex(0);
    field.current?.focus();
    setOpened(false);
  }
  return (
    <section className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Boxes aria-hidden className="size-4 text-primary" />
          Itens da venda
        </h2>
        {beneficiary && (
          <span className="min-w-0 break-words text-xs text-muted-foreground">Para {beneficiary.name}</span>
        )}
      </div>
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground" />
        <Input
          ref={field}
          className="pl-9 pr-10"
          value={query}
          aria-label="Buscar vacina, apresentação, serviço ou pacote"
          placeholder="Nome ou código de barras"
          maxLength={512}
          autoComplete="off"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={opened && !!matches.length}
          aria-controls={id}
          aria-activedescendant={opened && matches[index] ? id + "-" + index : undefined}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
            setFilter(undefined);
            setOpened(true);
          }}
          onFocus={() => setOpened(true)}
          onClick={() => setOpened(true)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpened(false);
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setOpened(true);
              const next = Math.max(0, Math.min(matches.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)));
              setIndex(next);
              document.getElementById(id + "-" + next)?.scrollIntoView?.({ block: "nearest" });
            }
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (!opened) setOpened(true);
              else if (matches[index]) select(matches[index].item);
            }
          }}
        />
        <Barcode className="pointer-events-none absolute right-3 top-2.5 size-5 text-muted-foreground" aria-hidden />
      </div>
      {full && <p role="status">Limite de {C.MAX_SALE_ITEMS} itens por venda.</p>}
      {opened && (
        <div className="flex flex-wrap gap-1">
          {C.SALE_ITEM_KINDS.filter((k) => !company || k !== "package").map((kind) => (
            <Button
              key={kind}
              variant={filter === kind ? "secondary" : "outline"}
              size="sm"
              aria-pressed={filter === kind}
              onClick={() => {
                setFilter(filter === kind ? undefined : kind);
                setIndex(0);
              }}
            >
              {C.SALE_ITEM_KIND_LABELS[kind]}
            </Button>
          ))}
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setOpened(false)}>
            Recolher
          </Button>
        </div>
      )}
      <div
        role="listbox"
        id={id}
        hidden={!opened || !matches.length}
        aria-label="Itens disponíveis na busca"
        className="max-h-60 divide-y overflow-y-auto rounded-lg border"
      >
        {opened &&
          matches.map(({ item, products, stock }, i) => {
            const price = table.get(itemKey(item));
            return (
              <button
                key={itemKey(item)}
                id={id + "-" + i}
                className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left hover:bg-muted aria-selected:bg-primary/5"
                role="option"
                aria-selected={index === i}
                disabled={!price || full}
                onClick={() => select(item)}
              >
                <span className="min-w-0 flex-1 basis-40 break-words">
                  <strong className="block font-medium">{item.itemName}</strong>
                  <span className="text-xs text-muted-foreground">
                    {C.SALE_ITEM_KIND_LABELS[item.itemKind]}
                    {stock && " · " + available(stock) + " para aplicar agora"}
                    {price && " · " + source(price, company)}
                  </span>
                  {products.length > 0 && (
                    <span className="block text-xs text-muted-foreground">
                      {products[0]!.name} · {countLabel(products[0]!.available, "disponível", "disponíveis")}
                      {products.length > 1 &&
                        " e mais " + countLabel(products.length - 1, "apresentação", "apresentações")}
                    </span>
                  )}
                </span>
                {price ? (
                  <span className="inline-flex items-center gap-2 font-semibold tabular-nums">
                    {formatMoney(price.price)}
                    <CirclePlus aria-hidden className="size-4 text-primary" />
                  </span>
                ) : (
                  <span className="text-warning">{company ? "Fora do contrato" : "Sem preço"}</span>
                )}
              </button>
            );
          })}
      </div>
      {opened && !matches.length && (
        <p role="status" className="text-xs">
          {issue ?? "Nenhum item encontrado na tabela atual."}
        </p>
      )}
      {opened && !issue && (!matches.length || matches.some((m) => !table.has(itemKey(m.item)))) && (
        <PriceHelp company={company} unknown={!matches.length} />
      )}
    </section>
  );
}

export function CartItem({
  row,
  index,
  prices,
  company,
  stock,
  change,
  remove,
  split,
  availablePeople,
  total,
  problem,
  duplicate,
  canApply,
  canIdentify,
  payer,
  setPayer,
  openRecord,
}: {
  row: Row;
  index: number;
  prices: Price[];
  company: boolean;
  stock?: Stock;
  change: (patch: Partial<Row>) => void;
  remove: () => void;
  split?: () => void;
  availablePeople: Person[];
  total?: string;
  problem?: string;
  duplicate: boolean;
  canApply: boolean;
  canIdentify: boolean;
  payer: Person | null;
  setPayer: (person: Person) => void;
  openRecord: OpenRecord;
}) {
  const contracting = usePatientRedesign();
  const [adjust, setAdjust] = useState(false);
  const price = prices.find((p) => itemKey(p) === itemKey(row));
  const linked = !!row.sourceAppointmentItemId;
  const choices = availablePeople.filter((p) => p.personId !== row.beneficiary?.personId);
  return (
    <article aria-label={"Item " + index + " · " + row.itemName} className="min-w-0 space-y-3 border-t pt-4">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1 basis-40 break-words">
          <h3 className="font-semibold">{row.itemName}</h3>
          <p className="text-xs text-muted-foreground">
            {C.SALE_ITEM_KIND_LABELS[row.itemKind]} ·{" "}
            {price ? (
              formatMoney(price.price) + " por unidade · " + source(price, company)
            ) : (
              <PriceHelp company={company} />
            )}
            {linked && " · Agendamento vinculado"}
          </p>
          {price?.agreement && (
            <p className="text-xs text-muted-foreground">
              {price.agreement.name} · contrato nº {price.agreement.number}
              {price.agreement.regularPrice && price.agreement.regularPrice !== price.price && (
                <> · tabela da clínica {formatMoney(price.agreement.regularPrice)}</>
              )}
            </p>
          )}
        </div>
        {total && <span className="break-words font-semibold tabular-nums">{formatMoney(total)}</span>}
        <Button variant="ghost" size="icon" aria-label={"Remover item " + index} onClick={remove}>
          <Trash2 aria-hidden />
        </Button>
      </div>
      {row.itemKind !== "service" && (
        <div>
          {row.beneficiary && !adjust ? (
            <div className="flex flex-wrap items-center justify-between gap-1">
              <p className="break-words text-sm">
                Beneficiário · <strong>{row.beneficiary.name}</strong>
              </p>
              {!linked && canIdentify && (
                <Button size="sm" variant="ghost" onClick={() => setAdjust(true)}>
                  Trocar beneficiário
                </Button>
              )}
            </div>
          ) : (
            <>
              <PersonPicker
                label={"Beneficiário do item " + index}
                patient
                person={null}
                change={(p) => {
                  change({ beneficiary: p });
                  setAdjust(false);
                }}
              />
              <div className="flex flex-wrap gap-1">
                {choices.map((p) => (
                  <Button
                    key={p.personId}
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      change({ beneficiary: p });
                      setAdjust(false);
                    }}
                  >
                    {p.name}
                  </Button>
                ))}
                {adjust && (
                  <Button size="sm" variant="ghost" onClick={() => setAdjust(false)}>
                    Manter {row.beneficiary?.name}
                  </Button>
                )}
                {company && adjust && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      change({ beneficiary: null });
                      setAdjust(false);
                    }}
                  >
                    Sem beneficiário
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2">
        {!linked && row.itemKind !== "package" && (
          <label className="w-20 space-y-1 text-xs font-medium text-muted-foreground">
            Quantidade{" "}
            <Input
              className="text-foreground"
              aria-label={"Quantidade do item " + index}
              type="number"
              min={1}
              max={C.MAX_DOSES_PER_ITEM}
              inputMode="numeric"
              value={row.quantity}
              onChange={(e) => change({ quantity: e.target.value })}
            />
          </label>
        )}
        {(!price?.agreement || row.discount.value) && (
          <div className="min-w-36 max-w-48 flex-1">
            <DiscountField
              label={"Desconto do item " + index}
              value={row.discount}
              change={(discount) => change({ discount })}
            />
          </div>
        )}
        {row.itemKind === "vaccine" && (
          <div
            role="group"
            aria-label={"Atendimento do item " + index}
            className="flex max-w-full gap-1 rounded-xl bg-muted p-1"
          >
            {(["immediate", "scheduled"] as const).map((intent) => (
              <button
                key={intent}
                className="min-w-0 rounded-lg px-2 text-xs font-medium aria-pressed:bg-background aria-pressed:shadow-sm disabled:opacity-60"
                disabled={intent === "immediate" && !canApply}
                aria-pressed={row.intent === intent}
                onClick={() => change({ intent })}
              >
                {intent === "immediate" ? "Aplicar agora" : "Agendar"}
              </button>
            ))}
          </div>
        )}
      </div>
      {row.itemKind === "vaccine" && (
        <>
          {split && (
            <Button size="sm" variant="outline" onClick={split}>
              Separar uma dose para agendar
            </Button>
          )}
          {stock ? <StockInfo stock={stock} /> : <p className="text-xs">Saldo da unidade ainda não verificado.</p>}
          <p className="text-xs text-muted-foreground">
            {row.intent === "immediate"
              ? "Encaminhar para a sala após confirmação. A equipe registra a aplicação."
              : linked
                ? "Mantém o compromisso da agenda. A reserva segue a regra do agendamento."
                : "Previsão de demanda. Escolha o horário na agenda após a confirmação."}
          </p>
        </>
      )}
      {contracting && row.itemKind === "package" && row.beneficiary && (
        <ContractParties
          key={row.beneficiary.personId}
          beneficiary={row.beneficiary}
          payer={payer}
          onPayer={setPayer}
          value={row.parties ?? null}
          onChange={(parties) => change({ parties })}
          openRecord={openRecord}
        />
      )}
      {row.itemKind === "package" && (
        <details open>
          <summary className="cursor-pointer py-1 text-sm font-medium">Composição · 1 pacote para agendar</summary>
          <PackageSalePreview id={row.itemId} prices={prices} />
        </details>
      )}
      {problem && (
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      )}
      {duplicate && (
        <p className="rounded-lg bg-warning-soft p-2 text-sm text-warning">
          Há uma dose contratada para este beneficiário. Confira o saldo antes de comprar outra.
        </p>
      )}
    </article>
  );
}
