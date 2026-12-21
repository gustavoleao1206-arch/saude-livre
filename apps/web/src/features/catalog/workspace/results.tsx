"use client";
import { useState } from "react";
import * as C from "@sl/contracts";
import { ChevronDown, ChevronRight, PackageX, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { mainShortcut, ShortcutButton, ShortcutMenu, type Shortcut } from "./actions";
import {
  AvailabilityHints,
  AvailabilityText,
  focusClass,
  ImmunizerTag,
  InactiveTag,
  issueSummary,
  MatchHint,
  plural,
  priceNote,
  PriceText,
  ProductPicture,
  RegistrationTag,
  SipniTag,
  Tag,
} from "./common";
import type { CatalogPick, CatalogView } from "./query";

/** Uma linha da lista: a vacina, ou a apresentação na visão "Todas as apresentações". */
export interface ResultRow {
  id: string;
  pick: CatalogPick;
  vaccineId: string;
  productId: string | undefined;
  name: string;
  abbreviation: string | null;
  vaccine: { id: string; name: string; status: C.ActiveStatus };
  route: C.VaccineRoute;
  immunizerType: C.ImmunizerType | null;
  status: C.ActiveStatus;
  alsoCovers: C.VaccineCardGroup[];
  activeProducts: number;
  inactiveProducts: number | null;
  products: C.CatalogProductBrief[];
  /** Só na visão por apresentação. */
  presentation: { manufacturer: string; pack: string } | null;
  imageUrl: string | null;
  availability: C.CatalogAvailability;
  elsewhere: C.CatalogUnitDoses[];
  price: C.CatalogPrice;
  match: C.CatalogVaccineRow["match"];
  management: C.CatalogVaccineRow["management"];
}
export const packLabel = (p: { dosesPerVial: number; vialsPerPack: number }) =>
  `${plural(p.dosesPerVial, "dose", "doses")} por frasco · ${plural(p.vialsPerPack, "frasco", "frascos")} por embalagem`;

export function vaccineResult(row: C.CatalogVaccineRow): ResultRow {
  // Com uma só apresentação ativa não há o que escolher.
  const only = row.activeProducts === 1 ? row.products[0] : undefined;
  return {
    ...row,
    pick: only ? { kind: "product", id: only.id } : { kind: "vaccine", id: row.id },
    vaccineId: row.id,
    productId: undefined,
    vaccine: { id: row.id, name: row.name, status: row.status },
    presentation: null,
    imageUrl: only?.imageUrl ?? null,
  };
}
export function productResult(row: C.CatalogProductRow): ResultRow {
  return {
    ...row,
    pick: { kind: "product", id: row.id },
    vaccineId: row.vaccine.id,
    productId: row.id,
    name: row.tradeName,
    abbreviation: row.vaccine.abbreviation,
    route: row.vaccine.route,
    immunizerType: row.vaccine.immunizerType,
    alsoCovers: [],
    activeProducts: row.status === "active" ? 1 : 0,
    inactiveProducts: null,
    products: [],
    presentation: { manufacturer: row.manufacturer, pack: packLabel(row) },
  };
}

interface ResultsProps {
  rows: ResultRow[];
  view: CatalogView;
  ambiguous: Set<string>;
  stale: boolean;
  shortcuts: (row: ResultRow, productId?: string) => Shortcut[];
  onOpen: (row: ResultRow, productId?: string) => void;
  onPick: (pick: CatalogPick) => void;
}
const picked = (view: CatalogView, pick: CatalogPick) => view.selection.some((s) => s.id === pick.id);
const priceLabel = (view: CatalogView) => (view.filters.contractId ? "Preço no contrato" : "Preço");
/** O item que recebe o foco para fora das barras fixas, a da busca em cima e a da comparação embaixo (WCAG 2.4.11). */
const reachable = "[&_:is(a,button,input)]:scroll-mt-52 [&_:is(a,button,input)]:scroll-mb-28";

function Presentations({ row }: { row: ResultRow }) {
  if (row.presentation)
    return (
      <span>
        {row.vaccine.name} · {row.presentation.manufacturer}
      </span>
    );
  if (row.activeProducts) return <span>{plural(row.activeProducts, "apresentação", "apresentações")}</span>;
  return (
    <span className="inline-flex items-center gap-1 font-medium text-warning">
      <PackageX aria-hidden="true" className="size-3.5 shrink-0" />
      {row.inactiveProducts
        ? `Todas desativadas (${row.inactiveProducts})`
        : row.inactiveProducts === 0
          ? "Nenhuma apresentação cadastrada"
          : "Sem apresentação ativa"}
    </span>
  );
}
function Title({ row, ambiguous, onOpen }: { row: ResultRow; ambiguous: Set<string>; onOpen: () => void }) {
  return (
    <>
      <button
        type="button"
        onClick={onOpen}
        data-catalog-open={row.id}
        className={`text-left font-semibold break-words after:absolute after:inset-0 hover:text-link ${focusClass}`}
      >
        {row.name}
      </button>
      {row.abbreviation && (
        <span className="text-xs text-muted-foreground">
          {row.abbreviation}
          {ambiguous.has(row.abbreviation) && (
            <span className="ml-1 inline-flex items-center gap-0.5 font-medium text-warning">
              <TriangleAlert aria-hidden="true" className="size-3" />
              confira a sigla
            </span>
          )}
        </span>
      )}
    </>
  );
}
const AlsoCovers = ({ groups }: { groups: C.VaccineCardGroup[] }) =>
  groups.length > 0 ? (
    <span className="text-xs text-muted-foreground">
      Também conta para {groups.map((g) => C.VACCINE_CARD_GROUP_LABELS[g]).join(", ")}
    </span>
  ) : null;

function PickBox({
  view,
  row,
  onPick,
}: {
  view: CatalogView;
  row: Pick<ResultRow, "pick" | "name">;
  onPick: ResultsProps["onPick"];
}) {
  const checked = picked(view, row.pick);
  const full = !checked && view.selection.length >= C.CATALOG_COMPARE_MAX;
  return (
    <label
      className="relative z-10 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-muted pointer-coarse:size-11"
      title={full ? `Compare até ${C.CATALOG_COMPARE_MAX} itens` : undefined}
    >
      <input
        type="checkbox"
        className="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        checked={checked}
        disabled={full}
        aria-label={`Comparar ${row.name}`}
        onChange={() => onPick(row.pick)}
      />
    </label>
  );
}

export function ResultList({ rows, view, ambiguous, stale, shortcuts, onOpen, onPick }: ResultsProps) {
  const management = view.mode === "management";
  const columns = management
    ? "lg:grid-cols-[2rem_minmax(0,1fr)_11rem_7rem_11rem_5rem] 2xl:grid-cols-[2rem_minmax(0,1.2fr)_minmax(0,1fr)_13rem_9rem_14rem_5rem]"
    : "lg:grid-cols-[2rem_minmax(0,1fr)_13rem_9rem_5rem] 2xl:grid-cols-[2rem_minmax(0,1.2fr)_minmax(0,1fr)_14rem_11rem_5rem]";
  return (
    // `isolate`: a caixa de marcar e as ações ficam acima da linha (z-10), mas a lista inteira passa por baixo da barra
    // presa da busca ao rolar.
    <div className={`isolate overflow-clip rounded-xl border bg-card transition-opacity ${stale ? "opacity-60" : ""}`}>
      <div
        aria-hidden="true"
        className={`hidden h-7 items-center gap-3 border-b bg-muted px-3 text-xs font-medium text-muted-foreground lg:grid ${columns}`}
      >
        <span />
        <span>{view.area === "products" ? "Apresentação" : "Vacina"}</span>
        <span className="hidden 2xl:block">{view.area === "products" ? "Embalagem" : "Marcas e fabricantes"}</span>
        <span>Disponível na unidade</span>
        <span>{priceLabel(view)}</span>
        {management && <span>Cadastro e SI-PNI</span>}
        <span className="text-right">Ações</span>
      </div>
      <ul aria-label="Resultados" className={`divide-y ${reachable}`}>
        {rows.map((row) => (
          <li
            key={row.id}
            data-catalog-row
            className={`relative grid min-h-13 grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-1 hover:bg-muted/50 ${columns} ${
              view.vaccineId === row.vaccineId ? "bg-secondary/60" : picked(view, row.pick) ? "bg-info-soft/60" : ""
            }`}
          >
            <PickBox view={view} row={row} onPick={onPick} />
            <div className="min-w-0">
              <p className="flex flex-wrap items-baseline gap-x-2 leading-5">
                <Title row={row} ambiguous={ambiguous} onOpen={() => onOpen(row)} />
              </p>
              <p className="flex flex-wrap items-center gap-x-2 text-xs leading-5 text-muted-foreground">
                <span>{C.VACCINE_ROUTE_LABELS[row.route]}</span>
                <span aria-hidden="true">·</span>
                <Presentations row={row} />
                {row.status === "inactive" && <InactiveTag />}
                <ImmunizerTag type={row.immunizerType} />
                <AlsoCovers groups={row.alsoCovers} />
                <MatchHint match={row.match} />
              </p>
            </div>
            <div className="hidden min-w-0 text-xs leading-4 text-muted-foreground 2xl:block">
              <Brands row={row} />
            </div>
            <div className="col-start-2 min-w-0 text-xs leading-4 text-muted-foreground lg:col-start-auto">
              <span className="sr-only">Disponível na unidade: </span>
              <AvailabilityText value={row.availability} />
              <AvailabilityHints availability={row.availability} elsewhere={row.elsewhere} />
            </div>
            <div className="col-start-2 text-sm lg:col-start-auto">
              <span className="sr-only">{priceLabel(view)}: </span>
              <PriceText value={row.price} contract={!!view.filters.contractId} />
            </div>
            {management && (
              <div className="col-start-2 min-w-0 lg:col-start-auto">
                {row.management && <SituationLine row={row} />}
              </div>
            )}
            <div className="relative z-10 col-start-3 row-start-1 flex items-center justify-end gap-1 lg:col-start-auto lg:row-start-auto">
              <ShortcutMenu compact name={row.name} list={shortcuts(row)} />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Abrir a ficha: ${row.name}`}
                onClick={() => onOpen(row)}
              >
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
/** Cadastro e SI-PNI são situações separadas, e nenhuma fala do estoque nem do envio aceito. */
function Situation({ row }: { row: ResultRow }) {
  const { sipni, registrationIssues, integrationIssues } = row.management!;
  const others = integrationIssues.filter((i) => i.code !== "sipni_missing");
  return (
    <>
      {registrationIssues.length > 0 && <RegistrationTag issues={registrationIssues} />}
      <SipniTag value={sipni} />
      {issueSummary(others).map((i) => (
        <Tag key={i.label} tone="warning" icon={TriangleAlert}>
          {i.label}
        </Tag>
      ))}
    </>
  );
}

/** Na lista, as mesmas situações em duas linhas: o SI-PNI e o que falta no cadastro. */
function SituationLine({ row }: { row: ResultRow }) {
  const { sipni, registrationIssues, integrationIssues } = row.management!;
  const missing = issueSummary([...registrationIssues, ...integrationIssues.filter((i) => i.code !== "sipni_missing")])
    .map((i) => i.label)
    .join(" · ");
  return (
    <>
      <SipniTag value={sipni} />
      <p className={`truncate text-xs leading-4 ${missing ? "text-warning" : "text-muted-foreground"}`} title={missing}>
        {missing || "Cadastro completo"}
      </p>
    </>
  );
}
/** Na tela larga, as marcas da vacina ou a embalagem da apresentação. */
function Brands({ row }: { row: ResultRow }) {
  if (row.presentation) return <span className="line-clamp-2">{row.presentation.pack}</span>;
  const [first, ...rest] = row.products;
  const more = row.activeProducts - 1;
  return first ? (
    <>
      <span className="block truncate text-foreground">
        {first.tradeName} · {first.manufacturer}
      </span>
      {more > 0 && (
        <span className="block truncate">
          e mais {more}: {rest.map((p) => p.tradeName).join(", ")}
        </span>
      )}
    </>
  ) : (
    <span aria-hidden="true">—</span>
  );
}

export function ResultCards({ rows, view, ambiguous, stale, shortcuts, onOpen, onPick }: ResultsProps) {
  return (
    <ul
      aria-label="Resultados"
      // `isolate`, como na lista: os cartões passam por baixo da barra presa da busca ao rolar.
      className={`isolate grid gap-4 transition-opacity sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 ${reachable} ${stale ? "opacity-60" : ""}`}
    >
      {rows.map((row) => (
        <ResultCard
          key={row.id}
          row={row}
          view={view}
          ambiguous={ambiguous}
          shortcuts={shortcuts}
          onOpen={onOpen}
          onPick={onPick}
        />
      ))}
    </ul>
  );
}
function ResultCard({
  row,
  view,
  ambiguous,
  shortcuts,
  onOpen,
  onPick,
}: Omit<ResultsProps, "rows" | "stale"> & { row: ResultRow }) {
  const [expanded, setExpanded] = useState(false);
  const [only] = row.products;
  const several = row.activeProducts > 1;
  const list = shortcuts(row);
  const main = mainShortcut(list, view.mode, row.activeProducts);
  return (
    <li
      data-catalog-row
      className={`relative flex min-w-0 flex-col rounded-xl border bg-card p-4 shadow-xs transition-shadow hover:shadow-md ${
        picked(view, row.pick) ? "border-primary ring-1 ring-primary" : ""
      }`}
    >
      <div className="flex items-start gap-3">
        <ProductPicture url={row.imageUrl} className="size-14" />
        <div className="min-w-0 flex-1">
          <h3 className="flex flex-col leading-snug">
            <Title row={row} ambiguous={ambiguous} onOpen={() => onOpen(row)} />
          </h3>
          <div className="mt-1 flex flex-wrap gap-1 empty:hidden">
            {row.status === "inactive" && <InactiveTag />}
            <ImmunizerTag type={row.immunizerType} />
          </div>
        </div>
        <PickBox view={view} row={row} onPick={onPick} />
      </div>
      <div className="mt-3 min-h-10 space-y-0.5 text-sm">
        {row.presentation ? (
          <>
            <p>{row.vaccine.name}</p>
            <p className="text-xs text-muted-foreground">
              {row.presentation.manufacturer} · {row.presentation.pack}
            </p>
          </>
        ) : several ? (
          <Presentations row={row} />
        ) : only && row.activeProducts === 1 ? (
          <>
            <p className="font-medium">{only.tradeName}</p>
            <p className="text-xs text-muted-foreground">
              {only.manufacturer} · {packLabel(only)}
            </p>
          </>
        ) : (
          <Presentations row={row} />
        )}
        <p className="flex flex-col">
          <MatchHint match={row.match} />
          <AlsoCovers groups={row.alsoCovers} />
        </p>
      </div>
      {several && (
        <div className="relative z-10 mt-2">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className={`inline-flex min-h-8 items-center gap-1 text-sm font-medium text-link hover:underline pointer-coarse:min-h-11 ${focusClass}`}
          >
            <ChevronDown aria-hidden="true" className={`size-4 transition-transform ${expanded ? "rotate-180" : ""}`} />
            {expanded ? "Ocultar apresentações" : "Ver apresentações"}
          </button>
          {expanded && (
            <ul aria-label={`Apresentações de ${row.name}`} className="mt-1 divide-y rounded-lg border">
              {row.products.map((p) => (
                <li key={p.id} className="flex items-center gap-2 p-2 text-sm">
                  <ProductPicture url={p.imageUrl} />
                  <button
                    type="button"
                    className={`min-w-0 flex-1 text-left ${focusClass}`}
                    onClick={() => onOpen(row, p.id)}
                  >
                    <span className="block font-medium break-words">{p.tradeName}</span>
                    <span className="block text-xs text-muted-foreground">{p.manufacturer}</span>
                    <AvailabilityText value={p.availability} />
                  </button>
                  <PickBox
                    view={view}
                    row={{ pick: { kind: "product", id: p.id }, name: p.tradeName }}
                    onPick={onPick}
                  />
                </li>
              ))}
              {row.activeProducts > row.products.length && (
                <li className="p-2">
                  <button
                    type="button"
                    className={`min-h-8 text-sm text-link underline ${focusClass}`}
                    onClick={() => onOpen(row)}
                  >
                    Ver todas as {row.activeProducts} na ficha
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
      )}
      <dl className="mt-auto grid grid-cols-2 gap-3 border-t pt-3 text-xs text-muted-foreground">
        <div className="min-w-0">
          <dt>Disponível{several ? " (todas)" : ""}</dt>
          <dd>
            <AvailabilityText value={row.availability} />
            <AvailabilityHints availability={row.availability} elsewhere={row.elsewhere} />
          </dd>
        </div>
        <div className="min-w-0">
          <dt>{priceLabel(view)}</dt>
          <dd className="text-foreground">
            <PriceText value={row.price} className="text-lg" contract={!!view.filters.contractId} />
            {row.price.state === "set" && several && (
              <span className="block text-xs text-muted-foreground">{priceNote}</span>
            )}
          </dd>
        </div>
      </dl>
      {row.management &&
        (row.management.registrationIssues.length > 0 || row.management.integrationIssues.length > 0) && (
          <div className="mt-2 flex flex-wrap gap-1">
            <Situation row={row} />
          </div>
        )}
      <div className="relative z-10 mt-3 flex items-center gap-2">
        {main && <ShortcutButton shortcut={main} name={row.name} className="min-w-0 flex-1" />}
        <ShortcutMenu compact name={row.name} list={list.filter((s) => s.key !== main?.key)} />
      </div>
    </li>
  );
}
export function ResultSkeleton({ cards }: { cards: boolean }) {
  return (
    <div
      role="status"
      aria-label="Carregando o catálogo"
      className={cards ? "grid gap-4 sm:grid-cols-2 xl:grid-cols-3" : "space-y-2"}
    >
      {Array.from({ length: cards ? 6 : 8 }, (_, i) => (
        <div key={i} className={`animate-pulse rounded-xl bg-muted ${cards ? "h-56" : "h-15"}`} />
      ))}
    </div>
  );
}
