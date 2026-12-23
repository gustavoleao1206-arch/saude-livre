"use client";
import type { ReactNode } from "react";
import { useFormContext } from "react-hook-form";
import { ChevronRight, CircleCheck, TriangleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemMessage, ProblemError } from "@/lib/api/problem";
import { count, day, focusClass, number } from "../center/common";
import { formatMoney, temperatureLabel, useStock } from "../shared";
import { useDesk } from "./desk";
import { CheckField, RemoteSelect, TextField } from "./fields";
import type { ReceiptValues } from "./form";
import { MAX_REASON, progressOf, reasonNeeded, totalsOf, type Impediment } from "./model";

const doses = (n: number) => count(n, "dose", "doses");

/** O fechamento: o que entra, o que ainda impede (com o campo que resolve) e a confirmação. Nada mudou no saldo ainda. */
export function ReviewStep({ values, impediments, sending, error, unsure }: ConfirmationProps) {
  const { ctx, lines, prices } = useDesk();
  const { session, unitId } = useStock();
  const unit = session.units.find((u) => u.id === unitId)!;
  const totals = totalsOf(values, ctx);
  const progress = progressOf(lines);
  const held = values.items.flatMap((item) => item.lots.filter((lot) => lot.held));
  const differing = lines.filter((l) => l.differs !== null);
  const above = [...prices.values()].filter((v) => v === true).length;
  const orders = ctx.orders.filter((o) => values.items.some((i) => i.orderItemId === o.itemId));
  const facts: [string, ReactNode][] = [
    ["Itens conferidos", `${String(progress.ready)} de ${String(progress.total)}`],
    [
      "Doses previstas",
      !values.items.length
        ? "Só insumos"
        : totals.unknown
          ? `${number(totals.doses)} + ${count(totals.unknown, "item sem conversão", "itens sem conversão")}`
          : doses(totals.doses),
    ],
    ["Entram bloqueadas", doses(totals.held + totals.outOfRange)],
    ["Recusas", totals.refusals ? count(totals.refusals, "item", "itens") : "Nenhuma"],
    [
      "Valor dos itens",
      totals.items && C.MoneyValueSchema.safeParse(totals.items).success ? formatMoney(totals.items) : "A conferir",
    ],
  ];
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-4">
        <section aria-label="Resumo da entrada" className="surface min-w-0 p-4">
          <h2 className="font-semibold">Entrada em {unit.name}</h2>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
            {facts.map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          {(held.length > 0 || differing.length > 0 || totals.outOfRange > 0 || above > 0 || orders.length > 0) && (
            <ul className="mt-3 space-y-1 border-t pt-3 text-sm">
              {totals.outOfRange > 0 && (
                <li className="text-warning">
                  Chegou a {temperatureLabel(values.arrivalTemperatureC!)} °C, fora da faixa: {doses(totals.outOfRange)}{" "}
                  {totals.outOfRange === 1 ? "entra bloqueada" : "entram bloqueadas"} até a liberação pela qualidade.
                </li>
              )}
              {held.map((lot, i) => (
                <li key={i} className="[overflow-wrap:anywhere]">
                  Lote {lot.lotNumber || "sem número"} retido: {lot.holdReason?.trim() || "falta o motivo"}
                </li>
              ))}
              {differing.map((l) => (
                <li key={l.key} className="text-warning">
                  Item {l.number}: a nota traz {l.quantity} e a entrada, {l.differs}.
                </li>
              ))}
              {above > 0 && (
                <li className="text-warning">
                  {count(above, "item com preço", "itens com preço")} acima do pedido em mais de 5%.
                </li>
              )}
              {orders.map((o) => (
                <li key={o.itemId}>
                  Pedido {o.orderNumber} · {o.productName}: faltavam {doses(o.pendingDoses)}
                </li>
              ))}
            </ul>
          )}
        </section>
        <Impediments impediments={impediments} />
        <details className="rounded-xl border bg-card">
          <summary className={`cursor-pointer rounded-xl px-4 py-2.5 text-sm font-semibold ${focusClass}`}>
            Ver o que entra de cada item
          </summary>
          <ul className="divide-y border-t text-sm">
            {lines.map((l) => (
              <li key={l.key} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 px-4 py-2">
                <span className="min-w-0 flex-1 basis-52 [overflow-wrap:anywhere]">
                  {l.number}. {l.presentation ?? l.title}
                  <span className="block text-xs text-muted-foreground">
                    {l.lots
                      .filter((lot) => lot.lotNumber)
                      .map((lot) => `${lot.lotNumber}${lot.expiresOn ? ` (${day(lot.expiresOn)})` : ""}`)
                      .join(", ")}
                  </span>
                </span>
                <span className="font-medium tabular-nums">
                  {l.kind === "consumables" ? l.quantity : l.doses === null ? "A conferir" : doses(l.doses)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      </div>
      <Confirmation values={values} impediments={impediments} sending={sending} error={error} unsure={unsure} />
    </div>
  );
}

/** O que ainda impede a entrada, cada um com o caminho para o campo que resolve. */
export function Impediments({ impediments }: { impediments: Impediment[] }) {
  const { goTo } = useDesk();
  return (
    <>
      {impediments.length > 0 ? (
        <section
          aria-labelledby="receipt-impediments"
          className="overflow-hidden rounded-xl border border-warning/40 bg-card"
        >
          <h2
            id="receipt-impediments"
            className="flex items-center gap-2 bg-warning-soft px-4 py-2.5 font-semibold text-warning"
          >
            <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
            {count(impediments.length, "pendência impede", "pendências impedem")} a entrada
          </h2>
          <ul className="divide-y">
            {impediments.map((i) => (
              <li key={i.key}>
                <button
                  type="button"
                  onClick={() => goTo(i.target)}
                  className={`flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-muted focus-visible:-outline-offset-2 ${focusClass}`}
                >
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{i.message}</span>
                  <span className="shrink-0 font-semibold text-link">Corrigir</span>
                  <ChevronRight className="size-4 shrink-0 text-link" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <p className="flex items-center gap-2 rounded-xl border border-success/40 bg-success-soft px-4 py-2.5 text-sm font-medium text-success">
          <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
          Nenhuma pendência na nota.
        </p>
      )}
    </>
  );
}

export interface ConfirmationProps {
  values: ReceiptValues;
  impediments: Impediment[];
  sending: boolean;
  error?: unknown;
  /** A resposta não chegou: a entrada pode ou não ter sido registrada. */
  unsure: boolean;
}
/** A chegada (temperatura, equipamento), a justificativa quando precisa e a confirmação. Serve às duas telas. */
export function Confirmation({ values, impediments, sending, error, unsure }: ConfirmationProps) {
  const { ctx, registry } = useDesk();
  const { session, unitId, can } = useStock();
  const { formState } = useFormContext<ReceiptValues>();
  const unit = session.units.find((u) => u.id === unitId)!;
  const reason = reasonNeeded(values, ctx);
  return (
    <section aria-label="Confirmação" className="surface min-w-0 space-y-4 p-4">
      <h2 className="font-semibold">Chegada e confirmação</h2>
      {values.items.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField name="arrivalTemperatureC" label="Temperatura (°C)" type="number" required />
          <RemoteSelect
            name="storageEquipmentId"
            label="Guardar em (opcional)"
            remote={registry.equipment}
            what="os equipamentos"
            empty="Nenhum equipamento de frio cadastrado nesta unidade. Não é obrigatório."
            placeholder="Não informar"
          >
            {(rows) =>
              rows.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))
            }
          </RemoteSelect>
        </div>
      )}
      {reason && (
        <TextField
          name="withoutOrderReason"
          label={
            reason === "order" ? "Justificativa do recebimento sem pedido" : "Justificativa da bonificação ou doação"
          }
          type="textarea"
          maxLength={MAX_REASON}
          help={reason === "order" ? "O Gerente é avisado." : "Quem doou e por quê. O Gerente é avisado."}
          required
        />
      )}
      {error !== undefined && (
        <div role="alert" className="space-y-1 rounded-lg bg-danger-soft p-3 text-sm text-danger">
          {unsure ? (
            <p>
              A resposta não chegou, e a entrada pode ter sido registrada. Confirme de novo: a mesma nota não entra duas
              vezes.
            </p>
          ) : (
            <p>{problemMessage(error)}</p>
          )}
          {error instanceof ProblemError && formState.errors && error.problem.errors?.length ? (
            <ul className="list-disc pl-5">
              {error.problem.errors.map((e, i) => (
                <li key={i}>{e.message}</li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
      <CheckField
        name="confirmation"
        label={
          <>
            Conferi os dados e confirmo a entrada em <strong>{unit.name}</strong>
          </>
        }
      />
      <Button type="submit" className="w-full" loading={sending} disabled={impediments.length > 0}>
        Confirmar entrada
      </Button>
      <p className="text-xs text-muted-foreground">
        {impediments.length > 0
          ? "O botão libera quando não houver pendência."
          : "O saldo só muda depois da confirmação do sistema."}
        {!can("stock.costs.read") && " Os valores vêm da nota."}
      </p>
    </section>
  );
}
