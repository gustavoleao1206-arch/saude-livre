"use client";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { StockPage, Filter, useLoad, useStock, dateTime } from "../shared";
import {
  CenterFilters,
  CenterState,
  EmptySelection,
  Levels,
  useCenter,
  count,
  number,
  money,
  percent,
  day,
  focusClass,
} from "./common";
import { toggleValue, validId } from "./url";
import { LotCard } from "./lot-card";
const numeric = [
  ["physical", "Físico"],
  ["available", "Disponível"],
  ["reserved", "Reservado"],
  ["quarantine", "Quarentena"],
  ["expired", "Vencido"],
  ["pendingRegistration", "Cadastro pendente"],
  ["inTransit", "Em trânsito"],
  ["onOrder", "Pedido de compra"],
  ["monthlyOutflow", "Saída mensal"],
  ["coverageDays", "Cobertura (dias)"],
] as const;
const moneyColumns = [
  ["averageCost", "Custo médio"],
  ["lastCost", "Último custo"],
  ["salePrice", "Preço"],
  ["grossMarginPct", "Margem bruta (%)"],
  ["costValue", "Valor em estoque"],
] as const;
const situationLabels = {
  ...C.STOCK_SITUATION_LABELS,
  available: "Com doses disponíveis",
  reserved: "Com doses reservadas",
};
type Situation = keyof typeof situationLabels;
function rowValue(row: C.StockCenterRow, key: string): string | number | null {
  if (key === "ruptura") return row.ruptureOn;
  if (key === "validade") return row.nextExpiry?.expiresOn ?? null;
  if (moneyColumns.some(([k]) => k === key)) {
    const value = row.money?.[key as keyof NonNullable<C.StockCenterRow["money"]>];
    return value == null ? null : Number(value);
  }
  return (row[key as keyof C.StockCenterRow] ?? null) as string | number | null;
}
export function CurrentStockPage() {
  return (
    <StockPage title="Estoque atual">
      <CurrentStock />
    </StockPage>
  );
}
function CurrentStock() {
  const center = useCenter();
  const { data, url } = center;
  const [selected, select] = useState<C.StockCenterRow | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const search = url.params.get("busca") ?? "";
  const vaccineId = validId(url.params.get("vacina"));
  const situations = (url.params.get("situacao") ?? "").split(",").filter((s): s is Situation => s in situationLabels);
  const consolidated = data.data?.scope.consolidated && url.params.get("visao") === "consolidado";
  const financial = data.data?.scope.financial ?? false;
  const sortOptions = {
    vaccineName: "Vacina",
    unitName: "Unidade",
    ...Object.fromEntries(numeric),
    minimum: "Mínimo",
    ideal: "Ideal",
    maximum: "Máximo",
    outflowDoses: "Saída no período",
    ruptura: "Ruptura prevista",
    validade: "Próximo vencimento",
    ...(financial ? Object.fromEntries(moneyColumns) : {}),
  };
  const requestedSort = url.params.get("ordenar") ?? "vaccineName";
  const sort = requestedSort in sortOptions ? requestedSort : "vaccineName";
  const descending = url.params.get("direcao") === "desc";
  const source = consolidated ? data.data?.vaccines : data.data?.rows;
  const normalize = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase("pt-BR");
  const rows = (source ?? [])
    .filter(
      (r) =>
        (!vaccineId || r.vaccineId === vaccineId) &&
        normalize(r.vaccineName).includes(normalize(search)) &&
        (!situations.length ||
          situations.some((s) =>
            s === "available" || s === "reserved" ? r[s] > 0 : r.level === s || r.flags.some((f) => f === s),
          )),
    )
    .sort((a, b) => {
      const va = rowValue(a, sort),
        vb = rowValue(b, sort);
      if (va === null || vb === null) return va === vb ? 0 : va === null ? 1 : -1;
      const result =
        typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), "pt-BR");
      return descending ? -result : result;
    });
  const clear = () =>
    url.update({
      busca: undefined,
      vacina: undefined,
      situacao: undefined,
      visao: undefined,
      unidade: center.activeUnitId,
      periodo: "90",
      ordenar: undefined,
      direcao: undefined,
    });
  const open = (row: C.StockCenterRow, element: HTMLElement) => {
    trigger.current = element;
    select(row);
  };
  const sortBy = (key: string) =>
    url.update({ ordenar: key, direcao: sort === key && !descending ? "desc" : undefined });
  const heading = (key: string, label: string) => (
    <th
      key={key}
      scope="col"
      aria-sort={sort === key ? (descending ? "descending" : "ascending") : "none"}
      className="border-b p-3"
    >
      <button className={`flex items-center gap-1 whitespace-nowrap ${focusClass}`} onClick={() => sortBy(key)}>
        {label}
        <span aria-hidden="true">{sort === key ? (descending ? "↓" : "↑") : "↕"}</span>
      </button>
    </th>
  );
  return (
    <>
      <CenterFilters center={center}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Filter
            label="Buscar vacina"
            value={search}
            onChange={(value) => url.update({ busca: value || undefined })}
          />
          {data.data?.scope.consolidated && (
            <Filter
              label="Visualização"
              value={consolidated ? "consolidado" : "unidade"}
              onChange={(v) => url.update({ visao: v })}
              options={{ unidade: "Por unidade", consolidado: "Consolidado por vacina" }}
            />
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Filter
            label="Ordenar por"
            value={sort}
            onChange={(value) => url.update({ ordenar: value })}
            options={sortOptions}
          />
          <Filter
            label="Ordem"
            value={descending ? "desc" : "asc"}
            onChange={(value) => url.update({ direcao: value })}
            options={{ asc: "Crescente", desc: "Decrescente" }}
          />
        </div>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Situação</legend>
          <div className="flex flex-wrap gap-2">
            {Object.entries(situationLabels).map(([value, label]) => (
              <label key={value} className="flex min-h-10 items-center gap-2 rounded-lg border px-3 py-2 text-xs">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={situations.includes(value as Situation)}
                  onChange={() => url.update({ situacao: toggleValue(situations, value) })}
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        {(vaccineId || search || situations.length > 0) && (
          <Button variant="ghost" onClick={clear}>
            Limpar filtros
          </Button>
        )}
      </CenterFilters>
      <CenterState state={data} layout="table" />
      {data.data && !rows.length && <EmptySelection onClear={clear} />}
      {rows.length > 0 && (
        <>
          <p className="text-sm text-muted-foreground">
            {number(rows.length)} {consolidated ? "vacinas" : "linhas de unidade e vacina"}. Selecione uma linha para
            ver os lotes.
          </p>
          <div className="grid gap-3 md:hidden">
            {rows.map((r) => (
              <button
                key={`${r.unitId}:${r.vaccineId}`}
                className={`space-y-3 rounded-xl border bg-card p-4 text-left ${focusClass}`}
                onClick={(e) => open(r, e.currentTarget)}
              >
                <span className="block font-semibold">{r.vaccineName}</span>
                <span className="block text-xs text-muted-foreground">{r.unitName}</span>
                <Levels row={r} />
                <span className="block text-sm">
                  Físico: {number(r.physical)} · Disponível: {number(r.available)}
                  <br />
                  Cadastro pendente: {number(r.pendingRegistration)}
                </span>
                <span className="block text-sm">
                  Cobertura: {number(r.coverageDays)} dias{r.coverageDays === null ? " · Sem saída no período" : ""}
                </span>
                <span className="block text-xs">
                  Próximo vencimento:{" "}
                  {r.nextExpiry
                    ? `${r.nextExpiry.lotNumber} · ${day(r.nextExpiry.expiresOn)} · ${number(r.nextExpiry.daysToExpiry)} dias`
                    : "—"}
                </span>
              </button>
            ))}
          </div>
          <div
            role="region"
            aria-label="Estoque atual por vacina"
            tabIndex={0}
            className={`hidden max-w-full overflow-x-auto rounded-xl border bg-card md:block ${focusClass}`}
          >
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Estoque atual por vacina</caption>
              <thead>
                <tr>
                  {heading("vaccineName", "Vacina")}
                  {!consolidated && data.data?.scope.consolidated && heading("unitName", "Unidade")}
                  {numeric.slice(0, 8).map(([key, label]) => heading(key, label))}
                  <th scope="col" className="border-b p-3 whitespace-nowrap">
                    Mínimo / Ideal / Máximo
                  </th>
                  {numeric.slice(8).map(([key, label]) => heading(key, label))}
                  {heading("ruptura", "Ruptura prevista")}
                  {heading("validade", "Próximo vencimento")}
                  <th scope="col" className="border-b p-3">
                    Situação
                  </th>
                  {financial && moneyColumns.map(([key, label]) => heading(key, label))}
                </tr>
              </thead>
              <tbody className="[&_td]:border-b [&_td]:p-3 [&_td]:align-top [&_td]:tabular-nums">
                {rows.map((r) => (
                  <tr
                    key={`${r.unitId}:${r.vaccineId}`}
                    tabIndex={0}
                    className={`cursor-pointer hover:bg-muted/40 ${focusClass}`}
                    onClick={(e) => open(r, e.currentTarget)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && e.target === e.currentTarget) open(r, e.currentTarget);
                    }}
                    aria-label={`Detalhar ${r.vaccineName} · ${r.unitName}`}
                  >
                    <td className="min-w-52">
                      <button
                        className={`font-medium text-left ${focusClass}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          open(r, e.currentTarget);
                        }}
                      >
                        {r.vaccineName}
                      </button>
                      <p className="mt-1 text-xs text-muted-foreground">{r.manufacturers.join(", ")}</p>
                    </td>
                    {!consolidated && data.data?.scope.consolidated && <td>{r.unitName}</td>}
                    {numeric.slice(0, 8).map(([k]) => (
                      <td key={k}>{number(r[k])}</td>
                    ))}
                    <td className="whitespace-nowrap">
                      {number(r.minimum)} / {number(r.ideal)} / {number(r.maximum)}
                    </td>
                    {numeric.slice(8).map(([k]) => (
                      <td key={k} title={r[k] === null ? "Sem saída no período" : undefined}>
                        {number(r[k])}
                      </td>
                    ))}
                    <td title={r.ruptureOn === null ? "Sem saída no período" : undefined}>{day(r.ruptureOn)}</td>
                    <td className="min-w-40">
                      {r.nextExpiry ? (
                        <>
                          {r.nextExpiry.lotNumber}
                          <br />
                          {day(r.nextExpiry.expiresOn)}
                          <br />
                          <span className="text-xs text-muted-foreground">
                            {number(r.nextExpiry.daysToExpiry)} dias
                          </span>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="min-w-48">
                      <Levels row={r} />
                    </td>
                    {financial &&
                      moneyColumns.map(([k]) => (
                        <td
                          key={k}
                          className="whitespace-nowrap"
                          title={
                            r.money?.[k] == null
                              ? k === "salePrice"
                                ? "Sem preço vigente único nesta seleção"
                                : k === "grossMarginPct"
                                  ? "Sem custo ou preço para calcular a margem"
                                  : "Sem custo de entrada registrado"
                              : undefined
                          }
                        >
                          {!r.money
                            ? "—"
                            : k === "grossMarginPct"
                              ? percent(r.money[k])
                              : k === "salePrice" && consolidated && r.money.salePrice === null
                                ? "— · Sem preço único; ausente ou varia por unidade"
                                : money(r.money[k], k === "averageCost" || k === "lastCost")}
                        </td>
                      ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <Sheet
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) select(null);
        }}
      >
        <SheetContent
          className="data-[side=right]:w-full data-[side=right]:sm:max-w-2xl overflow-y-auto motion-reduce:transition-none motion-reduce:animate-none"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            trigger.current?.focus();
          }}
        >
          {selected && (
            <RowDetail
              key={`${selected.unitId}:${selected.vaccineId}`}
              row={selected}
              financial={financial}
              periodDays={center.periodDays}
            />
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
function RowDetail({
  row,
  financial,
  periodDays,
}: {
  row: C.StockCenterRow;
  financial: boolean;
  periodDays: C.StockCenterPeriod;
}) {
  const { stock, session, timezone: activeTimezone } = useStock();
  const timezone = session.units.find((u) => u.id === row.unitId)?.timezone ?? activeTimezone;
  const lots = useLoad(
    useCallback(
      () => stock.centerLots({ unitId: row.unitId ?? undefined, vaccineId: row.vaccineId, periodDays }),
      [stock, row.unitId, row.vaccineId, periodDays],
    ),
  );
  const params = new URLSearchParams({ vacina: row.vaccineId, unidade: row.unitId ?? "0", periodo: periodDays });
  return (
    <>
      <SheetHeader className="pr-12">
        <SheetTitle>{row.vaccineName}</SheetTitle>
        <SheetDescription>
          {row.unitName} · {row.manufacturers.join(", ")}
        </SheetDescription>
      </SheetHeader>
      <div className="space-y-5 px-4 pb-6">
        <Levels row={row} />
        <dl className="grid grid-cols-2 gap-3 text-sm">
          {[
            ...numeric,
            ["transferRequested", "Transferências solicitadas"],
            ["outflowDoses", "Saída no período"],
            ["minimum", "Mínimo"],
            ["ideal", "Ideal"],
            ["maximum", "Máximo"],
          ].map(([key, label]) => (
            <div key={key}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd>{number(row[key as keyof C.StockCenterRow] as number | null)}</dd>
            </div>
          ))}
          <div>
            <dt>Ruptura prevista</dt>
            <dd>
              {day(row.ruptureOn)}
              {row.ruptureOn === null && " · Sem saída no período"}
            </dd>
          </div>
          <div>
            <dt>Última saída</dt>
            <dd>{row.lastOutflowAt ? dateTime(row.lastOutflowAt, timezone) : "—"}</dd>
          </div>
          <div>
            <dt>Última entrada</dt>
            <dd>{row.lastEntryAt ? dateTime(row.lastEntryAt, timezone) : "—"}</dd>
          </div>
        </dl>
        <p className="text-sm">Fornecedores: {row.suppliers.map((s) => s.name).join(", ") || "Não registrados"}</p>
        {financial && row.money && (
          <div className="space-y-2 rounded-lg border p-3 text-sm">
            <h3 className="font-semibold">Valores</h3>
            {moneyColumns.map(([k, label]) => (
              <p key={k}>
                {label}:{" "}
                {k === "grossMarginPct"
                  ? percent(row.money![k])
                  : money(row.money![k], k === "averageCost" || k === "lastCost")}
              </p>
            ))}
            <p>Valor de venda: {money(row.money.saleValue)}</p>
            {row.money.unknownCostDoses > 0 && (
              <p>{count(row.money.unknownCostDoses, "dose sem custo de entrada", "doses sem custo de entrada")}</p>
            )}
          </div>
        )}
        <nav aria-label="Ações da vacina" className="flex flex-wrap gap-2">
          {[
            [`/estoque/lotes?${params}`, "Ver lotes"],
            ["/estoque/transferencias/pedir", "Pedir transferência"],
            ["/compras/sugestao", "Sugestão de compra"],
            ["/estoque/minimos", "Ajustar mínimo, ideal e máximo"],
          ].map(([path, label]) => (
            <Link key={path} href={path!} className={`rounded-lg border px-3 py-2 text-sm ${focusClass}`}>
              {label}
            </Link>
          ))}
        </nav>
        <h3 className="font-semibold">Lotes por validade · FEFO</h3>
        <CenterState state={lots} />
        {lots.data?.items.map((item) => (
          <LotCard
            key={`${item.unitId}:${item.lot.id}`}
            item={item}
            financial={financial && lots.data!.financial}
            timezone={session.units.find((u) => u.id === item.unitId)?.timezone ?? timezone}
            anchor={false}
          />
        ))}
        {lots.data && !lots.data.items.length && <p>Nenhum lote com saldo nesta seleção.</p>}
      </div>
    </>
  );
}
