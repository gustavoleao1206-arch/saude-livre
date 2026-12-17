"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowUpRight, CalendarClock, ChevronDown, CircleAlert, ShoppingCart } from "lucide-react";
import { localDateTimeOf, type PackageCoverage, type PackageDemand } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { dateLabel, useCommerce } from "@/features/sales/shared";
import { CoverageTransfer } from "./coverage-transfer";

type Row = PackageDemand["items"][number];
type Unit = PackageCoverage["units"][number];
const doses = (n: number) => `${n} ${n === 1 ? "dose" : "doses"}`;
const shortage = (n: number) => (n === 1 ? "Falta 1 dose" : `Faltam ${n} doses`);

function Suggestion({ unit, vaccineId, period }: { unit: Unit; vaccineId: string; period: PackageDemand }) {
  const { unitId, session, can, timezone } = useCommerce();
  if (!unit.missing) return null;
  if (unit.unitId !== unitId) {
    const allowed = session.units.find((u) => u.id === unit.unitId)?.permissions ?? session.networkPermissions;
    return allowed.includes("purchases.write") ? (
      <p className="text-xs text-muted-foreground">Ative {unit.unitName} para revisar a falta em Compras.</p>
    ) : null;
  }
  if (!can("purchases.write")) return null;
  const today = localDateTimeOf(new Date(), timezone).date;
  if (period.to < today) return null;
  const horizon = Math.round((Date.parse(period.to) - Date.parse(today)) / 86400000) + 1;
  const params = new URLSearchParams({
    origem: "pacotes",
    unitId,
    vaccineId,
    from: period.from,
    to: period.to,
    coverageDays: String(Math.min(180, Math.max(7, horizon))),
  });
  return (
    <Button asChild className="h-auto min-h-10 w-fit max-w-full whitespace-normal px-3" size="sm">
      <Link prefetch={false} href={`/compras/sugestao?${params}`}>
        <ShoppingCart aria-hidden="true" /> Revisar em Compras <ArrowUpRight aria-hidden="true" />
        <span className="sr-only"> para {unit.unitName}</span>
      </Link>
    </Button>
  );
}

function Calculation({ unit, vaccineId, period }: { unit: Unit; vaccineId: string; period: PackageDemand }) {
  const { unitId, timezone, can } = useCommerce();
  const today = localDateTimeOf(new Date(), timezone).date;
  const horizon = Math.round((Date.parse(period.to) - Date.parse(today)) / 86400000) + 1;
  return (
    <div className="min-w-0 space-y-3 rounded-lg border bg-background p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold">{unit.unitName}</h4>
        <Suggestion unit={unit} vaccineId={vaccineId} period={period} />
      </div>
      <p>
        {unit.scheduled} agendadas − {unit.reserved} com reserva válida − {unit.fromFreeStock} cobertas pelo saldo livre{" "}
        = <strong>{doses(unit.missing)} sem cobertura atual.</strong>
        {unit.firstShortage && ` Primeira falta em ${dateLabel(unit.firstShortage)}.`}
      </p>
      <p>
        Se os pedidos enviados chegarem no prazo, cobrem {doses(unit.fromOrders)}. Falta projetada de{" "}
        <strong>{doses(unit.projectedMissing)}</strong>
        {unit.firstProjectedShortage && ` a partir de ${dateLabel(unit.firstProjectedShortage)}`}.
      </p>
      {unit.withoutDate > 0 && (
        <p className="flex gap-1.5 text-muted-foreground">
          <CalendarClock className="size-4 shrink-0" aria-hidden="true" />
          Previsão separada de {doses(unit.withoutDate)} sem agendamento.
        </p>
      )}
      {unit.projectedMissing > 0 && unitId === unit.unitId && can("stock.read") && horizon > 0 && horizon <= 180 && (
        <CoverageTransfer unit={unit} vaccineId={vaccineId} horizonDays={Math.max(7, horizon)} />
      )}
      {!!unit.days.length && (
        <div
          className="max-h-72 overflow-auto rounded-md border focus-visible:outline-2 focus-visible:outline-ring"
          tabIndex={0}
          role="region"
          aria-label={`Memória por dia em ${unit.unitName}`}
        >
          <table className="w-full table-fixed text-right text-xs tabular-nums">
            <caption className="sr-only">Cobertura diária de {unit.unitName}</caption>
            <thead className="sticky top-0 bg-muted">
              <tr className="[&_th]:p-1.5">
                <th scope="col" className="w-[5.9rem] text-left">
                  Data
                </th>
                <th scope="col">Agenda</th>
                <th scope="col" className="hidden @[680px]:table-cell">
                  Reservas
                </th>
                <th scope="col" className="hidden @[680px]:table-cell">
                  Do saldo livre
                </th>
                <th scope="col">Falta</th>
                <th scope="col" className="hidden @[680px]:table-cell">
                  De pedidos
                </th>
                <th scope="col">Após entregas</th>
              </tr>
            </thead>
            <tbody>
              {unit.days.map((day) => (
                <tr className="border-t [&_td]:p-1.5" key={day.date}>
                  <th className="p-1.5 text-left font-medium" scope="row">
                    {dateLabel(day.date)}
                  </th>
                  <td>{day.scheduled}</td>
                  <td className="hidden @[680px]:table-cell">{day.reserved}</td>
                  <td className="hidden @[680px]:table-cell">{day.fromFreeStock}</td>
                  <td className={day.missing ? "font-semibold text-danger" : ""}>{day.missing}</td>
                  <td className="hidden @[680px]:table-cell">{day.fromOrders}</td>
                  <td>{day.projectedMissing}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function DemandLine({ item, period }: { item: Row; period: PackageDemand }) {
  const c = item.coverage;
  const [open, setOpen] = useState(false);
  const missing = item.missingForScheduled;
  return (
    <tbody className="block min-w-0 border-t @[850px]:table-row-group">
      <tr className="grid min-w-0 grid-cols-2 items-start gap-y-2 py-3 [&_td]:px-3 @[850px]:table-row @[850px]:[&_td]:py-4">
        <th scope="row" className="col-span-2 px-3 text-left font-semibold @[850px]:py-4">
          {item.vaccineName}
          {c?.firstShortage && (
            <span className="mt-1 block text-xs font-medium text-danger">Risco em {dateLabel(c.firstShortage)}</span>
          )}
        </th>
        <td>
          <span className="block text-xs text-muted-foreground @[850px]:hidden">A entregar</span>
          {item.toDeliver.packages} de pacote
          <span className="block text-muted-foreground">{item.toDeliver.single} avulsas</span>
        </td>
        <td>
          <span className="block text-xs text-muted-foreground @[850px]:hidden">Sem data</span>
          {c?.withoutDate ?? "A conferir"}
        </td>
        <td>
          <span className="block text-xs text-muted-foreground @[850px]:hidden">Agendadas</span>
          {item.scheduled}
          {c && <span className="block text-muted-foreground">{c.reserved} com reserva</span>}
        </td>
        <td>
          <span className="block text-xs text-muted-foreground @[850px]:hidden">Saldo livre hoje</span>
          {item.stock.length ? (
            <ul className="space-y-1">
              {item.stock.map((s) => (
                <li key={s.unitId}>
                  <strong>{s.available}</strong> · {s.unitName}
                </li>
              ))}
            </ul>
          ) : (
            "0"
          )}
        </td>
        <td className="col-span-2">
          {missing > 0 ? (
            <strong className="flex items-center gap-1 text-danger">
              <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
              {shortage(missing)}
            </strong>
          ) : item.scheduled ? (
            <span className="block font-medium">Agenda coberta</span>
          ) : (
            <span className="block text-muted-foreground">Sem agendamento no período</span>
          )}
          {c && missing > 0 && (
            <span className="block text-muted-foreground">Após entregas · {doses(c.projectedMissing)}</span>
          )}
          {c && (
            <Button
              type="button"
              size="sm"
              variant="link"
              className="h-auto max-w-full whitespace-normal px-0!"
              aria-expanded={open}
              aria-label={`${open ? "Fechar" : "Ver"} cálculo de ${item.vaccineName}`}
              onClick={() => setOpen(!open)}
              aria-controls={`demand-${item.vaccineId}`}
            >
              {open ? "Fechar cálculo" : "Ver cálculo"}
              <ChevronDown aria-hidden="true" className={open ? "rotate-180" : ""} />
            </Button>
          )}
        </td>
      </tr>
      {c && (
        <tr id={`demand-${item.vaccineId}`} hidden={!open} className={open ? "block @[850px]:table-row" : "hidden"}>
          <td colSpan={6} className="block bg-muted/40 p-3 @[850px]:table-cell">
            {open && (
              <div className="grid min-w-0 gap-3">
                {c.units.map((u) => (
                  <Calculation key={u.unitId} unit={u} vaccineId={item.vaccineId} period={period} />
                ))}
              </div>
            )}
          </td>
        </tr>
      )}
    </tbody>
  );
}

export function PackageDemandResults({
  demand,
  onFilter,
}: {
  demand: PackageDemand;
  onFilter: (vaccineId: string) => void;
}) {
  const [limit, setLimit] = useState(25);
  const missing = demand.items.filter((item) => item.missingForScheduled > 0);
  const risk = [...missing].sort((a, b) =>
    (a.coverage?.firstShortage ?? "9999-12-31").localeCompare(b.coverage?.firstShortage ?? "9999-12-31"),
  );
  const first = risk[0];
  const list = [...risk, ...demand.items.filter((i) => !i.missingForScheduled)];
  const count = missing.reduce((n, v) => n + v.missingForScheduled, 0);
  const projected = missing.every((v) => !!v.coverage)
    ? missing.reduce((n, v) => n + v.coverage!.projectedMissing, 0)
    : null;
  return (
    <div className="min-w-0 space-y-3">
      {first && (
        <aside className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning-soft p-4 text-sm">
          <div className="flex min-w-0 items-start gap-2">
            <CircleAlert aria-hidden="true" className="size-5 shrink-0 text-warning" />
            <div>
              <h3 className="font-semibold">{shortage(count)} para os agendamentos</h3>
              {first.coverage?.firstShortage && (
                <p>
                  Primeira falta possível em {dateLabel(first.coverage.firstShortage)} · {first.vaccineName}.
                </p>
              )}
              {projected !== null && <p>Falta projetada após as entregas de compras · {doses(projected)}.</p>}
            </div>
          </div>
          {demand.items.length > 1 && first.coverage?.firstShortage && (
            <Button variant="outline" size="sm" onClick={() => onFilter(first.vaccineId)}>
              Filtrar pela primeira falta
            </Button>
          )}
        </aside>
      )}
      <section className="min-w-0 rounded-xl border bg-card text-sm">
        <div className="space-y-1 px-3 py-3">
          <h3 className="font-semibold">Cobertura da agenda</h3>
          <p className="text-muted-foreground">
            O total a entregar inclui doses já agendadas. As doses sem data ficam separadas da falta para a agenda.
          </p>
          <details>
            <summary className="min-h-9 cursor-pointer py-2 font-medium text-link focus-visible:outline-2 focus-visible:outline-ring">
              Como calculamos a falta
            </summary>
            <div className="space-y-2 pb-2 text-muted-foreground">
              <p>
                A entrega segue a unidade da venda. O cálculo do atendimento usa a unidade agendada e conta uma vez cada
                dose. Cada reserva precisa estar ativa e vinculada ao mesmo compromisso.
              </p>
              <p>
                O saldo livre de hoje exclui bloqueios, reservas, recolhimentos e doses vencidas. Usamos primeiro as
                doses que vencem antes, respeitando a validade na hora marcada e os agendamentos anteriores ao filtro.
              </p>
              <p>
                A projeção só considera o que falta receber de pedidos enviados, com chegada prevista de hoje até a data
                da dose. Confirme horário, quantidade e validade. Transferências sem data e o excedente de outra unidade
                ficam fora.
              </p>
              <p>
                Para revisar a necessidade, abra o cálculo da vacina. Quem pode fazer pedidos na unidade ativa tem
                acesso à sugestão de compra.
              </p>
            </div>
          </details>
        </div>
        <table className="block w-full min-w-0 text-left text-sm tabular-nums @[850px]:table @[850px]:table-fixed">
          <caption className="sr-only">Demanda para compras por vacina</caption>
          <thead className="sr-only bg-muted/60 text-xs @[850px]:not-sr-only @[850px]:table-header-group">
            <tr className="[&_th]:p-3">
              <th scope="col" className="w-[21%]">
                Vacina
              </th>
              <th scope="col" className="w-[15%]">
                A entregar
              </th>
              <th scope="col" className="w-[10%]">
                Sem data
              </th>
              <th scope="col" className="w-[13%]">
                Agendadas
              </th>
              <th scope="col" className="w-[19%]">
                Saldo livre hoje
              </th>
              <th scope="col">Falta no período</th>
            </tr>
          </thead>
          {list.slice(0, limit).map((item) => (
            <DemandLine key={item.vaccineId} item={item} period={demand} />
          ))}
        </table>
        {!list.length && <p className="border-t p-4">Nenhuma demanda para os filtros.</p>}
        {list.length > limit && (
          <Button className="m-2" variant="link" onClick={() => setLimit(limit + 25)}>
            Ver mais vacinas ({limit} de {list.length})
          </Button>
        )}
      </section>
    </div>
  );
}
