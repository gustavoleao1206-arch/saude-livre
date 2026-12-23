"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { PackageDoses, SwapRequestSummary } from "@/features/packages/doses";
import { PackageWarnings } from "@/features/packages/shared";
import { SaleFiscalSection } from "@/features/fiscal/sale-section";
import { CommerceForm } from "@/features/sales/form-errors";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PriceSource } from "./quick-sale-agreement";
import { useFrontDesk, usePdv } from "./rollout";
import { TermStatus } from "@/features/packages/contract/status";
import { recordHref } from "@/features/patients/redesign/return";
import { usePatientRedesign } from "@/features/patients/redesign/rollout";
import { PdvSale } from "./pdv/sale";
import { SaleHandoff } from "./desk-panel";
import { useCallback, useState, useEffect } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemMessage, ProblemError } from "@/lib/api/problem";
import {
  CommercePage,
  useCommerce,
  useLoad,
  useCursor,
  LoadState,
  ListState,
  Section,
  Table,
  SupplyBadge,
  Notice,
  Result,
  Modal,
  Field,
  formatMoney,
  Stamp,
  bankLabels,
  SupplyError,
} from "./shared";
import { PaymentForm } from "./payment";
import {
  BeneficiaryForm,
  CancellationForm,
  ExchangeForm,
  PaymentCorrectionForm,
  RefundExecutionForm,
} from "./requests";
import { InvoiceTable } from "./invoice";
import { Receipt } from "./receipt";
export function SaleDetailPage({
  id,
  receive = false,
  used = [],
}: {
  id: string;
  receive?: boolean;
  /** (ADR-0063) Doses já pagas escolhidas para este atendimento, só por identificador. */
  used?: readonly string[];
}) {
  const pdv = usePdv();
  return (
    <CommercePage title={pdv && receive ? "Atendimento" : "Detalhes da venda"}>
      {pdv && receive ? (
        <PdvSale key={id} id={id} used={used} fallback={<SaleDetail id={id} receive={false} />} />
      ) : (
        <SaleDetail key={id} id={id} receive={receive} />
      )}
    </CommercePage>
  );
}
export function RequestDetails({ request: r, reviewSale }: { request: C.SaleRequest; reviewSale?: C.Sale }) {
  return (
    <div className="space-y-3 text-sm">
      <Link href={`/vendas/${r.saleId}`} className="underline">
        Abrir venda {r.saleNumber ?? "em rascunho"}
      </Link>
      <p>
        Pagador: <strong>{r.payerName}</strong>
      </p>
      <p>
        Bruto: {formatMoney(r.grossTotal)} · Desconto: {formatMoney(r.discountTotal)} · Total: {formatMoney(r.total)}
      </p>
      {r.discountPercent !== null && (
        <p>{r.courtesy ? "Cortesia" : `Percentual efetivo: ${r.discountPercent.replace(".", ",")}%`}</p>
      )}
      {r.swap && <SwapRequestSummary request={r} />}
      {r.payment && (
        <div className="rounded-lg border p-3">
          <p>
            Pagamento a corrigir: recibo {r.payment.receiptNumber} · {C.PAYMENT_METHOD_LABELS[r.payment.method]} ·{" "}
            {formatMoney(r.payment.amount)}
          </p>
          <p>{bankLabels[r.payment.bankConfirmation]}</p>
          <p>
            Maquininha: {r.payment.acquirerName ?? "—"} · Bandeira:{" "}
            {r.payment.cardBrand ? C.CARD_BRAND_LABELS[r.payment.cardBrand] : "—"}
          </p>
          <p>
            NSU: {r.payment.nsu ?? "—"} · E2E: {r.payment.pixE2eId ?? "—"} · Referência:{" "}
            {r.payment.bankReference ?? "—"}
          </p>
          <p>
            Modo: {r.payment.cardMode ? C.CARD_MODE_LABELS[r.payment.cardMode] : "—"} · Parcelas:{" "}
            {r.payment.installments ?? "—"}
          </p>
          <p>
            Entregue: {r.payment.tendered ? formatMoney(r.payment.tendered) : "—"} · Troco:{" "}
            {r.payment.change ? formatMoney(r.payment.change) : "—"}
          </p>
          <Stamp value={r.payment.received} />
        </div>
      )}
      {r.items.length > 0 && (
        <Table caption="Itens e doses a cancelar" labels={["Item", "Beneficiário", "Doses", "Valor"]}>
          {r.items.map((i) => (
            <tr key={i.itemId}>
              <td>{i.itemName}</td>
              <td>{i.beneficiaryName ?? "—"}</td>
              <td>{i.quantity}</td>
              <td>{formatMoney(i.amount)}</td>
            </tr>
          ))}
        </Table>
      )}
      {r.newTotal !== null && (
        <p>
          Novo total da venda: <strong>{formatMoney(r.newTotal)}</strong>
        </p>
      )}
      {r.customerKind === "company" && r.invoice.length > 0 && r.newTotal !== null && (
        <InvoiceTable sale={r} newTotal={r.newTotal} />
      )}
      {r.kind === "cancellation" && r.customerKind === "person" && (
        <>
          <p>
            Devolução total: <strong>{formatMoney(r.refundTotal)}</strong>
          </p>
          <Table caption="Plano de devolução" labels={["Pagamento de origem", "Forma de devolução", "Valor"]}>
            {r.refundPlan.map((p) => (
              <tr key={p.paymentId}>
                <td>
                  {C.PAYMENT_METHOD_LABELS[p.paymentMethod]} · recibo{" "}
                  {reviewSale?.payments.find((payment) => payment.id === p.paymentId)?.receiptNumber ??
                    "não informado no pedido"}
                </td>
                <td>{C.REFUND_METHOD_LABELS[p.method]}</td>
                <td>{formatMoney(p.amount)}</td>
              </tr>
            ))}
          </Table>
          <p>Chave PIX do pagador: {r.hasPixKey ? "Informada; acesso restrito ao Financeiro" : "Não se aplica"}</p>
        </>
      )}
      <p>
        Solicitante: <Stamp value={r.requested} />
      </p>
      <p>Motivo: {r.reason ?? "Não informado"}</p>
      {r.decisionNote && <p>Decisão: {r.decisionNote}</p>}
    </div>
  );
}
function SaleDetail({ id, receive }: { id: string; receive: boolean }) {
  const { sales, cash, unitId, session, can } = useCommerce();
  const state = useLoad(useCallback(() => sales.get(id), [sales, id]));
  const entitlements = useCursor(
    useCallback((cursor?: string) => sales.entitlements({ unitId, saleId: id, cursor }), [sales, unitId, id]),
  );
  const current = useLoad(
    useCallback(
      () => (can("sales.write") ? cash.current({ unitId }) : Promise.resolve({ session: null })),
      [cash, unitId, can],
    ),
  );
  const desk = useFrontDesk();
  const pdv = usePdv();
  const contracting = usePatientRedesign();
  const [action, setAction] = useState<"pay" | "cancel" | "exchange" | null>(desk && receive ? "pay" : null),
    [beneficiary, setBeneficiary] = useState<C.DoseEntitlement | null>(null),
    [correction, setCorrection] = useState<C.SalePayment | null>(null),
    [refund, setRefund] = useState<C.SaleRefund | null>(null),
    [receipt, setReceipt] = useState<C.SaleReceipt | null>(null),
    [result, setResult] = useState(""),
    [error, setError] = useState<unknown>();
  const done = (message: string) => {
    setAction(null);
    setBeneficiary(null);
    setCorrection(null);
    setRefund(null);
    state.reload();
    entitlements.reload();
    setResult(message);
  };
  const sale = state.data;
  useEffect(() => {
    if (!desk) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("acao") === "receber") {
      url.searchParams.delete("acao");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    }
  }, [desk, id]);
  const pending = sale?.requests.some((r) => r.status === "pending");
  async function print(paymentId: string) {
    try {
      setError(undefined);
      setReceipt(await sales.printPaymentReceipt(id, paymentId));
    } catch (e) {
      setError(e);
    }
  }
  return (
    <>
      <LoadState state={state} />
      <Result focusKey={result}>{result}</Result>
      <SupplyError error={error} />
      {sale && (
        <>
          <Section title={sale.number ? `Venda ${sale.number}` : "Rascunho"}>
            <div className="flex flex-wrap gap-2">
              <SupplyBadge>{C.SALE_STATUS_LABELS[sale.status]}</SupplyBadge>
              <SupplyBadge>{C.SALE_PAYMENT_STATUS_LABELS[sale.paymentStatus]}</SupplyBadge>
            </div>
            <p>
              {sale.company ? "Empresa:" : "Pagador:"}{" "}
              <strong>{sale.company?.corporateName ?? sale.payer?.name}</strong> · {sale.unitName}
              {sale.company && <> · Contrato nº {sale.company.contractNumber}</>}
            </p>
            {sale.agreement && (
              <p>
                Convênio: <strong>{sale.agreement.companyName}</strong> · contrato nº {sale.agreement.contractNumber} ·
                direito conferido por <Stamp value={sale.agreement.confirmed} />
              </p>
            )}
            <p>
              Criada por <Stamp value={sale.created} />
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <p>
                Total <strong className="block text-xl">{formatMoney(sale.total)}</strong>
              </p>
              <p>
                Pago <strong className="block">{formatMoney(sale.paidTotal)}</strong>
              </p>
              <p>
                Devolvido / pendente{" "}
                <strong className="block">
                  {formatMoney(sale.refundedTotal)} / {formatMoney(sale.refundPendingTotal)}
                </strong>
              </p>
              <p>
                Em aberto <strong className="block text-xl">{formatMoney(sale.openBalance)}</strong>
              </p>
            </div>
            {sale.notes && <p>{sale.notes}</p>}
            <SaleActions
              disabled={state.loading}
              sale={sale}
              onChange={(_, message) => done(message ?? "Venda atualizada com sucesso.")}
            />
            {can("sales.write") && sale.status === "confirmed" && (
              <div className="flex flex-wrap gap-2">
                {pdv && sale.unitId === unitId ? (
                  <Button asChild>
                    <Link href={`/vendas/${sale.id}?acao=receber`} prefetch={false}>
                      {sale.billing === "counter" && C.moneyToCents(sale.openBalance) > 0n
                        ? `Receber ${formatMoney(sale.openBalance)}`
                        : "Abrir atendimento"}
                    </Link>
                  </Button>
                ) : (
                  sale.billing === "counter" &&
                  C.moneyToCents(sale.openBalance) > 0n && (
                    <Button disabled={state.loading} onClick={() => setAction("pay")}>
                      Receber
                    </Button>
                  )
                )}
              </div>
            )}
            {pending && <Notice>Há um pedido pendente. Aguarde a decisão ou retire seu próprio pedido.</Notice>}
          </Section>
          {desk && sale.status === "confirmed" && sale.unitId === unitId && (
            <SaleHandoff key={sale.version} sale={sale} rights={entitlements.items} />
          )}
          {sale.billing === "invoice" && (
            <Section title="Fatura da empresa">
              <InvoiceTable sale={sale} />
              <Notice>
                Recebimento pela baixa da fatura no Financeiro. Para trocar itens, cancele e crie outra venda.
              </Notice>
            </Section>
          )}
          <Section title="Itens e direitos de dose">
            <Table
              caption="Itens da venda"
              labels={["Item / beneficiário", "Doses", "Canceladas", "Preço de tabela", "Desconto", "Total vigente"]}
            >
              {sale.items.map((i) => (
                <tr key={i.id}>
                  <td>
                    <p>{i.itemName}</p>
                    <p>{i.beneficiary?.name}</p>
                    <PriceSource item={i} />
                    <PackageWarnings item={i} />
                    {i.package && (
                      <Link
                        className={contracting ? "mr-2 underline" : "underline"}
                        href={`/vendas/${sale.id}/pacote/${i.id}`}
                      >
                        {contracting ? "Contratação e termo" : "Imprimir termo do pacote"}
                      </Link>
                    )}
                    {contracting && i.package && <TermStatus status={i.package.term} />}
                    {i.intent && <p>{C.SALE_ITEM_INTENT_LABELS[i.intent]}</p>}
                  </td>
                  <td>{i.quantity}</td>
                  <td>{i.cancelledQuantity}</td>
                  <td>{formatMoney(i.listPrice)}</td>
                  <td>{formatMoney(i.discountAmount)}</td>
                  <td>{formatMoney(i.total)}</td>
                </tr>
              ))}
            </Table>
            <p>
              Direitos: {sale.entitlements.pending} pendentes · {sale.entitlements.cancelled} cancelados ·{" "}
              {sale.entitlements.other} em outras situações
            </p>
            {sale.items
              .filter((i) => i.package)
              .map((i) => (
                <section className="space-y-3" key={i.id}>
                  <h3 className="font-semibold">
                    {i.itemName} · {i.beneficiary?.name}
                  </h3>
                  <PackageDoses
                    doses={entitlements.items.filter((e) => e.saleItemId === i.id)}
                    sale={sale}
                    onChange={() => done("Pedido de troca enviado para aprovação.")}
                  />
                </section>
              ))}
            {entitlements.items
              .filter((e) => !e.package)
              .map((e) => (
                <div key={e.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                  <p>
                    {e.vaccineName} · dose {e.doseIndex} · {e.beneficiary?.name} ·{" "}
                    {C.DOSE_ENTITLEMENT_STATUS_LABELS[e.status]}
                  </p>
                  <RecordControls
                    label={`${e.vaccineName}, dose ${e.doseIndex}`}
                    edit={{
                      onSelect: () => setBeneficiary(e),
                      disabledReason: !can("sales.write")
                        ? "Sem permissão para alterar vendas."
                        : sale.customerKind !== "person"
                          ? "A troca de beneficiário é para vendas de pessoa física."
                          : e.status !== "pending"
                            ? "Somente doses pendentes permitem trocar o beneficiário."
                            : state.loading
                              ? "Aguarde a atualização."
                              : null,
                    }}
                  />
                </div>
              ))}
            <ListState list={entitlements} />
          </Section>
          <SaleFiscalSection sale={sale} />
          <Section title="Pagamentos">
            {!sale.payments.length && <p>Nenhum pagamento registrado.</p>}
            {sale.payments.map((p) => (
              <article key={p.id} className="space-y-3 rounded-lg border p-4">
                <h3 className="font-medium">
                  Recibo {p.receiptNumber} · {C.PAYMENT_METHOD_LABELS[p.method]} · {formatMoney(p.amount)}
                </h3>
                <p>{p.corrected ? `Corrigido: ${p.corrected.reason}` : bankLabels[p.bankConfirmation]}</p>
                <p>
                  <Stamp value={p.received} />
                </p>
                {p.nsu && (
                  <p>
                    {p.acquirerName} · NSU {p.nsu} · {p.installments} parcela(s)
                  </p>
                )}
                {p.pixE2eId && <p className="break-all">E2E {p.pixE2eId}</p>}
                {p.change && (
                  <p>
                    Entregue: {formatMoney(p.tendered!)} · Troco: {formatMoney(p.change)}
                  </p>
                )}
                {p.corrected && <p>Recibo anulado pela correção</p>}
                {can("sales.write") && !p.corrected && (
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" onClick={() => void print(p.id)}>
                      Recibo {p.receiptNumber}
                    </Button>
                    {can("sales.write") &&
                      !pending &&
                      current.data?.session?.id === p.sessionId &&
                      current.data.session.status === "open" &&
                      !current.data.session.dayOver && (
                        <Button disabled={state.loading} variant="outline" onClick={() => setCorrection(p)}>
                          Pedir correção do recibo {p.receiptNumber}
                        </Button>
                      )}
                  </div>
                )}
              </article>
            ))}
          </Section>
          <Section title="Devoluções">
            {!sale.refunds.length && <p>Nenhuma devolução registrada.</p>}
            {sale.refunds.map((r) => (
              <article key={r.id} className="space-y-3 rounded-lg border p-4">
                <h3>
                  {C.REFUND_METHOD_LABELS[r.method]} · {formatMoney(r.amount)}
                </h3>
                <SupplyBadge>{C.REFUND_STATUS_LABELS[r.status]}</SupplyBadge>
                {r.pixKeyMasked && <p>Chave do pagador: {r.pixKeyMasked}</p>}
                {can("sales.write") && r.status === "pending" && (
                  <Button disabled={state.loading} onClick={() => setRefund(r)}>
                    Executar devolução do recibo {sale.payments.find((p) => p.id === r.paymentId)?.receiptNumber} ·{" "}
                    {C.REFUND_METHOD_LABELS[r.method]} · {formatMoney(r.amount)}
                  </Button>
                )}
                {can("sales.write") && r.receiptNumber !== null && (
                  <Button
                    variant="outline"
                    onClick={async () => {
                      try {
                        setReceipt(await sales.printRefundReceipt(r.id));
                      } catch (e) {
                        setError(e);
                      }
                    }}
                  >
                    Comprovante da devolução {r.receiptNumber}
                  </Button>
                )}
              </article>
            ))}
          </Section>
          <Section title="Pedidos">
            {!sale.requests.length && <p>Nenhum pedido registrado.</p>}
            {sale.requests.map((r) => (
              <article key={r.id} className="space-y-3 rounded-lg border p-4">
                <h3 className="font-semibold">
                  {C.SALE_REQUEST_KIND_LABELS[r.kind]} · {C.SALE_REQUEST_STATUS_LABELS[r.status]}
                </h3>
                <RequestDetails request={r} reviewSale={sale} />
                <RecordControls
                  label={`${C.SALE_REQUEST_KIND_LABELS[r.kind]} da venda`}
                  remove={{
                    effect: "cancel",
                    recordName: "este pedido",
                    description: "O próprio pedido será retirado. A venda e seu histórico permanecem registrados.",
                    disabledReason: !can("sales.write")
                      ? "Sem permissão para retirar pedidos."
                      : r.status !== "pending"
                        ? "Este pedido já foi decidido."
                        : r.requested.userId !== session.user.id
                          ? "Só quem pediu pode retirar o pedido."
                          : state.loading
                            ? "Aguarde a atualização."
                            : null,
                    onConfirm: async () => {
                      await sales.withdrawRequest(r.id);
                      done("Pedido retirado.");
                    },
                  }}
                />
              </article>
            ))}
          </Section>
          {action &&
            (action !== "pay" ||
              (!state.loading &&
                can("sales.write") &&
                sale.unitId === unitId &&
                sale.billing === "counter" &&
                sale.status === "confirmed" &&
                C.moneyToCents(sale.openBalance) > 0n)) && (
              <Modal
                title={
                  action === "pay"
                    ? "Receber pagamento"
                    : action === "exchange"
                      ? "Trocar item ou vacina"
                      : "Pedir cancelamento com devolução"
                }
                onClose={() => setAction(null)}
              >
                {action === "pay" ? (
                  <PaymentForm
                    key={sale.version}
                    sale={sale}
                    onSave={(updated) => {
                      done("Pagamento registrado. O recibo está disponível na seção Pagamentos.");
                      if (desk && C.moneyToCents(updated.openBalance) > 0n) setAction("pay");
                    }}
                  />
                ) : action === "exchange" ? (
                  <ExchangeForm
                    key={sale.version}
                    sale={sale}
                    onSave={() => done("Troca realizada e direitos de dose atualizados.")}
                    onRequestCancellation={() => setAction("cancel")}
                  />
                ) : (
                  <CancellationForm
                    key={sale.version}
                    sale={sale}
                    onSave={() => done("Pedido de cancelamento enviado para aprovação.")}
                  />
                )}
              </Modal>
            )}
          {beneficiary && (
            <Modal title="Trocar beneficiário" onClose={() => setBeneficiary(null)}>
              <BeneficiaryForm
                key={sale.version}
                entitlement={beneficiary}
                onSave={() => done("Beneficiário atualizado.")}
              />
            </Modal>
          )}
          {correction && (
            <Modal title="Pedir correção de pagamento" onClose={() => setCorrection(null)}>
              <PaymentCorrectionForm
                key={sale.version}
                sale={sale}
                payment={correction}
                onSave={() => done("Pedido de correção enviado para aprovação.")}
              />
            </Modal>
          )}
          {refund && (
            <Modal title="Executar devolução" onClose={() => setRefund(null)}>
              <RefundExecutionForm
                key={sale.version}
                refund={refund}
                onSave={(r) =>
                  done(
                    r.status === "sent_to_finance"
                      ? "Devolução encaminhada ao Financeiro como conta a pagar ao pagador."
                      : r.method === "cash"
                        ? "Devolução executada. Imprima o comprovante para assinatura do cliente."
                        : "Estorno no cartão registrado. Recebíveis e débito do adquirente atualizados.",
                  )
                }
              />
            </Modal>
          )}
        </>
      )}
      {receipt && <Receipt receipt={receipt} onClose={() => setReceipt(null)} />}
    </>
  );
}
export function SaleActions({
  sale,
  onChange,
  onPriceChange,
  disabled = false,
}: {
  sale: C.Sale;
  onChange: (r: C.Sale, message?: string) => void;
  onPriceChange?: () => void;
  disabled?: boolean;
}) {
  const { sales, can } = useCommerce();
  const [payerIncomplete, setPayerIncomplete] = useState(false);
  const contracting = usePatientRedesign();
  const [action, setAction] = useState<"confirm" | "discard" | "cancel" | null>(null);

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <SaleRecordControls sale={sale} detail={sale} variant="detail" disabled={disabled} onChange={onChange} />
        {sale.status === "draft" && can("sales.write") && (
          <>
            <Button disabled={disabled} onClick={() => setAction("confirm")}>
              Confirmar venda
            </Button>
          </>
        )}
      </div>
      {action && (
        <Modal
          title={
            action === "confirm"
              ? "Confirmar venda"
              : action === "discard"
                ? "Descartar rascunho"
                : "Cancelar venda sem pagamento"
          }
          onClose={() => setAction(null)}
        >
          <CommerceForm
            key={sale.version}
            schema={action === "cancel" ? C.SaleCancelRequestSchema : C.SaleVersionRequestSchema}
            defaults={{ version: sale.version, reason: "" }}
            label="Confirmar operação"
            onSave={async (v) => {
              try {
                const r =
                  action === "confirm"
                    ? await sales.confirm(sale.id, v)
                    : action === "discard"
                      ? await sales.discard(sale.id, v)
                      : await sales.cancel(sale.id, C.SaleCancelRequestSchema.parse(v));
                setAction(null);
                onChange(r);
              } catch (e) {
                if (e instanceof ProblemError && e.code === "sale.payer_incomplete") setPayerIncomplete(true);
                if (e instanceof ProblemError && e.code === "sale.price_changed" && onPriceChange) {
                  setAction(null);
                  onPriceChange();
                }
                throw e;
              }
            }}
          >
            <p>
              {sale.company?.corporateName ?? sale.payer?.name} · Total: <strong>{formatMoney(sale.total)}</strong>
            </p>
            <p>
              Desconto efetivo:{" "}
              {C.effectiveDiscountPercent(C.moneyToCents(sale.discountTotal), C.moneyToCents(sale.grossTotal)).replace(
                ".",
                ",",
              )}
              %
            </p>
            {action === "confirm" && (
              <>
                <Notice>
                  Acima da sua alçada ou em cortesia, a venda ficará aguardando aprovação de outra pessoa.
                </Notice>
                <Link className="underline" href={`/vendas/${sale.id}/editar`}>
                  Revisar rascunho e preços vigentes
                </Link>
              </>
            )}
            {payerIncomplete && can("patients.write") && (
              <Link
                className="underline"
                href={
                  contracting && sale.payer
                    ? recordHref(sale.payer.personId, { place: "venda", sale: sale.id }, "cpf")
                    : "/pacientes"
                }
              >
                Completar cadastro
              </Link>
            )}
            {action === "cancel" && <Field name="reason" label="Motivo do cancelamento" type="textarea" />}
          </CommerceForm>
        </Modal>
      )}
    </>
  );
}

export function SaleRecordControls({
  sale,
  detail,
  variant = "list",
  disabled,
  onChange,
}: {
  sale: Pick<C.Sale, "id" | "number">;
  detail?: C.Sale;
  variant?: "list" | "detail";
  disabled?: boolean;
  onChange: (sale: C.Sale, message?: string) => void;
}) {
  const { sales, can } = useCommerce();
  const router = useRouter();
  const [loaded, setLoaded] = useState<C.Sale>();
  const [error, setError] = useState<string>();
  const [action, setAction] = useState<"exchange" | "cancel">();
  const s = detail ?? loaded;
  const pending = s?.requests.some((r) => r.status === "pending");
  const blocked = !can("sales.write")
    ? "Sem permissão para alterar vendas."
    : disabled
      ? "Aguarde a atualização da venda."
      : !s
        ? (error ?? "Carregando as ações desta venda…")
        : pending
          ? "Há um pedido pendente. Aguarde a decisão ou retire seu próprio pedido."
          : !["draft", "confirmed"].includes(s.status)
            ? "A situação desta venda não permite alteração ou cancelamento."
            : null;
  const simple =
    s?.status === "confirmed" &&
    s.paidTotal === "0.00" &&
    !s.payments.some((p) => !p.corrected) &&
    s.entitlements.cancelled === 0 &&
    s.entitlements.other === 0;
  const done = (message: string) => {
    setAction(undefined);
    if (s) onChange(s, message);
  };
  return (
    <>
      <RecordControls
        label={sale.number ? `Venda ${sale.number}` : "Rascunho"}
        variant={variant}
        onOpenChange={
          detail
            ? undefined
            : (open) => {
                if (open) {
                  setLoaded(undefined);
                  setError(undefined);
                  void sales
                    .get(sale.id)
                    .then(setLoaded)
                    .catch((e: unknown) => setError(problemMessage(e)));
                }
              }
        }
        edit={{
          onSelect: () => {
            if (s?.status === "draft") router.push(`/vendas/${s.id}/editar`);
            else setAction("exchange");
          },
          disabledReason:
            blocked ??
            (s?.status === "confirmed" && s.billing !== "counter"
              ? "Venda faturada: use Excluir para pedir cancelamento da fatura e criar outra venda."
              : null),
        }}
        remove={
          s?.status === "draft" || simple
            ? {
                effect: s?.status === "draft" ? "delete" : "cancel",
                recordName: s?.status === "draft" ? "este rascunho" : "esta venda",
                disabledReason: blocked,
                reason: simple ? { kind: "text" } : undefined,
                description: simple
                  ? "A venda será cancelada com o motivo. O lançamento original fica no histórico."
                  : "O rascunho será descartado. Esta ação não pode ser desfeita.",
                onConfirm: async (reason) => {
                  if (!s) return;
                  onChange(
                    s.status === "draft"
                      ? await sales.discard(s.id, { version: s.version })
                      : await sales.cancel(s.id, { version: s.version, reason }),
                  );
                },
              }
            : { onSelect: () => setAction("cancel"), disabledReason: blocked }
        }
      />
      {action && s && (
        <Modal
          title={action === "exchange" ? "Trocar item ou vacina" : "Pedir cancelamento com devolução"}
          onClose={() => setAction(undefined)}
        >
          {action === "exchange" ? (
            <ExchangeForm
              key={s.version}
              sale={s}
              onSave={() => done("Troca realizada e direitos de dose atualizados.")}
              onRequestCancellation={() => setAction("cancel")}
            />
          ) : (
            <CancellationForm
              key={s.version}
              sale={s}
              onSave={() => done("Pedido de cancelamento enviado para aprovação.")}
            />
          )}
        </Modal>
      )}
    </>
  );
}
