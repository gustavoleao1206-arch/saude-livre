"use client";

import { useState } from "react";
import Link from "next/link";
import type { PackageReport } from "@sl/contracts";
import { ArrowUpRight, CalendarCheck, ChartNoAxesColumn, PhoneCall } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCommerce, dateLabel, formatMoney } from "@/features/sales/shared";

type Selection = (field: "packageId" | "vaccineId", id: string) => void;
const doseLabels = ["Aplicadas no período", "Pendentes hoje", "Agendadas hoje", "Vencidas hoje"];
const doseCells = (d: PackageReport["doses"]) => [d.applied, d.pending, d.scheduled, d.expired];

function Indicators({ values }: { values: [string, number | string][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-2 gap-y-3 @[420px]:grid-cols-3">
      {values.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-sm text-muted-foreground">{label}</dt>
          <dd className="text-lg font-semibold tabular-nums tracking-tight">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function SummaryTable({
  caption,
  labels,
  rows,
}: {
  caption: string;
  labels: string[];
  rows: { key: string; cells: (string | number)[] }[];
}) {
  const [limit, setLimit] = useState(20);
  return (
    <>
      <table className="block w-full text-left text-sm tabular-nums @[900px]:table @[900px]:table-fixed">
        <caption className="sr-only">{caption}</caption>
        <thead className="sr-only bg-muted/60 text-right text-xs font-medium @[900px]:not-sr-only @[900px]:table-header-group">
          <tr>
            {labels.map((label, i) => (
              <th
                key={label}
                className={
                  !i
                    ? "w-[18%] px-2 py-3 text-left"
                    : i >= 2 && i <= 4 && labels.length > 5
                      ? "w-[12.5%] px-2 py-3"
                      : "px-2 py-3"
                }
                scope="col"
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="block @[900px]:table-row-group">
          {rows.slice(0, limit).map(({ key, cells }) => (
            <tr
              key={key}
              className="grid min-w-0 grid-cols-2 gap-y-3 border-t py-3 @[480px]:grid-cols-4 @[900px]:table-row"
            >
              <th scope="row" className="col-span-full px-2 font-medium @[900px]:py-3">
                {cells[0]}
              </th>
              {cells.slice(1).map((cell, i) => (
                <td key={labels[i + 1]} className="min-w-0 px-2 @[900px]:py-3 @[900px]:text-right">
                  <span aria-hidden="true" className="block text-xs text-muted-foreground @[900px]:hidden">
                    {labels[i + 1]}
                  </span>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > limit && (
        <Button variant="link" onClick={() => setLimit(limit + 20)}>
          Ver mais ({limit} de {rows.length})
        </Button>
      )}
    </>
  );
}

function Comparison({ report, onFilter }: { report: PackageReport; onFilter: Selection }) {
  const [kind, setKind] = useState<"applied" | "pending" | "scheduled" | "expired">("pending");
  const [by, setBy] = useState<"packageId" | "vaccineId">("packageId");
  const [expanded, setExpanded] = useState(false);
  const labels = { pending: "A agendar", scheduled: "Agendadas", expired: "Vencidas", applied: "Aplicadas" };
  const packages = report.byPackage.map((p) => ({ name: p.packageName, id: p.packageId, doses: p.doses }));
  const vaccines = report.byVaccine.map((v) => ({ name: v.vaccineName, id: v.vaccineId, doses: v.doses }));
  if (packages.length < 2 && vaccines.length < 2) return null;
  const field = packages.length < 2 ? "vaccineId" : vaccines.length < 2 ? "packageId" : by;
  const group = field === "packageId" ? packages : vaccines;
  const selected = group.some((r) => r.doses[kind])
    ? kind
    : (Object.keys(labels) as (keyof typeof labels)[]).find((k) => group.some((r) => r.doses[k]));
  if (!selected) return null;
  const rows = group
    .map((r) => ({ ...r, count: r.doses[selected] }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "pt-BR"));
  const maximum = rows[0]?.count ?? 1;
  return (
    <section aria-label="Comparação de doses" className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-semibold">
          <ChartNoAxesColumn className="size-4" aria-hidden="true" />
          Doses por {field === "packageId" ? "pacote" : "vacina"}
        </h3>
        <div className="flex flex-wrap items-center gap-1">
          {packages.length > 1 && vaccines.length > 1 && (
            <label className="min-w-0 text-sm">
              <span className="sr-only">Comparar por</span>
              <select
                className="h-10 rounded-md border bg-background px-2"
                aria-label="Comparar por"
                value={field}
                onChange={(e) => setBy(e.target.value === "packageId" ? "packageId" : "vaccineId")}
              >
                <option value="packageId">Pacote</option>
                <option value="vaccineId">Vacina</option>
              </select>
            </label>
          )}
          {(Object.keys(labels) as (keyof typeof labels)[])
            .filter((k) => group.some((r) => r.doses[k]))
            .map((k) => (
              <Button
                key={k}
                size="sm"
                variant={k === selected ? "secondary" : "ghost"}
                aria-pressed={k === selected}
                onClick={() => setKind(k)}
              >
                {labels[k]}
              </Button>
            ))}
        </div>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {selected === "applied" ? "Aplicações confirmadas no período." : "Posição atual das doses vendidas na unidade."}{" "}
        Selecione uma linha para filtrar.
      </p>
      <div className="mt-2 divide-y">
        {rows.slice(0, expanded ? rows.length : 5).map((r) => (
          <button
            type="button"
            key={r.id}
            onClick={() => onFilter(field, r.id)}
            aria-label={`Filtrar por ${r.name}, ${r.count} doses`}
            className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(4ch,9ch)] items-center gap-3 rounded px-1 py-2 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span>{r.name}</span>
            <svg aria-hidden="true" width="100%" height="8" viewBox="0 0 100 8" preserveAspectRatio="none">
              <rect width="100" height="8" rx="1" className="fill-muted" />
              <rect width={(100 * r.count) / maximum} height="8" rx="1" className="fill-primary" />
            </svg>
            <strong className="text-right tabular-nums">{r.count}</strong>
          </button>
        ))}
      </div>
      {rows.length > 5 && (
        <Button variant="link" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
          {expanded ? "Ver os cinco primeiros" : `Mostrar todos (${rows.length})`}
        </Button>
      )}
    </section>
  );
}

export function PackageSummary({ report: r, onFilter }: { report: PackageReport; onFilter: Selection }) {
  const { unitId, can, session } = useCommerce();
  const unitName = session.units.find((u) => u.id === r.unitId)?.name;
  if (!r.byPackage.length && !r.byVaccine.length && !r.sold.packages && !Object.values(r.doses).some(Boolean))
    return (
      <section className="rounded-xl border bg-card p-6">
        <h3 className="font-semibold">Nenhum resultado para os filtros.</h3>
        <p className="mt-1 text-sm text-muted-foreground">Experimente outro período ou limpe os filtros.</p>
      </section>
    );
  return (
    <div className="min-w-0 space-y-4">
      <div className="grid gap-3 @[850px]:grid-cols-2">
        <section className="@container min-w-0 space-y-3 rounded-xl border bg-card p-4">
          <h3 className="flex items-center gap-2 font-semibold">
            <ChartNoAxesColumn className="size-4" aria-hidden="true" />
            Resultado do período
          </h3>
          <Indicators
            values={[
              ["Vendidos", r.sold.packages],
              ["Total vendido", formatMoney(r.sold.total)],
              ["Aplicadas", r.doses.applied],
              ["Recebido", formatMoney(r.sold.received)],
              ["A receber", formatMoney(r.sold.toReceive)],
            ]}
          />
          <p className="border-t pt-3 text-xs text-muted-foreground">
            Vendas confirmadas e doses aplicadas em {unitName} de {dateLabel(r.from)} a {dateLabel(r.to)}. Recebido
            líquido e saldo atual dessas vendas. Aplicações estornadas ficam fora.
            {r.vaccineId && " O filtro de vacina considera o valor integral dos pacotes que a incluíam na venda."}
          </p>
        </section>
        <section className="@container min-w-0 space-y-3 rounded-xl border bg-card p-4">
          <h3 className="flex items-center gap-2 font-semibold">
            <CalendarCheck className="size-4" aria-hidden="true" />
            Pendências de hoje
          </h3>
          <Indicators
            values={[
              ["A agendar", r.doses.pending],
              ["Agendadas", r.doses.scheduled],
              ["Vencidas", r.doses.expired],
              ["Pessoas a chamar", r.toCall.people],
              ["Doses a chamar", r.toCall.doses],
            ]}
          />
          <p className="border-t pt-3 text-xs text-muted-foreground">
            Doses vendidas em {unitName}, de qualquer período. Agendadas incluem reservas. Vencidas passaram do prazo de
            uso. A previsão de retorno conta pessoas distintas e doses sem agenda dentro do prazo, previstas até{" "}
            {dateLabel(r.to)}.
          </p>
        </section>
      </div>
      {r.toCall.people > 0 && (
        <aside className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/40 px-4 py-3 text-sm">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <PhoneCall className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p>
              O CRM verifica o prazo e a autorização de contato. Não oferece novo contato se houver agendamento na mesma
              linha do cartão.
              {unitId !== r.unitId && ` Ative ${unitName} para abrir a lista dessa unidade.`}
            </p>
          </div>
          {unitId === r.unitId && can("crm.read") && (
            <Button asChild variant="outline" size="sm">
              <Link prefetch={false} href="/crm?origem=pacotes">
                Ver retornos no CRM <ArrowUpRight aria-hidden="true" />
              </Link>
            </Button>
          )}
        </aside>
      )}
      <Comparison report={r} onFilter={onFilter} />
      <section className="min-w-0 space-y-2 rounded-xl border bg-card p-3">
        <h3 className="font-semibold">Por pacote</h3>
        <SummaryTable
          caption="Relatório por pacote"
          labels={["Pacote", "Vendidos", "Total", "Recebido", "A receber", ...doseLabels]}
          rows={r.byPackage.map((p) => ({
            key: p.packageId,
            cells: [
              p.packageName,
              p.sold,
              formatMoney(p.total),
              formatMoney(p.received),
              formatMoney(p.toReceive),
              ...doseCells(p.doses),
            ],
          }))}
        />
        {!r.byPackage.length && <p className="text-sm text-muted-foreground">Nenhum pacote neste agrupamento.</p>}
      </section>
      <section className="min-w-0 space-y-2 rounded-xl border bg-card p-3">
        <h3 className="font-semibold">Por vacina</h3>
        <SummaryTable
          caption="Relatório por vacina"
          labels={["Vacina", ...doseLabels]}
          rows={r.byVaccine.map((v) => ({ key: v.vaccineId, cells: [v.vaccineName, ...doseCells(v.doses)] }))}
        />
        {!r.byVaccine.length && <p className="text-sm text-muted-foreground">Nenhuma dose neste agrupamento.</p>}
      </section>
    </div>
  );
}
