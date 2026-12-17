import { STOCK_PLANNING_RULES, type PurchasePlanningUnit, type PurchaseSuggestion } from "@sl/contracts";
import Link from "next/link";
import { dateLabel } from "../shared";

const numbers = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const dose = (n: number | null) => (n === null ? "Sem parâmetro" : numbers.format(n));
const coverage = (days: number | null) =>
  days === null ? "Sem estimativa" : `${dose(days)} ${days === 1 ? "dia" : "dias"}`;

function unitOf(item: PurchaseSuggestion) {
  return item.planning?.units.find((u) => u.unitId === item.planning?.unitId);
}

export function ForecastAdvice({ item, days }: { item: PurchaseSuggestion; days: number }) {
  const unit = unitOf(item);
  if (!unit || !item.planning) return null;
  const unknown = item.history === "none";
  const blocked = unit.blocked > 0 && unit.blocked === unit.physical;
  const query = new URLSearchParams({
    vaccineId: item.vaccineId,
    toUnitId: unit.unitId,
    horizonDays: String(days),
  });
  return (
    <div className="mb-3 space-y-2 rounded-xl bg-muted/60 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="font-medium">
          Cobertura atual · {coverage(unit.coverageDays)}
          {unit.history === "none" && unit.coverageDays !== null && " pelos compromissos"}
        </p>
        {item.transferable > 0 && (
          <Link
            className="inline-flex min-h-10 items-center rounded-lg border bg-background px-3 font-medium text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            href={`/estoque/transferencias/sugestoes?${query}`}
          >
            Remanejar até {dose(item.transferable)} doses
          </Link>
        )}
      </div>
      {item.transferable > 0 && (
        <p>
          Faltam {dose(item.suggestedBeforeTransfers)} doses. Se o remanejamento for confirmado, restam{" "}
          <strong>{dose(item.suggestedDoses)} para comprar.</strong> Confira o prazo e o transporte antes de solicitar.
        </p>
      )}
      {blocked && <p className="font-medium">As {dose(unit.blocked)} doses físicas estão bloqueadas.</p>}
      {unit.physical === 0 && <p>Sem estoque físico nesta unidade.</p>}
      {unknown && (
        <p>
          Sem histórico de consumo recente. Confira a demanda local, a agenda e os mínimos antes de decidir.{" "}
          <Link className="font-medium text-link underline" href="/compras/novo">
            Preparar pedido manual
          </Link>
        </p>
      )}
      {item.planning.aboveMaximum && (
        <p>
          Com as entradas previstas, o saldo projetado de {dose(item.planning.projectedDoses)} doses supera o máximo de{" "}
          {dose(unit.maximum)}. Revise as embalagens e os prazos.
        </p>
      )}
      {item.planning.belowIdeal && (
        <p>
          O saldo projetado de {dose(item.planning.projectedDoses)} doses fica abaixo do ideal de {dose(unit.ideal)}.
          Confira a cobertura escolhida.
        </p>
      )}
    </div>
  );
}

function UnitComparison({ row, current }: { row: PurchasePlanningUnit; current: boolean }) {
  const metrics = [
    ["Físico", dose(row.physical)],
    ["Livres", dose(row.free)],
    ["Bloqueadas", dose(row.blocked)],
    ["Reservadas", dose(row.reserved)],
    ["Vencidas", dose(row.expired)],
    ["Usáveis", dose(row.usable)],
    ["Mínimo", dose(row.minimum)],
    ["Ideal", dose(row.ideal)],
    ["Máximo", dose(row.maximum)],
    ["Demanda", row.history === "none" && !row.demand ? "A conferir" : dose(row.demand)],
    ["Cobertura", coverage(row.coverageDays)],
    ["Falta provável", dateLabel(row.ruptureOn)],
  ];
  return (
    <section
      className={`min-w-0 rounded-xl border p-3 ${current ? "border-primary/40 bg-primary/5" : "bg-background"}`}
    >
      <h4 className="font-semibold">{row.unitName}</h4>
      <p className="mb-3 text-xs text-muted-foreground">
        {current ? "Unidade ativa" : "Outra unidade"} · {dateLabel(row.today)}
      </p>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 tabular-nums sm:grid-cols-3">
        {metrics.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      {!current && (
        <p className="mt-3 border-t pt-2 font-medium">
          {row.transferable > 0 ? `Pode enviar até ${dose(row.transferable)} doses` : "Sem envio sugerido"}
        </p>
      )}
      {row.history === "none" && (
        <p className="mt-1 text-xs">Confira o uso local antes de transferir. Sem saída recente.</p>
      )}
    </section>
  );
}

export function ForecastDetails({ item }: { item: PurchaseSuggestion }) {
  const plan = item.planning;
  const unit = unitOf(item);
  if (!plan || !unit) return null;
  return (
    <div className="space-y-3 border-t pt-3">
      <h3 className="font-semibold">Posição por unidade</h3>
      <div className="grid gap-3 lg:grid-cols-2">
        {[unit, ...plan.units.filter((u) => u.unitId !== plan.unitId)].map((row) => (
          <UnitComparison key={row.unitId} row={row} current={row === unit} />
        ))}
      </div>
      <p>
        As aplicações de {dateLabel(plan.historyFrom)} a {dateLabel(unit.today)} descontam estornos. A média considera
        até {STOCK_PLANNING_RULES.historyWindowDays} dias de histórico. A agenda até {dateLabel(plan.horizonUntil)}{" "}
        inclui as doses de pacote já marcadas. Só as pendentes dentro da validade entram à parte.
      </p>
      <p>
        Do saldo por lote, {dose(unit.free)} doses livres + {dose(unit.scheduledReserved)} reservas da agenda −{" "}
        {dose(item.expiringBeforeUse)} em risco de vencer = {dose(item.usable)} usáveis. As demais reservas ficam
        protegidas. Cada dose vencida fica em uma única categoria.
      </p>
      <p>
        A cobertura usa o maior ritmo entre a média diária e os compromissos por dia. O mínimo cadastrado protege a
        reposição. O cálculo de mínimos já considera a margem de segurança. Ideal e máximo orientam a revisão.
      </p>
      <p>
        Os pedidos em aberto e as transferências em trânsito descontam as parcelas recebidas. A sobra precisa preservar
        o mínimo e a demanda da origem, com pelo menos {STOCK_PLANNING_RULES.transferMinDaysToExpiry} dias de validade.
        O prazo do fornecedor vai da aprovação ao primeiro recebimento válido no último ano.
      </p>
    </div>
  );
}
