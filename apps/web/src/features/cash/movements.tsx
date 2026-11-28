"use client";
import { useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { CommerceForm } from "@/features/sales/form-errors";
import { Field, Modal, Notice, Stamp, formatMoney, useCommerce } from "@/features/sales/shared";

export const PENDING_REVERSAL_NOTICE =
  "Há pedido de estorno aguardando decisão. Peça a quem confere para decidir ou retire o pedido.";
export function SessionMovements({
  session: r,
  onDone,
}: {
  session: C.CashSessionMine;
  onDone: (r: C.CashSessionMine, message: string) => void;
}) {
  const { cash } = useCommerce();
  const [action, setAction] = useState<{
    kind: "request" | "withdraw" | "supply";
    id: string;
    target?: C.CashReversalTarget;
    description: string;
    amount: string;
  } | null>(null);
  const rows = [
    ...r.expenses.map((e) => ({
      ...e,
      type: "expense" as const,
      eligible: !e.reversed,
      status: e.reversed ? "Estornada" : "Registrada",
    })),
    ...r.incomes.map((e) => ({
      ...e,
      type: "income" as const,
      eligible: !e.reversed,
      status: e.reversed ? "Estornada" : "Registrada",
    })),
    ...r.withdrawals.map((t) => ({
      ...t,
      type: "withdrawal" as const,
      description: t.note ?? "Sangria",
      eligible: t.status === "pending_receipt",
      status: C.CASH_TRANSFER_STATUS_LABELS[t.status],
    })),
    ...r.supplies.map((t) => ({
      ...t,
      type: "supply" as const,
      description: t.note ?? "Suprimento",
      eligible: t.status === "pending_receipt",
      status:
        t.status === "cancelled"
          ? "Cancelada"
          : t.status === "pending_receipt"
            ? "Aguardando entrega"
            : t.receivedAmount === "0.00"
              ? "Recusado"
              : "Entregue",
    })),
  ].sort((a, b) => a.created.at.localeCompare(b.created.at));
  return (
    <div className="space-y-3">
      <h3 className="font-medium">Lançamentos da sessão</h3>
      {!rows.length && <p>Nenhum lançamento nesta sessão.</p>}
      {rows.map((row) => {
        const requests = r.reversalRequests.filter((q) => q.targetId === row.id);
        const request =
          requests.find((q) => q.status === "pending") ??
          requests.find((q) => q.status === "approved") ??
          requests.sort((a, b) => a.requested.at.localeCompare(b.requested.at)).at(-1);
        return (
          <article key={row.id} className="space-y-2 break-words rounded-lg border p-3">
            <h4 className="font-medium">
              {row.type === "supply" ? "Suprimento" : C.CASH_REVERSAL_TARGET_LABELS[row.type]}
            </h4>
            <p>{row.description}</p>
            <p>
              <Stamp value={row.created} />
            </p>
            <p>
              {formatMoney(row.amount)} · {row.status}
            </p>
            {request?.status === "pending" && <Notice>Estorno pedido — aguardando decisão</Notice>}
            {request?.status === "rejected" && <p>Estorno recusado: {request.decisionNote}</p>}
            {r.status === "open" &&
              row.eligible &&
              (request?.status === "pending" ? (
                <Button
                  variant="outline"
                  onClick={() =>
                    setAction({ kind: "withdraw", id: request.id, description: row.description, amount: row.amount })
                  }
                >
                  Retirar pedido
                </Button>
              ) : (
                <Button
                  variant="outline"
                  onClick={() =>
                    setAction({
                      kind: row.type === "supply" ? "supply" : "request",
                      id: row.id,
                      target: row.type === "supply" ? undefined : row.type,
                      description: row.description,
                      amount: row.amount,
                    })
                  }
                >
                  {row.type === "supply" ? "Retirar pedido" : "Pedir estorno"}
                </Button>
              ))}
          </article>
        );
      })}
      {action && (
        <Modal title={action.kind === "request" ? "Pedir estorno" : "Retirar pedido"} onClose={() => setAction(null)}>
          <CommerceForm
            schema={action.kind === "request" ? C.CashReversalRequestCreateSchema : z.object({})}
            defaults={{ target: action.target, targetId: action.id, reason: "" }}
            label="Confirmar pedido"
            onSave={async (v) => {
              const updated =
                action.kind === "request"
                  ? await cash.requestReversal(r.id, C.CashReversalRequestCreateSchema.parse(v))
                  : action.kind === "withdraw"
                    ? await cash.withdrawReversal(action.id)
                    : await cash.cancelSupply(action.id);
              setAction(null);
              onDone(updated, action.kind === "request" ? "Estorno pedido — aguardando decisão" : "Pedido retirado.");
            }}
          >
            <p>
              {action.description} · {formatMoney(action.amount)}
            </p>
            {action.kind === "request" ? (
              <>
                <Notice>Outra pessoa confere e decide o estorno enquanto a sessão está aberta.</Notice>
                <Field name="reason" label="Motivo do estorno" type="textarea" />
              </>
            ) : (
              <Notice>
                {action.kind === "supply"
                  ? "O suprimento será cancelado. Nenhum dinheiro saiu do cofre."
                  : "O pedido de estorno será retirado; o lançamento continua registrado."}
              </Notice>
            )}
          </CommerceForm>
        </Modal>
      )}
    </div>
  );
}
