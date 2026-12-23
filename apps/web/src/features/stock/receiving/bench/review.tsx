"use client";
import { TriangleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { count, day, number } from "../../center/common";
import { dateLabel, formatMoney, temperatureLabel, useStock } from "../../shared";
import { useDesk } from "../desk";
import { fieldId } from "../fields";
import type { ItemValue, ReceiptValues } from "../form";
import { acceptedOf, allRefused, refusedOf, totalsOf, type Line } from "../model";
import { Confirmation, Impediments, type ConfirmationProps } from "../review-step";
import { unitMoney } from "./cost";
import { costOf, dosesText, unitText } from "./rules";

/** O fechamento: o que entra, por item e por lote, os avisos, o que impede e a confirmação. O saldo ainda não mudou. */
export function BenchReview(props: ConfirmationProps & { supplier: string }) {
  const { values, supplier, impediments } = props;
  const { ctx, lines, prices, goTo } = useDesk();
  const { session, unitId } = useStock();
  const unit = session.units.find((u) => u.id === unitId)!;
  const totals = totalsOf(values, ctx);
  const blocked = totals.held + totals.outOfRange;
  const warnings = warningsOf(values, lines, prices, totals.outOfRange);
  const stat = (label: string, value: string, hint?: string) => (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-lg font-bold tabular-nums">{value}</dd>
      {hint && <dd className="text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
  return (
    <div
      {...fieldId("root")}
      tabIndex={-1}
      className="grid items-start gap-4 outline-none lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]"
    >
      <div className="min-w-0 space-y-4">
        <section aria-label="Resumo da entrada" className="min-w-0 rounded-xl border bg-card p-4">
          <h2 className="font-semibold text-primary">Entrada em {unit.name}</h2>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {supplier}
            {values.invoice.number ? ` · NF ${String(values.invoice.number)}` : ""}
            {values.invoice.issuedOn && ` · ${dateLabel(values.invoice.issuedOn)}`}
          </p>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            {stat(
              "Disponíveis",
              number(totals.doses - blocked),
              totals.unknown ? `mais ${count(totals.unknown, "item a definir", "itens a definir")}` : "doses",
            )}
            {stat("Retidas", number(blocked), "doses bloqueadas")}
            {stat("Recusadas", number(totals.refused), "doses que não entram")}
            {stat(
              "Valor dos itens",
              totals.items && C.MoneyValueSchema.safeParse(totals.items).success
                ? formatMoney(totals.items)
                : "A conferir",
            )}
          </dl>
        </section>
        <Impediments impediments={impediments} />
        {warnings.length > 0 && (
          <section aria-label="Avisos" className="rounded-xl border bg-card p-4">
            <h2 className="flex items-center gap-2 font-semibold">
              <TriangleAlert className="size-4 text-warning" aria-hidden="true" />
              Avisos (não impedem a entrada)
            </h2>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm [overflow-wrap:anywhere]">
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </section>
        )}
        <section aria-label="O que entra" className="overflow-hidden rounded-xl border bg-card">
          <h2 className="border-b px-4 py-2.5 font-semibold">O que entra</h2>
          <ul className="divide-y">
            {lines.map((line) => (
              <li key={line.key} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3">
                {line.kind === "items" ? (
                  <VaccineLine line={line} item={values.items[line.index]!} />
                ) : (
                  <SupplyLine line={line} values={values} />
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    goTo({
                      step: "itens",
                      line: { kind: line.kind, index: line.index },
                      field: line.pendencies[0]?.field ?? "",
                    })
                  }
                >
                  Corrigir<span className="sr-only"> o item {line.number}</span>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <Confirmation {...props} />
    </div>
  );
}

function VaccineLine({ line, item }: { line: Line; item: ItemValue }) {
  const { ctx } = useDesk();
  const { can } = useStock();
  const product = ctx.products.find((p) => p.id === item.productId);
  const entering = acceptedOf(item, product, ctx);
  const refused = refusedOf(item, ctx) ?? 0;
  const cost = costOf(item, product, ctx);
  return (
    <div className="min-w-0 flex-1 basis-60 text-sm [overflow-wrap:anywhere]">
      <p className="text-base font-semibold">{product?.tradeName ?? line.title}</p>
      {product && (
        <p className="text-muted-foreground">
          {[product.manufacturer, product.volumeMl && C.volumeLabel(product.volumeMl)].filter(Boolean).join(" · ")}
        </p>
      )}
      <p className="tabular-nums">
        {item.commercialUnit && item.quantity !== null ? unitText(item.quantity, item.commercialUnit) : line.quantity}
        {" → "}
        <strong>{entering === null ? "doses a definir" : dosesText(entering)}</strong>
        {can("stock.costs.read") && cost.perDose !== null && ` · ${unitMoney(cost.perDose)} por dose`}
      </p>
      <ul className="tabular-nums">
        {!allRefused(item, product, ctx) &&
          item.lots.map((lot, j) => (
            <li key={j}>
              Lote {lot.lotNumber || "sem número"} · validade{" "}
              {line.lots[j]?.expiresOn ? day(line.lots[j].expiresOn) : "não informada"} ·{" "}
              {lot.doses === null ? "doses a definir" : dosesText(lot.doses)}
              {lot.held && (
                <span className="font-medium text-warning"> retidas: {lot.holdReason?.trim() || "falta o motivo"}</span>
              )}
            </li>
          ))}
        {refused > 0 && (
          <li className="font-medium">
            {dosesText(refused)} {refused === 1 ? "recusada" : "recusadas"}
            {item.refusalReason && `: ${C.STOCK_REFUSAL_REASON_LABELS[item.refusalReason].toLowerCase()}`}
          </li>
        )}
      </ul>
    </div>
  );
}
function SupplyLine({ line, values }: { line: Line; values: ReceiptValues }) {
  const { ctx } = useDesk();
  const supply = values.consumables[line.index]!;
  const known = ctx.consumables.find((c) => c.id === supply.consumableId);
  const total = supply.quantity * supply.unitsPerPackage - (supply.refused ? (supply.refusedQuantity ?? 0) : 0);
  return (
    <div className="min-w-0 flex-1 basis-60 text-sm [overflow-wrap:anywhere]">
      <p className="text-base font-semibold">{known?.name ?? line.title}</p>
      <p className="tabular-nums">
        {line.quantity} →{" "}
        <strong>
          {known && Number.isSafeInteger(total) && total >= 0
            ? C.consumableQuantityText(total, known.unit)
            : "quantidade a definir"}
        </strong>{" "}
        · insumo
      </p>
    </div>
  );
}

/** O que a pessoa deve saber antes de confirmar e que não a impede. */
function warningsOf(values: ReceiptValues, lines: Line[], prices: Map<number, boolean | null>, outOfRange: number) {
  const out: string[] = [];
  if (outOfRange > 0)
    out.push(
      `Chegou a ${temperatureLabel(values.arrivalTemperatureC!)} °C, fora da faixa: ${dosesText(outOfRange)} ${outOfRange === 1 ? "entra bloqueada" : "entram bloqueadas"} até a liberação pela qualidade.`,
    );
  for (const line of lines) {
    if (line.differs)
      out.push(`Item ${String(line.number)}: a nota traz ${line.quantity} e a entrada, ${line.differs}.`);
    if (line.kind !== "items") continue;
    const item = values.items[line.index]!;
    if (prices.get(line.index) === true) out.push(`Item ${String(line.number)}: preço acima do pedido em mais de 5%.`);
    if (item.confirmShortExpiry) out.push(`Item ${String(line.number)}: há lote com validade curta, já aceito.`);
    if (item.boxReading?.decision === "ignored")
      out.push(`Item ${String(line.number)}: a leitura de uma caixa diferente da nota foi ignorada.`);
  }
  return out;
}
