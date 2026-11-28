"use client";
import { useCallback, useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import {
  Section,
  Field,
  Filter,
  Modal,
  Notice,
  Stamp,
  Result,
  ListState,
  LoadState,
  allPages,
  formatMoney,
  useCommerce,
  useCursor,
  useLoad,
} from "@/features/sales/shared";
export function ReversalSummary({ request: r }: { request: C.CashReversalRequest }) {
  return (
    <div className="space-y-2 break-words">
      <p>
        {r.operator.name} · {C.CASH_REVERSAL_TARGET_LABELS[r.target]} · {formatMoney(r.amount)}
      </p>
      <p>{r.targetDescription}</p>
      <p>Motivo: {r.reason}</p>
      <p>
        Pedido em: <Stamp value={r.requested} />
      </p>
      <p>{C.CASH_REVERSAL_STATUS_LABELS[r.status]}</p>
      {r.decided && (
        <p>
          Decisão: <Stamp value={r.decided} />
        </p>
      )}
      {r.decisionNote && <p>Nota: {r.decisionNote}</p>}
    </div>
  );
}
export function CashReversals({ onChange }: { onChange?: () => void }) {
  const { cash, unitId, session } = useCommerce();
  const [status, setStatus] = useState("pending");
  const [decision, setDecision] = useState<{ request: C.CashReversalRequest; approve: boolean } | null>(null);
  const [result, setResult] = useState("");
  const list = useCursor(
    useCallback(
      (cursor) =>
        cash.reversals({ unitId, status: status ? C.CashReversalStatusSchema.parse(status) : undefined, cursor }),
      [cash, unitId, status],
    ),
  );
  const pending = useLoad(
    useCallback(
      async () => (await allPages((cursor) => cash.reversals({ unitId, status: "pending", cursor }))).length,
      [cash, unitId],
    ),
  );
  return (
    <Section title="Estornos do caixa">
      <Result focusKey={result}>{result}</Result>
      <LoadState state={pending} />
      {pending.data !== null && <p aria-live="polite">Pendentes: {pending.data}</p>}
      <Filter
        label="Situação do estorno"
        value={status}
        onChange={setStatus}
        options={{ "": "Todas", ...C.CASH_REVERSAL_STATUS_LABELS }}
      />
      {list.items.map((r) => (
        <article key={r.id} className="space-y-3 rounded-lg border p-4">
          <ReversalSummary request={r} />
          {r.status === "pending" &&
            r.operator.userId !== session.user.id &&
            r.requested.userId !== session.user.id && (
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setDecision({ request: r, approve: true })}>Aprovar estorno</Button>
                <Button variant="outline" onClick={() => setDecision({ request: r, approve: false })}>
                  Recusar estorno
                </Button>
              </div>
            )}
        </article>
      ))}
      <ListState list={list} />
      {decision && (
        <Modal title={decision.approve ? "Aprovar estorno" : "Recusar estorno"} onClose={() => setDecision(null)}>
          <CommerceForm
            schema={z
              .object({
                note: z
                  .string()
                  .trim()
                  .transform((v) => v || null),
              })
              .transform(contractInput(C.CashReversalDecisionRequestSchema))
              .refine((v) => decision.approve || !!v.note, { path: ["note"], message: "Informe o motivo da recusa." })}
            defaults={{ note: "" }}
            label="Confirmar decisão"
            onSave={async (v) => {
              await cash[decision.approve ? "approveReversal" : "rejectReversal"](decision.request.id, v);
              setDecision(null);
              list.reload();
              pending.reload();
              onChange?.();
              setResult("Decisão do estorno registrada.");
            }}
          >
            <ReversalSummary request={decision.request} />
            <Notice>
              {decision.approve
                ? {
                    expense: "O valor volta ao caixa da sessão",
                    income: "O valor sai do caixa da sessão",
                    withdrawal: "O dinheiro volta do trânsito para o caixa",
                  }[decision.request.target]
                : "O lançamento será mantido. O operador verá a nota da recusa."}
            </Notice>
            <Field name="note" label={decision.approve ? "Nota (opcional)" : "Motivo da recusa"} type="textarea" />
          </CommerceForm>
        </Modal>
      )}
    </Section>
  );
}
