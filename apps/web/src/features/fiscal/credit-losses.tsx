"use client";
import { useCallback, useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ds/empty-state";
import { SupplyForm } from "@/features/purchases/shared";
import { useCreditDecision } from "./credit-shared";
import { Field, LoadState, Modal, dateTime, formatMoney, useFiscal, useLoad } from "./shared";

/** Perdas de insumo com crédito confirmado (LC 214/2025, art. 47, § 6º): estornar a parte perdida, ou dizer por que não. */
export function CreditLosses({ unitId, onDecided }: { unitId: string; onDecided: (text: string) => void }) {
  const { api, timezone } = useFiscal();
  const { canDecideSome } = useCreditDecision();
  const state = useLoad(useCallback(() => api.creditLosses({ unitId: unitId || undefined }), [api, unitId]));
  const [open, setOpen] = useState<C.FiscalCreditLoss>();
  if (!state.data) return <LoadState state={state} />;
  if (!state.data.items.length)
    return (
      <EmptyState
        title="Nenhuma perda para decidir"
        description="A perda de um insumo aparece aqui quando a compra dele tem crédito confirmado."
      />
    );
  return (
    <section aria-label="Perdas de insumo com crédito" className="surface min-w-0 space-y-4 p-4 sm:p-6">
      <p className="text-sm text-muted-foreground">
        O que se perde, vence ou é roubado não dá crédito (LC 214/2025, art. 47, § 6º). O estorno proposto sai das
        compras mais recentes.
      </p>
      {state.data.truncated && (
        <p className="text-sm text-muted-foreground">
          Aparecem até {C.FISCAL_CREDIT_LOSS_LIMIT} perdas, das mais antigas.
        </p>
      )}
      <ul className="divide-y">
        {state.data.items.map((loss) => (
          <li
            key={`${loss.source}:${loss.id}`}
            className="flex flex-wrap items-start justify-between gap-4 py-4 text-sm [overflow-wrap:anywhere]"
          >
            <div className="min-w-0 space-y-1">
              <p className="font-medium">
                {loss.consumable.name}: {C.consumableQuantityText(loss.quantity, loss.consumable.unit)}
              </p>
              <p className="text-muted-foreground">
                {loss.source === "transfer" ? "Falta em transferência · " : ""}
                {loss.unitName} · {dateTime(loss.occurredAt, timezone)}
              </p>
              {loss.reason && <p>{loss.reason}</p>}
              <p className="tabular-nums">
                Estorno proposto: CBS {formatMoney(loss.proposal.cbs)} · IBS {formatMoney(loss.proposal.ibs)}
              </p>
            </div>
            {canDecideSome && (
              <Button
                type="button"
                variant="outline"
                aria-label={`Decidir a perda de ${loss.consumable.name}`}
                onClick={() => setOpen(loss)}
              >
                Decidir
              </Button>
            )}
          </li>
        ))}
      </ul>
      {open && (
        <LossDialog
          loss={open}
          onClose={() => setOpen(undefined)}
          onReload={state.reload}
          onDecided={(text) => {
            setOpen(undefined);
            state.reload();
            onDecided(text);
          }}
        />
      )}
    </section>
  );
}

function LossDialog({
  loss,
  onClose,
  onReload,
  onDecided,
}: {
  loss: C.FiscalCreditLoss;
  onClose: () => void;
  onReload: () => void;
  onDecided: (text: string) => void;
}) {
  const { api, timezone } = useFiscal();
  const [keeping, setKeeping] = useState(false);
  const { proposal } = loss;
  const reload = () => {
    onClose();
    onReload();
  };
  return (
    <Modal
      title={`Perda de ${loss.consumable.name}`}
      description={`${C.consumableQuantityText(loss.quantity, loss.consumable.unit)}, ${dateTime(loss.occurredAt, timezone)}`}
      onClose={onClose}
    >
      <ul aria-label="Compras do estorno" className="divide-y rounded-lg border text-sm">
        {proposal.credits.map((part) => (
          <li key={part.creditId} className="space-y-1 p-3 [overflow-wrap:anywhere]">
            <p className="font-medium">
              Nota {part.noteNumber}
              {part.issuerName ? `, ${part.issuerName}` : ""}
            </p>
            <p className="tabular-nums">
              {C.consumableQuantityText(part.quantity, loss.consumable.unit)} · CBS {formatMoney(part.cbs)} · IBS{" "}
              {formatMoney(part.ibs)}
            </p>
          </li>
        ))}
      </ul>
      {keeping ? (
        <SupplyForm
          key="kept"
          schema={C.FiscalCreditRefuseRequestSchema.pick({ note: true })}
          defaults={{ note: "" }}
          label="Manter o crédito"
          savedMessage=""
          onReload={reload}
          onSave={async ({ note }) => {
            await api.reviewCreditLoss(loss.source, loss.id, { outcome: "kept", note });
            onDecided("Crédito mantido, com o motivo registrado.");
          }}
        >
          <Field name="note" type="textarea" label="Por que o crédito fica" required />
        </SupplyForm>
      ) : (
        <SupplyForm
          key="reversed"
          schema={z.object({})}
          defaults={{}}
          label="Estornar o crédito"
          savedMessage=""
          onReload={reload}
          onSave={async () => {
            await api.reviewCreditLoss(loss.source, loss.id, {
              outcome: "reversed",
              expected: { cbs: proposal.cbs, ibs: proposal.ibs },
            });
            onDecided("Crédito da perda estornado.");
          }}
        >
          <p className="text-sm tabular-nums">
            Total do estorno: CBS {formatMoney(proposal.cbs)} · IBS {formatMoney(proposal.ibs)}
          </p>
        </SupplyForm>
      )}
      <Button type="button" variant="ghost" onClick={() => setKeeping(!keeping)}>
        {keeping ? "Voltar ao estorno" : "Não estornar esta perda"}
      </Button>
    </Modal>
  );
}
