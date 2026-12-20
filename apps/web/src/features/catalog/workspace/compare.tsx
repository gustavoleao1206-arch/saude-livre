"use client";
import { useCallback, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { ArrowLeft, Equal, Scale, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SupplyError } from "@/features/purchases/shared";
import {
  AvailabilityText,
  day,
  Empty,
  focusClass,
  ImmunizerTag,
  moment,
  plural,
  priceNote,
  PriceText,
  ProductPicture,
  SourceNotice,
  Tag,
} from "./common";
import { useCatalogWorkspace, useReturnFocus, useSection } from "./hooks";
import type { CatalogPick } from "./query";
import { packLabel } from "./results";

/** A faixa com o que foi marcado. Fica à vista enquanto a pessoa pesquisa e pagina. */
export function SelectionBar({
  count,
  onCompare,
  onClear,
}: {
  count: number;
  onCompare: () => void;
  onClear: () => void;
}) {
  if (!count) return null;
  const missing = C.CATALOG_COMPARE_MIN - count;
  return (
    <div
      role="region"
      aria-label="Itens para comparar"
      className="sticky bottom-4 z-20 mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-x-4 gap-y-2 rounded-xl border bg-popover px-4 py-2 text-sm text-popover-foreground shadow-lg"
    >
      <p role="status">
        <strong className="tabular-nums">{count}</strong> {count === 1 ? "item marcado" : "itens marcados"}
        {missing > 0 && <span className="text-muted-foreground"> · marque mais {missing}</span>}
      </p>
      <div className="flex gap-2">
        <Button size="sm" disabled={missing > 0} onClick={onCompare} className="pointer-coarse:min-h-11">
          <Scale aria-hidden="true" />
          Comparar
        </Button>
        <Button size="sm" variant="ghost" onClick={onClear} className="pointer-coarse:min-h-11">
          Limpar seleção
        </Button>
      </div>
    </div>
  );
}

type Column = C.CatalogCompare["columns"][number];
interface Attribute {
  key: string;
  label: string;
  cell: (column: Column) => ReactNode;
  /** O valor comparado, para dizer se as colunas são diferentes. */
  value: (column: Column) => string;
  note?: string;
}
const missing = <span className="text-muted-foreground">Não informado</span>;
const text = (key: string, label: string, read: (c: Column) => string | null | undefined): Attribute => ({
  key,
  label,
  cell: (c) => read(c) ?? missing,
  value: (c) => read(c) ?? "",
});
/** O que é da apresentação: na coluna da vacina inteira não há um valor só, e duas assim não provam diferença. */
const VARIES = "varia por apresentação";
const ofProduct = (
  key: string,
  label: string,
  read: (p: NonNullable<Column["product"]>) => string | null,
): Attribute => ({
  key,
  label,
  cell: (c) =>
    c.product ? (read(c.product) ?? missing) : <span className="text-muted-foreground">Varia por apresentação</span>,
  value: (c) => (c.product ? (read(c.product) ?? "") : VARIES),
});
const temperature = (p: NonNullable<Column["product"]>) =>
  `${p.storageMinC.toLocaleString("pt-BR")} a ${p.storageMaxC.toLocaleString("pt-BR")} °C`;

function attributes(columns: Column[]): Attribute[] {
  const units = columns[0]?.units ?? [];
  const unitOf = (c: Column, id: string) => c.units.find((u) => u.unitId === id)!;
  return [
    {
      key: "vaccine",
      label: "Vacina",
      value: (c) => c.vaccine.id,
      cell: (c) => (
        <span className="space-y-1">
          <span className="block">
            {c.vaccine.name}
            {c.vaccine.abbreviation && <span className="text-muted-foreground"> ({c.vaccine.abbreviation})</span>}
          </span>
          <ImmunizerTag type={c.vaccine.immunizerType} showVaccine />
        </span>
      ),
    },
    ofProduct("manufacturer", "Fabricante", (p) => p.manufacturer),
    text("route", "Via", (c) => C.VACCINE_ROUTE_LABELS[c.vaccine.route]),
    ofProduct("pack", "Embalagem", packLabel),
    ofProduct("storage", "Conservação", temperature),
    ...units.flatMap((u): Attribute[] => [
      {
        key: `price:${u.unitId}`,
        label: `Preço em ${u.unitName}`,
        note: priceNote,
        value: (c) => `${unitOf(c, u.unitId).price.state}:${unitOf(c, u.unitId).price.amount ?? ""}`,
        cell: (c) => <PriceText value={unitOf(c, u.unitId).price} />,
      },
      {
        key: `stock:${u.unitId}`,
        label: `Disponível em ${u.unitName}`,
        value: (c) => `${unitOf(c, u.unitId).availability.state}:${unitOf(c, u.unitId).availability.doses ?? ""}`,
        cell: (c) => {
          const here = unitOf(c, u.unitId).availability;
          const others = c.units.filter((o) => o.unitId !== u.unitId && o.availability.state === "available");
          return (
            <span className="space-y-1">
              <AvailabilityText value={here} />
              {here.state === "none" && others.length > 0 && (
                <Tag tone="info">Disponível só em {others.map((o) => o.unitName).join(", ")}</Tag>
              )}
            </span>
          );
        },
      },
    ]),
    ...C.CATALOG_CLINICAL_FIELDS.map((f): Attribute => ({
      key: `clinical:${f}`,
      label: C.CATALOG_CLINICAL_FIELD_LABELS[f],
      value: (c) => c.clinical?.content[f] ?? "",
      cell: (c) =>
        c.clinical?.content[f] ? (
          <span className="whitespace-pre-line">{c.clinical.content[f]}</span>
        ) : (
          <span className="text-muted-foreground">
            {c.clinical ? "Não informado na ficha" : "Ficha clínica não publicada"}
          </span>
        ),
    })),
    {
      key: "source",
      label: "Fonte clínica",
      value: (c) => c.clinical?.source.title ?? "",
      cell: (c) =>
        c.clinical
          ? `${c.clinical.source.title ?? "Não informada"}${c.clinical.source.date ? `, de ${day(c.clinical.source.date)}` : ""}`
          : missing,
    },
    {
      key: "leaflet",
      label: "Bula",
      value: (c) => (c.product ? (c.product.leaflet?.url ?? "") : VARIES),
      cell: (c) =>
        c.product?.leaflet ? (
          <a
            href={c.product.leaflet.url}
            target="_blank"
            rel="noopener noreferrer"
            className={`text-link underline ${focusClass}`}
          >
            Abrir a bula
          </a>
        ) : (
          <span className="text-muted-foreground">{c.product ? "Ainda não vinculada" : "Varia por apresentação"}</span>
        ),
    },
  ];
}

/**
 * Comparação lado a lado (ADR-0060). Só informa: não diz que os produtos são equivalentes, não troca a unidade em que a
 * pessoa trabalha e não reserva dose. Vem sempre sem custo, para qualquer perfil.
 */
export function CompareDialog({
  picks,
  unitId,
  timeZone,
  onRemove,
  onClose,
}: {
  picks: CatalogPick[];
  unitId: string;
  timeZone: string;
  onRemove: (id: string) => void;
  onClose: () => void;
}) {
  const api = useCatalogWorkspace();
  const [onlyDifferent, setOnlyDifferent] = useState(false);
  const ids = (kind: CatalogPick["kind"]) =>
    picks
      .filter((p) => p.kind === kind)
      .map((p) => p.id)
      .join(",") || undefined;
  const products = ids("product");
  const vaccines = ids("vaccine");
  const enough = picks.length >= C.CATALOG_COMPARE_MIN;
  const loaded = useSection(
    useCallback(
      async () => (enough ? api.compare({ unitId, products, vaccines }) : null),
      [api, unitId, products, vaccines, enough],
    ),
    0,
  );
  const data = loaded.data;
  const columns = data?.columns ?? [];
  const rows = attributes(columns).map((a) => ({ ...a, different: new Set(columns.map(a.value)).size > 1 }));
  const shown = onlyDifferent ? rows.filter((r) => r.different) : rows;
  const focus = useReturnFocus("[data-catalog-open]");
  const grid = { "--columns": columns.length } as React.CSSProperties;
  const pickOf = (c: Column) => c.product?.id ?? c.vaccine.id;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        {...focus}
        className="flex h-dvh max-h-dvh w-full max-w-none! flex-col gap-0 rounded-none p-0 md:h-auto md:max-h-[92dvh] md:w-[min(96vw,80rem)] md:rounded-xl"
      >
        <div className="space-y-2 border-b p-4 pr-14">
          <DialogTitle className="text-lg font-semibold">Comparação</DialogTitle>
          <DialogDescription>
            Serve para consulta. Não indica que os produtos se substituem e não reserva dose.
          </DialogDescription>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button variant="outline" size="sm" onClick={onClose}>
              <ArrowLeft aria-hidden="true" />
              Voltar à pesquisa
            </Button>
            {columns.length > 1 && (
              <label className="flex min-h-8 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={onlyDifferent}
                  onChange={(event) => setOnlyDifferent(event.target.checked)}
                />
                Mostrar só o que é diferente
              </label>
            )}
            {data && (
              <span className="text-xs text-muted-foreground">Conferido em {moment(data.checkedAt, timeZone)}</span>
            )}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="space-y-3 p-4 empty:hidden">
            <SupplyError error={loaded.error} reload={loaded.reload} />
            {data && <SourceNotice sources={data.sources} onRetry={loaded.reload} />}
            {!!data?.missing && (
              <p role="status" className="rounded-lg bg-warning-soft p-3 text-sm text-warning">
                {plural(data.missing, "item marcado não está mais ativo", "itens marcados não estão mais ativos")} e
                ficou fora da comparação.
              </p>
            )}
            {!enough && (
              <Empty title="Marque pelo menos dois itens">
                Volte à pesquisa e marque outra vacina ou apresentação.
              </Empty>
            )}
            {loaded.loading && enough && (
              <div
                role="status"
                aria-label="Carregando a comparação"
                className="h-64 animate-pulse rounded-xl bg-muted"
              />
            )}
          </div>
          {columns.length > 0 && (
            // Papéis explícitos: no celular as linhas viram grade, e sem eles o leitor de tela perde a tabela.
            <table role="table" className="w-full table-fixed border-collapse text-sm max-md:block" style={grid}>
              <thead role="rowgroup" className="sticky top-0 z-10 bg-popover shadow-sm max-md:block">
                <tr
                  role="row"
                  className="border-b max-md:grid max-md:grid-cols-[repeat(var(--columns),minmax(9.5rem,1fr))]"
                >
                  <th
                    role="columnheader"
                    scope="col"
                    className="w-44 p-3 text-left text-xs font-medium text-muted-foreground max-md:sr-only"
                  >
                    Atributo
                  </th>
                  {columns.map((c) => {
                    const name = c.product?.tradeName ?? c.vaccine.name;
                    return (
                      <th key={c.key} role="columnheader" scope="col" className="min-w-0 p-3 text-left align-top">
                        <span className="flex items-start justify-between gap-2">
                          <span className="min-w-0">
                            <ProductPicture
                              url={c.product?.image?.url ?? null}
                              className="mb-2 size-12 max-sm:hidden"
                            />
                            <span className="block font-semibold break-words">{name}</span>
                            <span className="block text-xs font-normal text-muted-foreground">
                              {c.product
                                ? (c.vaccine.abbreviation ?? c.vaccine.name)
                                : "Todas as apresentações ativas, somadas"}
                            </span>
                          </span>
                          <button
                            type="button"
                            aria-label={`Tirar ${name} da comparação`}
                            className={`flex size-8 shrink-0 items-center justify-center rounded-md hover:bg-muted ${focusClass}`}
                            onClick={() => onRemove(pickOf(c))}
                          >
                            <X aria-hidden="true" className="size-4" />
                          </button>
                        </span>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody role="rowgroup" className="max-md:block">
                {shown.map((row) => (
                  <tr
                    key={row.key}
                    role="row"
                    data-different={row.different || undefined}
                    className={`border-b max-md:grid max-md:grid-cols-[repeat(var(--columns),minmax(9.5rem,1fr))] ${row.different ? "bg-info-soft/50" : ""}`}
                  >
                    <th
                      role="rowheader"
                      scope="row"
                      className="p-3 text-left align-top text-xs font-medium text-muted-foreground max-md:col-span-full max-md:pb-0"
                    >
                      {row.label}
                      {row.different && (
                        <span className="mt-1 block font-semibold text-info max-md:ml-2 max-md:inline">Diferente</span>
                      )}
                      {row.note && <span className="mt-1 block font-normal">{row.note}</span>}
                    </th>
                    {columns.map((c) => (
                      <td key={c.key} role="cell" className="min-w-0 p-3 align-top break-words">
                        {row.cell(c)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {columns.length > 0 && !shown.length && (
            <p className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
              <Equal aria-hidden="true" className="size-4" />
              Os itens são iguais em tudo que está cadastrado.
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
