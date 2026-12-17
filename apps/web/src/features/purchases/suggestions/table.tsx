import type { PurchaseSuggestion } from "@sl/contracts";
import { LEAD_TIME_BASE_LABELS } from "@sl/contracts";
import Link from "next/link";
import { dateLabel, SupplyBadge } from "../shared";
import { formatMoney } from "../money";
import { Input } from "@/components/ui/input";
import { draftDoses } from "@/features/purchases/suggestions-data";
import { ForecastAdvice, ForecastDetails } from "./forecast";
import "./suggestions-table.css";

export type DraftFields = { packs: string; packPrice: string };
export type Product = PurchaseSuggestion["products"][number];
export const numberLabel = (value: number) =>
  new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(value);
export const defaultFields = (product: Product): DraftFields => ({
  packs: String(product.suggestedPacks),
  packPrice: "",
});
const columns = [
  ["usable", "Disponíveis usáveis"],
  ["demand", "Demanda"],
  ["suggestedDoses", "Sugestão (doses)"],
] as const;
const calculation = [
  ["dailyAverage", "Média diária"],
  ["coverageNeed", "Necessidade pela média"],
  ["scheduled", "Agendadas"],
  ["pendingDoses", "Vendidas sem agendamento"],
  ["demand", "Demanda: a maior entre a média e o comprometido"],
  ["minimum", "Mínimo"],
  ["available", "Disponíveis"],
  ["expiringBeforeUse", "Vencem antes do uso"],
  ["usable", "Usáveis"],
  ["openOrders", "Pedidos em aberto"],
  ["incomingTransfers", "Transferências a caminho"],
  ["transferable", "Transferível de outras unidades"],
  ["suggestedBeforeTransfers", "Sugestão antes da transferência"],
  ["suggestedDoses", "Sugestão depois da transferência"],
  ["coverageAfterDays", "Cobertura depois da compra (dias)"],
] as const;

export function SuggestionsTable({
  items,
  coverageDays,
  financial,
  edits,
  errors,
  onEdit,
}: {
  items: PurchaseSuggestion[];
  coverageDays: number;
  financial: boolean;
  edits: Record<string, DraftFields>;
  errors: Record<string, string>;
  onEdit: (product: Product, value: Partial<DraftFields>) => void;
}) {
  return (
    <div className="purchase-suggestions">
      <table className="purchase-suggestions-table" role="table">
        <caption className="pb-4 text-left text-sm text-muted-foreground">
          Sugestão de compra por vacina · cobertura de {numberLabel(coverageDays)} dias
        </caption>
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader">
              Vacina
            </th>
            {columns.map(([key, label]) => (
              <th key={key} scope="col" role="columnheader">
                {label}
              </th>
            ))}
            <th scope="col">Ruptura</th>
            <th scope="col">Pedir até</th>
          </tr>
        </thead>
        {items.map((item) => (
          <tbody key={item.vaccineId} role="rowgroup">
            <tr role="row" className="purchase-suggestions-metrics">
              <th scope="row" role="rowheader" className="text-left">
                <span>{item.vaccineName}</span>
                {item.history === "short" && (
                  <SupplyBadge warning>Histórico de {numberLabel(item.historyDays)} dias</SupplyBadge>
                )}
                {item.history === "none" && <SupplyBadge warning>Sem saída em 90 dias</SupplyBadge>}
                {item.suggestedDoses === 0 && item.history !== "none" && (
                  <p className="mt-2 text-sm font-normal text-muted-foreground">Sem compra nesta cobertura</p>
                )}
              </th>
              {columns.map(([key, label]) => (
                <td key={key} role="cell" className={key === "suggestedDoses" ? "bg-primary/5 font-semibold" : ""}>
                  <span className="purchase-suggestions-label" aria-hidden="true">
                    {label}
                  </span>
                  <span className="tabular-nums">
                    {item.planning &&
                    item.history === "none" &&
                    key !== "usable" &&
                    item.demand === 0 &&
                    item.minimum === 0
                      ? "A conferir"
                      : numberLabel(item[key])}
                  </span>
                </td>
              ))}
              <td>
                <span className="purchase-suggestions-label">Ruptura</span>
                {dateLabel(item.ruptureOn)}
                {item.ruptureRisk && <SupplyBadge warning>Risco de falta antes de chegar</SupplyBadge>}
              </td>
              <td>
                <span className="purchase-suggestions-label">Pedir até</span>
                {dateLabel(item.buyBy)}
              </td>
            </tr>
            <tr role="row" className="purchase-suggestions-details">
              <td role="cell" colSpan={6}>
                <ForecastAdvice item={item} days={coverageDays} />
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <p className="text-sm font-normal text-muted-foreground">
                    {numberLabel(item.expiryLoss.doses)}{" "}
                    {item.expiryLoss.doses === 1 ? "dose vencida" : "doses vencidas"} (
                    {item.expiryLoss.percent === null
                      ? "—"
                      : `${new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(item.expiryLoss.percent)} %`}
                    ) em 90 dias
                  </p>
                  {item.expiryLoss.warning && <SupplyBadge warning>Atenção: perda por vencimento</SupplyBadge>}
                </div>
                <details className="rounded-lg border p-3 text-sm">
                  <summary className="min-h-9 cursor-pointer font-medium text-link focus-visible:outline-2 focus-visible:outline-ring">
                    Como calculamos<span className="sr-only">: {item.vaccineName}</span>
                  </summary>
                  <div className="mt-3 space-y-2">
                    <p>
                      Demanda ({numberLabel(item.demand)}) + mínimo ({numberLabel(item.minimum)}) − usáveis (
                      {numberLabel(item.usable)}) − pedidos em aberto ({numberLabel(item.openOrders)}) − transferências
                      a caminho ({numberLabel(item.incomingTransfers)}) = {numberLabel(item.suggestedBeforeTransfers)}{" "}
                      doses antes das transferências possíveis, limitado a zero.
                    </p>
                    <p>
                      Sugestão antes da transferência ({numberLabel(item.suggestedBeforeTransfers)}) − transferível (
                      {numberLabel(item.transferable)}) = {numberLabel(item.suggestedDoses)} doses a comprar, limitado a
                      zero.
                    </p>
                    <p>
                      A demanda é a maior entre a média na cobertura e agendadas + vendidas sem agendamento. Pedidos não
                      são estoque físico disponível.
                    </p>
                    <ForecastDetails item={item} />
                    <dl className="grid gap-2 sm:grid-cols-2">
                      {([30, 60, 90, 365] as const).map((days) => (
                        <div key={days}>
                          <dt>Saída líquida em {days} dias</dt>
                          <dd>{numberLabel(item.outflow[`d${days}`])}</dd>
                        </div>
                      ))}
                      {calculation.map(([key, label]) => (
                        <div key={key}>
                          <dt>{label}</dt>
                          <dd>{item[key] === null ? "Não informada" : numberLabel(item[key])}</dd>
                        </div>
                      ))}
                    </dl>
                    {item.lastYearSamePeriod !== null && (
                      <p>
                        Mesmo período do ano passado: {numberLabel(item.lastYearSamePeriod)} doses (informação; fora da
                        conta).
                      </p>
                    )}
                    <p>Fornecedor do último recebimento: {item.supplier?.name ?? "Não informado"}</p>
                    <p>
                      {item.leadTime
                        ? `Prazo de entrega: ≈ ${numberLabel(item.leadTime.days)} dias (${numberLabel(item.leadTime.samples)} pedidos), ${LEAD_TIME_BASE_LABELS[item.leadTime.basis]}`
                        : "Prazo de entrega desconhecido"}
                    </p>
                    {financial && (
                      <div>
                        <p>
                          Último custo por dose:{" "}
                          {item.lastCostPerDose === null ? "Não informado" : formatMoney(item.lastCostPerDose, 4)}
                        </p>
                        <p>
                          Custo estimado:{" "}
                          {item.estimatedCost === null ? "Não informado" : formatMoney(item.estimatedCost)}
                        </p>
                        <p>Pelo último recebimento; não é cotação.</p>
                      </div>
                    )}
                    {item.transferable > 0 && !item.planning && (
                      <Link
                        className="text-link underline"
                        href={`/estoque/transferencias/sugestoes?vaccineId=${item.vaccineId}`}
                      >
                        Ver sugestão de transferência
                      </Link>
                    )}
                  </div>
                </details>
                {item.suggestedDoses > 0 && (
                  <div className="mt-4 space-y-3">
                    {item.products.length === 0 && (
                      <p className="text-sm text-muted-foreground">
                        Nenhuma apresentação ativa disponível para esta vacina.
                      </p>
                    )}
                    {item.products.map((product) => {
                      const fields = edits[product.id] ?? defaultFields(product);
                      const packsId = `${product.id}-packs`;
                      const priceId = `${product.id}-packPrice`;
                      const doses = draftDoses(Number(fields.packs), product.dosesPerPack);
                      return (
                        <fieldset key={product.id} className="min-w-0 rounded-lg border bg-background p-4">
                          <legend className="max-w-full break-words px-2 font-semibold">{product.tradeName}</legend>
                          <div className="grid min-w-0 items-end gap-4 sm:grid-cols-3">
                            <p className="text-sm text-muted-foreground">
                              {product.manufacturer} · {numberLabel(product.dosesPerPack)} doses por embalagem
                            </p>
                            <div className="space-y-2">
                              <label htmlFor={packsId} className="text-sm font-medium">
                                Embalagens
                              </label>
                              <Input
                                id={packsId}
                                type="number"
                                min={0}
                                max={100000}
                                step={1}
                                value={fields.packs}
                                onChange={(event) => onEdit(product, { packs: event.target.value })}
                                aria-invalid={!!errors[packsId]}
                                aria-describedby={`${packsId}-help${errors[packsId] ? ` ${packsId}-error` : ""}`}
                              />
                              <p id={`${packsId}-help`} className="text-sm text-muted-foreground">
                                = {Number.isFinite(doses) && Number.isInteger(doses) ? numberLabel(doses) : "—"} doses ·
                                0 tira a linha
                              </p>
                              <FieldError id={packsId} message={errors[packsId]} />
                            </div>
                            <div className="space-y-2">
                              <label htmlFor={priceId} className="text-sm font-medium">
                                Preço da embalagem (R$)
                              </label>
                              <Input
                                id={priceId}
                                inputMode="decimal"
                                value={fields.packPrice}
                                onChange={(event) => onEdit(product, { packPrice: event.target.value })}
                                aria-invalid={!!errors[priceId]}
                                aria-describedby={`${priceId}-help${errors[priceId] ? ` ${priceId}-error` : ""}`}
                              />
                              <p id={`${priceId}-help`} className="text-sm text-muted-foreground">
                                Ex.: 350,00. Obrigatório para incluir esta linha.
                              </p>
                              <FieldError id={priceId} message={errors[priceId]} />
                            </div>
                          </div>
                        </fieldset>
                      );
                    })}
                  </div>
                )}
              </td>
            </tr>
          </tbody>
        ))}
      </table>
    </div>
  );
}

export function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p id={`${id}-error`} className="text-sm text-danger">
      {message}
    </p>
  ) : null;
}
