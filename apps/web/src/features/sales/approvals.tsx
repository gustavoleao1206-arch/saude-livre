"use client";
import { CommerceForm } from "@/features/sales/form-errors";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { ProblemError } from "@/lib/api/problem";
import {
  CommercePage,
  useCommerce,
  useCursor,
  ListState,
  Modal,
  Field,
  Result,
  Notice,
  Section,
  formatMoney,
  Filter,
  useLoad,
} from "./shared";
import { RequestDetails } from "./detail";
import { RerouteForm } from "./requests";
import { CashReview } from "@/features/cash/review";
export function ApprovalsPage() {
  const { permissions } = useSession();
  const approve = permissions.includes("sales.approve");
  return (
    <CommercePage title="Conferência e aprovações" permission={approve ? "sales.approve" : "finance.read"}>
      {approve ? <Approvals /> : <CashReview />}
    </CommercePage>
  );
}
function Approvals() {
  const { sales, unitId, session } = useCommerce();
  const [stale, setStale] = useState<Record<string, string>>({});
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
        const items = await Promise.all(
          rows.items.map(async (r) => {
            const reviewSale = await sales.get(r.saleId);
            const payments =
              r.kind === "payment_correction"
                ? r.payment
                  ? [r.payment]
                  : []
                : r.kind === "cancellation"
                  ? reviewSale.payments.filter((p) => r.refundPlan.some((plan) => plan.paymentId === p.id))
                  : [];
            return {
              ...r,
              reviewSale,
              eligible: eligible.has(r.id),
              receivedOwn: payments.some((p) => p.received.userId === session.user.id),
            };
          }),
        );
        return { ...rows, items };
      },
      [sales, unitId, mine, kind, session.user.id],
    ),
  );
  const refunds = useCursor(useCallback((cursor?: string) => sales.refunds({ unitId, cursor }), [sales, unitId]));
  const [decision, setDecision] = useState<{
      r: C.SaleRequest & { reviewSale?: C.Sale };
      action: "approve" | "reject" | "withdraw";
    } | null>(null),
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
          <Checkbox checked={mine} onCheckedChange={(v) => setMine(v === true)} />
          Aguardando minha aprovação
        </label>
        {list.items.map((r) => (
          <article className="space-y-4 rounded-lg border p-4" key={r.id}>
            <h3 className="text-lg font-semibold">
              {C.SALE_REQUEST_KIND_LABELS[r.kind]} · {r.saleNumber ? `Venda ${r.saleNumber}` : "Rascunho"}
            </h3>
            <RequestDetails request={r} reviewSale={r.reviewSale} />
            {stale[r.id] && <Notice>{stale[r.id]}</Notice>}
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
                  {r.receivedOwn && (
                    <Notice>
                      Você recebeu este pagamento: a correção ou a devolução dele é decidida por outra pessoa.
                    </Notice>
                  )}
                  {!stale[r.id] && !r.receivedOwn && (
                    <Button onClick={() => setDecision({ r, action: "approve" })}>Aprovar pedido</Button>
                  )}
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
          .filter((r) => r.status === "pending")
          .map((r) => (
            <article key={r.id} className="space-y-3 rounded-lg border p-4">
              <p>
                Venda {r.saleNumber} · {C.REFUND_METHOD_LABELS[r.method]} · {formatMoney(r.amount)} ·{" "}
                {C.REFUND_STATUS_LABELS[r.status]}
              </p>
              {r.pixKeyMasked && <p>Chave: {r.pixKeyMasked}</p>}
              <RerouteAction refund={r} onClick={() => setRefund(r)} />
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
                if (e instanceof ProblemError && ["resource.version_conflict", "sale.price_changed"].includes(e.code)) {
                  const message = e.code === "sale.price_changed" ? PRICE_CHANGED_MESSAGE : STALE_REQUEST_MESSAGE;
                  setStale((messages) => ({ ...messages, [decision.r.id]: message }));
                  setDecision(null);
                  list.reload();
                  setResult(message);
                }
                throw e;
              }
            }}
          >
            <RequestDetails request={decision.r} reviewSale={decision.r.reviewSale} />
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

export const PRICE_CHANGED_MESSAGE =
  "A tabela de preços mudou desde o pedido. Rejeite; quem pediu salva o rascunho de novo.";

export const STALE_REQUEST_MESSAGE =
  "A venda mudou depois do pedido (por exemplo, um pagamento). Rejeite este pedido; quem pediu pode retirar e pedir de novo.";

function RerouteAction({ refund, onClick }: { refund: C.SaleRefund; onClick: () => void }) {
  const { sales, session } = useCommerce();
  const state = useLoad(useCallback(() => sales.get(refund.saleId), [sales, refund.saleId]));
  const sale = state.data;
  const own =
    sale?.created.userId === session.user.id ||
    sale?.requests.some(
      (r) =>
        r.kind === "cancellation" &&
        r.status === "approved" &&
        (r.requested.userId === session.user.id || r.decided?.userId === session.user.id) &&
        r.refundPlan.some((p) => p.paymentId === refund.paymentId),
    );
  return sale && !own ? (
    <Button disabled={state.loading} variant="outline" onClick={onClick}>
      Trocar forma da devolução da venda {refund.saleNumber}
    </Button>
  ) : (
    <Notice>Outra pessoa deve trocar a forma desta devolução.</Notice>
  );
}
