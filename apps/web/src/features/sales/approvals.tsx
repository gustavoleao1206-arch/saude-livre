"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProblemError } from "@/lib/api/problem";
import {
  CommercePage,
  useCommerce,
  useCursor,
  ListState,
  Modal,
  CommerceForm,
  Field,
  Result,
  Notice,
  Section,
  formatMoney,
  Filter,
} from "./shared";
import { RequestDetails } from "./detail";
import { RerouteForm } from "./requests";
import { CashReview } from "@/features/cash/review";
export function ApprovalsPage() {
  return (
    <CommercePage title="Conferência e aprovações" permission="sales.approve">
      <Approvals />
    </CommercePage>
  );
}
function Approvals() {
  const { sales, unitId, session } = useCommerce();
  const [mine, setMine] = useState(true),
    [kind, setKind] = useState("");
  const list = useCursor(
    useCallback(
      async (cursor?: string) => {
        const rows = await sales.requests({
          unitId,
          status: "pending",
          awaitingMyApproval: mine ? "true" : undefined,
          kind: kind ? C.SaleRequestKindSchema.parse(kind) : undefined,
          cursor,
        });
        const eligible = new Set<string>();
        if (mine) rows.items.forEach((r) => eligible.add(r.id));
        else {
          let next: string | undefined;
          do {
            const page = await sales.requests({ unitId, status: "pending", awaitingMyApproval: "true", cursor: next });
            page.items.forEach((r) => eligible.add(r.id));
            next = page.nextCursor ?? undefined;
          } while (next);
        }
        return { ...rows, items: rows.items.map((r) => ({ ...r, eligible: eligible.has(r.id) })) };
      },
      [sales, unitId, mine, kind],
    ),
  );
  const refunds = useCursor(useCallback((cursor?: string) => sales.refunds({ unitId, cursor }), [sales, unitId]));
  const [decision, setDecision] = useState<{ r: C.SaleRequest; action: "approve" | "reject" | "withdraw" } | null>(
      null,
    ),
    [refund, setRefund] = useState<C.SaleRefund | null>(null),
    [result, setResult] = useState("");
  return (
    <>
      <Result focusKey={result}>{result}</Result>
      <Section title="Fila de pedidos">
        <Notice>Quem criou, editou ou pediu não aprova. Confira todos os dados antes de decidir.</Notice>
        <Filter
          label="Tipo de pedido"
          value={kind}
          onChange={setKind}
          options={{ "": "Todos", ...C.SALE_REQUEST_KIND_LABELS }}
        />
        <label className="flex gap-2">
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
          Aguardando minha aprovação
        </label>
        {list.items.map((r) => (
          <article className="space-y-4 rounded-lg border p-4" key={r.id}>
            <h3 className="text-lg font-semibold">
              {C.SALE_REQUEST_KIND_LABELS[r.kind]} · {r.saleNumber ? `Venda ${r.saleNumber}` : "Rascunho"}
            </h3>
            <RequestDetails request={r} />
            <div className="flex flex-wrap gap-2">
              {r.requested.userId === session.user.id ? (
                <>
                  <Notice>Você pediu: outra pessoa deve decidir.</Notice>
                  <Button variant="outline" onClick={() => setDecision({ r, action: "withdraw" })}>
                    Retirar meu pedido
                  </Button>
                </>
              ) : r.eligible ? (
                <>
                  <Button onClick={() => setDecision({ r, action: "approve" })}>Aprovar pedido</Button>
                  <Button variant="outline" onClick={() => setDecision({ r, action: "reject" })}>
                    Rejeitar pedido
                  </Button>
                </>
              ) : (
                <Notice>Você participou da venda. Outra pessoa deve decidir.</Notice>
              )}
            </div>
          </article>
        ))}
        <ListState list={list} />
      </Section>
      <CashReview />
      <Section title="Devoluções pendentes">
        {refunds.items
          .filter((r) => r.status === "pending" || r.status === "sent_to_finance")
          .map((r) => (
            <article key={r.id} className="space-y-3 rounded-lg border p-4">
              <p>
                Venda {r.saleNumber} · {C.REFUND_METHOD_LABELS[r.method]} · {formatMoney(r.amount)} ·{" "}
                {C.REFUND_STATUS_LABELS[r.status]}
              </p>
              {r.pixKeyMasked && <p>Chave: {r.pixKeyMasked}</p>}
              {r.created.userId !== session.user.id ? (
                <Button variant="outline" onClick={() => setRefund(r)}>
                  Trocar forma da devolução
                </Button>
              ) : (
                <Notice>Outra pessoa deve trocar a forma desta devolução.</Notice>
              )}
            </article>
          ))}
        <ListState list={refunds} />
      </Section>
      {decision && (
        <Modal
          title={
            decision.action === "approve"
              ? "Aprovar pedido"
              : decision.action === "reject"
                ? "Rejeitar pedido"
                : "Retirar pedido"
          }
          onClose={() => setDecision(null)}
        >
          <CommerceForm
            schema={decision.action === "reject" ? C.SaleRequestRejectRequestSchema : C.SaleRequestApproveRequestSchema}
            defaults={{ saleVersion: decision.r.saleVersion, note: null, reason: "" }}
            label="Confirmar decisão"
            onSave={async (v) => {
              try {
                if (decision.action === "approve")
                  await sales.approveRequest(decision.r.id, C.SaleRequestApproveRequestSchema.parse(v));
                else if (decision.action === "reject")
                  await sales.rejectRequest(decision.r.id, C.SaleRequestRejectRequestSchema.parse(v));
                else await sales.withdrawRequest(decision.r.id);
                setDecision(null);
                list.reload();
                refunds.reload();
                setResult("Decisão registrada com sucesso.");
              } catch (e) {
                if (e instanceof ProblemError && e.code === "resource.version_conflict") {
                  setDecision(null);
                  list.reload();
                  setResult(
                    "A venda mudou desde a sua leitura. Recarregamos o pedido; confira os dados atuais antes de decidir novamente.",
                  );
                }
                throw e;
              }
            }}
          >
            <RequestDetails request={decision.r} />
            {decision.action === "reject" && <Field name="reason" label="Motivo da rejeição" type="textarea" />}
          </CommerceForm>
        </Modal>
      )}
      {refund && (
        <Modal title="Trocar forma de devolução" onClose={() => setRefund(null)}>
          <RerouteForm
            refund={refund}
            onSave={() => {
              setRefund(null);
              refunds.reload();
              setResult("Forma de devolução atualizada.");
            }}
          />
        </Modal>
      )}
    </>
  );
}
