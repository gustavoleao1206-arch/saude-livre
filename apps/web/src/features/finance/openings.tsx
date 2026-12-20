"use client";
import { RecordActions } from "@/components/ds/record-actions";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import { contractInput } from "@/features/sales/validation";
import { useCallback, useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  CommercePage,
  useCommerce,
  useLoad,
  useCursor,
  LoadState,
  ListState,
  Section,
  Modal,
  CommerceForm,
  Field,
  Result,
  Notice,
  formatMoney,
  optionsFor,
  brazilianMoneySchema,
  Stamp,
} from "@/features/sales/shared";
export function OpeningsPage() {
  return (
    <CommercePage title="Saldo inicial" finance permission="finance.read">
      <Openings />
    </CommercePage>
  );
}
function Openings() {
  const { finance, can, network, session } = useCommerce();
  const accounts = useLoad(useCallback(() => finance.accounts({ status: "active" }), [finance]));
  const list = useCursor(useCallback((cursor?: string) => finance.openings({ cursor }), [finance]));
  const [create, setCreate] = useState(false),
    [decision, setDecision] = useState<{ r: C.FinanceOpening; approve: boolean } | null>(null),
    [result, setResult] = useState("");
  const refresh = () => {
    accounts.reload();
    list.reload();
  };
  return (
    <>
      <Result focusKey={result}>{result}</Result>
      <LoadState state={accounts} />
      <Section title="Implantação de saldos">
        <Notice>
          O saldo inicial só pode ser pedido antes do primeiro movimento e precisa da aprovação de outra pessoa.
        </Notice>
        {can("finance.write") && <Button onClick={() => setCreate(true)}>Pedir saldo inicial</Button>}
        {list.items.map((r) => (
          <article key={r.id} className="space-y-3 rounded-lg border p-4">
            <h3 className="font-semibold">
              {r.account.name} · {formatMoney(r.amount)}
            </h3>
            <p>
              {r.account.unitName ?? "Rede"} · {C.FINANCE_OPENING_STATUS_LABELS[r.status]}
            </p>
            <p>
              Solicitante: <Stamp value={r.requested} />
            </p>
            <p>{r.note}</p>
            {r.rejected && <p>Rejeitado: {r.rejected.reason}</p>}
            {r.status === "pending" &&
              (r.requested.userId === session.user.id ? (
                <Notice>Você pediu este saldo; outra pessoa deve decidir.</Notice>
              ) : (
                network("finance.approve") && (
                  <div className="flex gap-2">
                    <Button onClick={() => setDecision({ r, approve: true })}>Aprovar saldo de {r.account.name}</Button>
                  </div>
                )
              ))}
            <RecordActions
              label={`Saldo inicial de ${r.account.name}`}
              items={[
                {
                  key: "delete",
                  label: "Excluir",
                  tone: "danger",
                  disabledReason:
                    r.status !== "pending"
                      ? "Este pedido já foi decidido."
                      : r.requested.userId === session.user.id
                        ? "Você pediu este saldo; outra pessoa deve decidir."
                        : !network("finance.approve")
                          ? "Sem permissão de rede para decidir o saldo inicial."
                          : null,
                  onSelect: () => setDecision({ r, approve: false }),
                },
              ]}
            />
          </article>
        ))}
        <ListState list={list} />
      </Section>
      {create && (
        <Modal title="Pedir saldo inicial" onClose={() => setCreate(false)}>
          <CommerceForm
            schema={z
              .object({
                accountId: z.string(),
                amount: brazilianMoneySchema(),
                note: z.string().transform((v) => v || null),
              })
              .transform(contractInput(C.FinanceOpeningCreateRequestSchema))}
            defaults={{ accountId: "", amount: "", note: "" }}
            label="Enviar pedido de saldo"
            onSave={async (v) => {
              await finance.requestOpening(v);
              setCreate(false);
              refresh();
              setResult("Saldo inicial solicitado. Aguarde outra pessoa aprovar.");
            }}
          >
            <Field
              name="accountId"
              label="Conta sem movimento"
              options={optionsFor(accounts.data?.items.filter((a) => !a.hasMovements && a.kind !== "transit") ?? [])}
            />
            <Field
              name="amount"
              label="Saldo inicial contado"
              type="money"
              help="No banco, informe o saldo do dia em que a outra pessoa vai aprovar: a conciliação parte desse dia."
            />
            <Field name="note" label="Nota da implantação" type="textarea" />
          </CommerceForm>
        </Modal>
      )}
      {decision && !decision.approve && (
        <DeleteDialog
          effect="cancel"
          recordName="este pedido de saldo inicial"
          description="O pedido será rejeitado com o motivo e continua no histórico. Nenhum saldo será lançado."
          reason={{ kind: "text" }}
          onClose={() => setDecision(null)}
          onConfirm={async (reason) => {
            await finance.rejectOpening(decision.r.id, { reason });
            refresh();
            setResult("Decisão registrada. O saldo reflete os movimentos do razão.");
          }}
        />
      )}
      {decision?.approve && (
        <Modal title="Aprovar saldo inicial" onClose={() => setDecision(null)}>
          <CommerceForm
            schema={z.object({})}
            defaults={{}}
            label="Confirmar decisão do saldo"
            onSave={async () => {
              await finance.approveOpening(decision.r.id);
              setDecision(null);
              refresh();
              setResult("Decisão registrada. O saldo reflete os movimentos do razão.");
            }}
          >
            <p>
              {decision.r.account.name} · {formatMoney(decision.r.amount)}
            </p>
            <p>
              {decision.r.note} · <Stamp value={decision.r.requested} />
            </p>
          </CommerceForm>
        </Modal>
      )}
    </>
  );
}
