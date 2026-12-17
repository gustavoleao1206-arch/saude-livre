"use client";
import { useCallback, type RefObject } from "react";
import Link from "next/link";
import type * as C from "@sl/contracts";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { useStock, SupplyError, useLoad } from "../shared";
import { money, day, number, percent, useAutoRefresh } from "../center/common";
import { affected, norm, colors, status, uiScope, priorityURL, unitName, type FilterName, type Line } from "./model";
import { Actions } from "./actions";
export function Status({ row }: { row: Line }) {
  const [label, color] = status(row);
  return (
    <span
      className={
        "inline-flex w-fit items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs font-semibold " +
        colors[color]
      }
    >
      <span className="size-1.5 rounded-full bg-current" />
      {label}
    </span>
  );
}
export function Lots({
  row,
  w,
  filter,
  search,
  financial,
}: {
  row: Line;
  w: C.StockWorkspace;
  filter: FilterName;
  search: string;
  financial: boolean;
}) {
  const match = norm(search);
  const positions = row.positions.filter((p) => affected(p, filter));
  return (
    <ul className="space-y-2">
      {positions.length ? (
        positions.map((p) => {
          const highlight = !!(match && p.lot && norm(p.lot).includes(match));
          const href = p.pending
            ? "/estoque/cadastro-pendente/" + p.id
            : "/estoque/lotes?unidade=" + p.unit + "&lote=" + p.id;
          return (
            <li
              key={p.unit + p.id}
              className={
                "flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3 text-sm " +
                (highlight ? "border-warning" : "")
              }
            >
              <div>
                <Link href={href} className="font-semibold text-link underline-offset-2 hover:underline">
                  {p.lot ? highlight ? <mark>Lote {p.lot}</mark> : "Lote " + p.lot : "Sem lote"}
                </Link>
                <p className="text-xs text-muted-foreground">
                  {unitName(w, p.unit)} ·{" "}
                  {p.expires ? (p.days! < 0 ? "Vencido em " : "Validade ") + day(p.expires) : "Sem validade"}
                </p>
              </div>
              <p className="text-xs">
                {number(p.physical)} físicas · {number(p.available)} livres
                {p.pending > 0 && " · " + number(p.pending) + " pendentes"}
                {p.reserved > 0 && " · " + number(p.reserved) + " reservadas"}
                {p.blocked > 0 && " · " + number(p.blocked) + " bloqueadas"}
                {p.expired > 0 &&
                  " · " +
                    number(p.expired) +
                    (p.days !== null && p.days >= 0 ? " vencidas em frasco aberto" : " vencidas")}
              </p>
              {financial && <span className="text-xs">{p.cost === null ? "Sem custo informado" : money(p.cost)}</span>}
            </li>
          );
        })
      ) : (
        <li className="text-sm text-muted-foreground">Nenhum saldo físico nesta seleção.</li>
      )}
    </ul>
  );
}
export function Detail({
  row,
  result,
  unit,
  close,
  focus,
  selectOrigin,
  search,
}: {
  row: Line;
  result: C.StockCenter;
  unit?: string;
  close: () => void;
  focus: RefObject<HTMLElement | null>;
  selectOrigin: () => void;
  search: string;
}) {
  const { stock, can, unitId } = useStock();
  const w = result.workspace!;
  const more = !!unit && w.units.length > 1;
  const periodDays = String(result.scope.periodDays) as C.StockCenterPeriod;
  const other = useLoad(
    useCallback(() => (more ? stock.center({ periodDays }) : Promise.resolve(null)), [stock, more, periodDays]),
  );
  useAutoRefresh(other.reload, more);
  const summary = row.summary;
  const m = result.scope.financial ? summary?.money : null;
  const product = row.product;
  const filters = uiScope(unit, row.vaccine);
  const metrics = [
    ["Físico", row.physical],
    ["Disponível", row.available],
    ["Reservado", row.reserved],
    ["Pendente", row.pending],
    ["Bloqueado", row.blocked],
    ["Vencido", row.expired],
  ] as const;
  const describe = [
    ["Mínimo", summary?.minimum ?? "—"],
    ["Ideal", summary?.ideal ?? "—"],
    ["Máximo", summary?.maximum ?? "—"],
    ["Cobertura", summary?.coverageDays == null ? "Sem histórico" : number(summary.coverageDays) + " dias"],
    ["Previsão de falta", summary?.ruptureOn ? day(summary.ruptureOn) : "Sem previsão"],
    ["Em trânsito", summary?.inTransit ?? 0],
    ...(m
      ? [
          ["Custo médio", m.averageCost ? money(m.averageCost, true) : "Sem custo"],
          ["Preço por dose", money(m.salePrice)],
          ["Margem bruta", percent(m.grossMarginPct)],
        ]
      : []),
  ];
  return (
    <Sheet
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <SheetContent
        className="gap-5 overflow-y-auto p-5 data-[side=right]:w-full data-[side=right]:sm:max-w-lg sm:p-6"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          focus.current?.focus({ preventScroll: true });
        }}
      >
        <div className="space-y-2 pr-8">
          <Status row={row} />
          <SheetTitle className="text-2xl tracking-tight">{row.name}</SheetTitle>
          <SheetDescription>
            {product
              ? product.tradeName +
                " · " +
                product.manufacturer +
                " · " +
                product.dosesPerVial +
                " dose(s) por frasco" +
                (product.vialsPerPack ? " · " + product.vialsPerPack + " frasco(s) por embalagem" : "") +
                (product.gtin ? " · GTIN " + product.gtin : "")
              : "Apresentação não identificada"}
          </SheetDescription>
          <div className="text-sm font-medium">{unit ? unitName(w, unit) : "Todas as unidades"}</div>
        </div>
        <dl className="grid grid-cols-3 gap-2">
          {metrics.map(([k, v]) => (
            <div key={k} className="rounded-lg bg-muted px-3 py-2">
              <dt className="text-xs text-muted-foreground">{k}</dt>
              <dd className="text-lg font-semibold">{number(v)}</dd>
            </div>
          ))}
        </dl>
        <section className="space-y-2">
          <h3 className="font-semibold">Lotes e origens</h3>
          <Lots row={row} w={w} filter="all" search={search} financial={result.scope.financial} />
          {row.pending > 0 && (
            <Link
              href={
                unit === unitId && can("stock.receive")
                  ? priorityURL(unit, row.vaccine)
                  : "/estoque/cadastro-pendente?" + filters
              }
              className="inline-flex py-1 font-medium text-link underline"
            >
              {unit === unitId && can("stock.receive") ? "Regularizar cadastro" : "Consultar pendências"}
            </Link>
          )}
        </section>
        <section className="space-y-3">
          <h3 className="font-semibold">Vacina · todas as apresentações</h3>
          <dl className="grid grid-cols-2 gap-3 border-y py-3 sm:grid-cols-3">
            {describe.map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="font-medium">{v}</dd>
              </div>
            ))}
          </dl>
          {m && m.unknownCostDoses > 0 && (
            <p className="text-xs text-warning">Custo parcial · {m.unknownCostDoses} sem custo</p>
          )}
          <SupplyError error={other.error} reload={other.reload} />
          {w.units.length > 1 && (
            <div className="space-y-1">
              {(other.data ?? (!more ? result : undefined))?.scope.units.map((u) => {
                const line = (other.data ?? result).rows.find((r) => r.unitId === u.id && r.vaccineId === row.vaccine);
                return (
                  <p key={u.id} className="flex flex-wrap justify-between gap-1">
                    <span>{u.name}</span>
                    <span>
                      {number(line?.physical ?? 0)} físicas · {number(line?.available ?? 0)} livres
                    </span>
                  </p>
                );
              })}
            </div>
          )}
          <div className="flex flex-wrap gap-3 font-semibold text-link">
            <Link
              className="hover:underline"
              href={"/estoque/historico?unitId=" + (unit ?? "0") + "&vaccineId=" + row.vaccine}
            >
              Histórico
            </Link>
            <Link className="hover:underline" href={"/estoque/reservas?" + filters}>
              Reservas
            </Link>
            <Link className="hover:underline" href={"/estoque/lotes?" + filters}>
              Lotes e restrições
            </Link>
            {can("purchases.write") && (
              <Link className="hover:underline" href={"/compras/sugestao?" + filters}>
                Planejar reposição
              </Link>
            )}
          </div>
        </section>
        <Actions
          unit={unit}
          vaccine={row.vaccine}
          selectOrigin={() => {
            close();
            selectOrigin();
          }}
        />
      </SheetContent>
    </Sheet>
  );
}
