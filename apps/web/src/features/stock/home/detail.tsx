"use client";
import Link from "next/link";
import { useCallback, type RefObject } from "react";
import type * as C from "@sl/contracts";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { SupplyError, useLoad, useStock } from "../shared";
import { day, focusClass, money, number, percent, useAutoRefresh } from "../center/common";
import { Lots } from "../workspace/drawer";
import { priorityURL, uiScope, unitName } from "../workspace/model";
import { FlagBadge } from "./flags";
import type { VaccineRow } from "./model";

/** A composição do saldo de uma vacina: o físico aberto em partes que não se repetem, e os lotes de cada apresentação. */
export function VaccineDetail({
  row,
  result,
  unit,
  search,
  close,
  focus,
}: {
  row: VaccineRow;
  result: C.StockCenter;
  unit?: string;
  search: string;
  close: () => void;
  focus: RefObject<HTMLElement | null>;
}) {
  const { stock, can, unitId } = useStock();
  const w = result.workspace!;
  const more = !!unit && w.units.length > 1;
  const periodDays = String(result.scope.periodDays) as C.StockCenterPeriod;
  const other = useLoad(
    useCallback(() => (more ? stock.center({ periodDays }) : Promise.resolve(null)), [stock, more, periodDays]),
  );
  useAutoRefresh(other.reload, more);
  const { summary } = row;
  const m = result.scope.financial ? summary?.money : null;
  const scope = uiScope(unit, row.id);
  const parts = (
    [
      ["Disponíveis para uso", row.available],
      ["Reservadas na agenda", row.reserved],
      ["Bloqueadas", row.blocked],
      ["Vencidas", row.expired - row.lines.flatMap((l) => l.positions).reduce(pendingExpired, 0)],
      ["Com cadastro pendente", row.pending],
    ] as const
  ).filter(([, value], i) => i < 2 || value > 0);
  const outside = (
    [
      ["Chegando por transferência", summary?.inTransit ?? 0],
      ["Pedidas por outra unidade", summary?.transferRequested ?? 0],
      ["Compradas e ainda não recebidas", summary?.onOrder ?? 0],
    ] as const
  ).filter(([, value]) => value > 0);
  const analysis = [
    ["Mínimo", summary?.minimum ?? "Não definido"],
    ["Ideal", summary?.ideal ?? "Não definido"],
    ["Máximo", summary?.maximum ?? "Não definido"],
    ["Cobertura", summary?.coverageDays == null ? "Sem histórico" : `${number(summary.coverageDays)} dias`],
    ["Previsão de falta", summary?.ruptureOn ? day(summary.ruptureOn) : "Sem previsão"],
    ["Saída por mês", number(summary?.monthlyOutflow ?? 0)],
    ...(m
      ? [
          ["Custo médio", m.averageCost ? money(m.averageCost, true) : "Sem custo"],
          ["Valor a custo", money(m.costValue)],
          ["Preço por dose", money(m.salePrice)],
          ["Margem bruta", percent(m.grossMarginPct)],
        ]
      : []),
  ] as [string, string | number][];
  const network = other.data ?? (more ? undefined : result);
  // Só quem tem dose: uma lista de zeros não ajuda a decidir de onde trazer.
  const units = network?.scope.units
    .map((u) => {
      const line = network.rows.find((r) => r.unitId === u.id && r.vaccineId === row.id);
      return { id: u.id, name: u.name, available: line?.available ?? 0, physical: line?.physical ?? 0 };
    })
    .filter((u) => u.physical > 0);
  const products = row.lines.filter((l) => l.positions.length > 0);
  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent
        className="gap-5 overflow-y-auto p-5 data-[side=right]:w-full data-[side=right]:sm:max-w-lg sm:p-6"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          focus.current?.focus({ preventScroll: true });
        }}
      >
        <header className="space-y-2 pr-8">
          <SheetTitle className="text-2xl font-bold tracking-tight">{row.name}</SheetTitle>
          <SheetDescription>{unit ? unitName(w, unit) : "Todas as unidades"}</SheetDescription>
          <div className="flex flex-wrap gap-1.5">
            {row.flags.map((flag) => (
              <FlagBadge key={flag.code} flag={flag} />
            ))}
          </div>
        </header>
        <section aria-labelledby="stock-composition" className="space-y-2">
          <h3 id="stock-composition" className="font-semibold">
            Composição do saldo
          </h3>
          <dl className="divide-y rounded-xl border">
            <Part label="Saldo físico" value={row.physical} strong />
            {parts.map(([label, value]) => (
              <Part key={label} label={label} value={value} />
            ))}
          </dl>
          {outside.length > 0 && (
            <dl className="divide-y rounded-xl border border-dashed">
              {outside.map(([label, value]) => (
                <Part key={label} label={label} value={value} />
              ))}
            </dl>
          )}
          {outside.length > 0 && (
            <p className="text-xs text-muted-foreground">O quadro tracejado não entra no saldo.</p>
          )}
        </section>
        <section aria-labelledby="stock-lots" className="space-y-3">
          <h3 id="stock-lots" className="font-semibold">
            Lotes
          </h3>
          {products.length === 0 && <p className="text-sm text-muted-foreground">Nenhum lote com saldo.</p>}
          {products.map((line) => (
            <div key={line.key} className="space-y-2">
              <p className="text-sm font-medium">
                {line.product
                  ? `${line.product.tradeName} · ${line.product.manufacturer}`
                  : "Apresentação não informada"}
              </p>
              <Lots row={line} w={w} filter="all" search={search} financial={result.scope.financial} />
            </div>
          ))}
          {row.pending > 0 && (
            <Link
              href={
                unit === unitId && can("stock.receive")
                  ? priorityURL(unit, row.id)
                  : "/estoque/cadastro-pendente?" + scope
              }
              className="inline-flex py-1 font-medium text-link underline"
            >
              {unit === unitId && can("stock.receive") ? "Regularizar cadastro" : "Consultar pendências"}
            </Link>
          )}
        </section>
        <details className="group rounded-xl border">
          <summary className={`cursor-pointer rounded-xl px-4 py-3 font-semibold ${focusClass}`}>
            {m ? "Mínimo, consumo, custo e margem" : "Mínimo e consumo"}
          </summary>
          <dl className="grid grid-cols-2 gap-3 border-t p-4 sm:grid-cols-3">
            {analysis.map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="font-medium tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          {m && m.unknownCostDoses > 0 && (
            <p className="px-4 pb-4 text-xs text-warning">Custo parcial: {m.unknownCostDoses} doses sem custo.</p>
          )}
        </details>
        {w.units.length > 1 && (
          <section aria-labelledby="stock-units" className="space-y-2">
            <h3 id="stock-units" className="font-semibold">
              Por unidade
            </h3>
            <SupplyError error={other.error} reload={other.reload} />
            {units && units.length === 0 && (
              <p className="text-sm text-muted-foreground">Nenhuma unidade tem dose desta vacina.</p>
            )}
            {units?.map((u) => (
              <p key={u.id} className="flex flex-wrap justify-between gap-1 text-sm">
                <span>{u.name}</span>
                <span className="tabular-nums">
                  {number(u.available)} disponíveis de {number(u.physical)}
                </span>
              </p>
            ))}
          </section>
        )}
        <nav
          aria-label="Ver mais desta vacina"
          className="flex flex-wrap gap-x-4 gap-y-2 text-sm font-semibold text-link"
        >
          <Link className="hover:underline" href={`/estoque/lotes?${scope}`}>
            Lotes e restrições
          </Link>
          <Link className="hover:underline" href={`/estoque/reservas?${scope}`}>
            Reservas
          </Link>
          <Link className="hover:underline" href={`/estoque/historico?unitId=${unit ?? "0"}&vaccineId=${row.id}`}>
            Histórico
          </Link>
          {can("purchases.write") && (
            <Link className="hover:underline" href={`/compras/sugestao?${scope}`}>
              Planejar reposição
            </Link>
          )}
        </nav>
      </SheetContent>
    </Sheet>
  );
}
/** Dose pendente com a validade vencida já conta em "Com cadastro pendente": não aparece duas vezes na composição. */
const pendingExpired = (sum: number, p: { pending: number; days: number | null }) =>
  sum + (p.pending > 0 && p.days !== null && p.days < 0 ? p.pending : 0);
function Part({ label, value, strong = false }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-4 py-2.5">
      <dt className={strong ? "font-semibold" : "text-sm text-muted-foreground"}>{label}</dt>
      <dd className={`tabular-nums ${strong ? "text-lg font-bold" : "font-semibold"}`}>{number(value)}</dd>
    </div>
  );
}
