"use client";
import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, Check, FileClock, Loader2, ReceiptText } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { PackageWarnings } from "@/features/packages/shared";
import { ProblemError, problemFieldErrors, problemMessage } from "@/lib/api/problem";
import { Modal, formatMoney, useCommerce } from "./shared";
import { SaleRecordControls } from "./detail";
import { PriceSource } from "./quick-sale-agreement";
import { DiscountField } from "./quick-sale-items";
import type { Cart, Discount, Quote } from "./quick-sale-model";
import type { useSaleDraft } from "./use-sale-draft";
import { usePdv } from "./rollout";
import { SavedParties } from "@/features/packages/contract/parties";
import { savedChoice } from "@/features/packages/contract/choice";
import { recordHref } from "@/features/patients/redesign/return";
import { usePatientRedesign } from "@/features/patients/redesign/rollout";

export function SaleReview({
  sale,
  approve,
  overlap,
  busy,
  online,
  onClose,
  confirm,
}: {
  sale: C.Sale;
  approve: boolean;
  overlap: string[];
  busy: boolean;
  online: boolean;
  onClose: () => void;
  confirm: () => void;
}) {
  const { can } = useCommerce();
  const pdv = usePdv();
  const contracting = usePatientRedesign();
  const receiving = pdv && !approve && sale.billing === "counter" && can("sales.cash.operate");
  const [ack, setAck] = useState(false);
  const [checked, setChecked] = useState(false);
  return (
    <Modal
      title={approve ? "Solicitar aprovação" : "Confirmar venda"}
      description="Confira os beneficiários e os valores que vieram do servidor."
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="space-y-3 break-words text-sm">
        <p>
          {sale.unitName} · Pagador e tomador fiscal <strong>{sale.payer?.name ?? sale.company?.corporateName}</strong>
        </p>
        {sale.agreement && (
          <p>
            Convênio <strong>{sale.agreement.companyName}</strong> · contrato nº {sale.agreement.contractNumber} · a
            pessoa paga no caixa
          </p>
        )}
        <ol className="space-y-2">
          {sale.items.map((item) => (
            <li key={item.id} className="rounded-lg bg-muted/60 p-3">
              <div className="flex flex-wrap justify-between gap-2">
                <span>
                  {item.quantity} × {item.itemName}
                </span>
                <strong>{formatMoney(item.total)}</strong>
              </div>
              <PriceSource item={item} />
              {item.itemKind !== "service" && (
                <p>
                  Beneficiário · <strong>{item.beneficiary?.name ?? "Empresa"}</strong> ·{" "}
                  {item.sourceAppointmentItemId
                    ? "Vinculado ao agendamento"
                    : item.intent === "immediate"
                      ? "Aplicar agora"
                      : "Agendar"}
                </p>
              )}
              {item.package && (
                <p>
                  Composição v{item.package.versionNumber} · Termo v{item.package.termVersion}
                  {item.packageQuote?.expires &&
                    " · Proposta até " + item.packageQuote.expires.split("-").reverse().join("/")}
                </p>
              )}
              {contracting && item.package && item.beneficiary && (
                <SavedParties beneficiary={item.beneficiary} choice={savedChoice(item)} payer={sale.payer} />
              )}
              <PackageWarnings item={item} />
            </li>
          ))}
        </ol>
        <p>
          Desconto efetivo de{" "}
          {C.effectiveDiscountPercent(C.moneyToCents(sale.discountTotal), C.moneyToCents(sale.grossTotal)).replace(
            ".",
            ",",
          )}
          % · Total <strong>{formatMoney(sale.total)}</strong>
        </p>
        {approve ? (
          <p>O pedido segue para aprovação independente. Aguarde a decisão para receber.</p>
        ) : sale.company ? (
          <p>Esta confirmação gera a fatura do contrato no Financeiro.</p>
        ) : pdv ? (
          <p>
            Confirmar não cobra.{" "}
            {receiving
              ? "O recebimento abre em seguida, nesta mesma tela. Se você sair, a venda fica em Vendas a receber."
              : "A venda fica em Vendas a receber, para quem opera o caixa."}
          </p>
        ) : (
          <p>O recebimento será registrado separadamente no caixa.</p>
        )}
        {!!overlap.length && (
          <div className="space-y-2 rounded-lg border border-warning/40 bg-warning-soft p-3">
            {overlap.map((warning, i) => (
              <p key={i}>{warning}</p>
            ))}
            <label className="flex items-start gap-2 font-medium">
              <input
                type="checkbox"
                className="mt-0.5 size-5 shrink-0"
                checked={ack}
                onChange={(e) => setAck(e.target.checked)}
              />
              Conferi o que já foi contratado. Esta é uma compra adicional.
            </label>
          </div>
        )}
        <label className="flex items-start gap-2 font-medium">
          <input
            type="checkbox"
            className="mt-0.5 size-5 shrink-0"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
          />
          Conferi os dados e confirmo esta operação
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Revisar
          </Button>
          {!online && <p role="alert">Sem conexão. Retome a conferência ao reconectar.</p>}
          <Button loading={busy} disabled={!online || !checked || (!!overlap.length && !ack)} onClick={confirm}>
            {receiving
              ? "Confirmar e receber"
              : sale.items.some((i) => i.beneficiary)
                ? "Confirmar beneficiários e continuar"
                : "Confirmar operação"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function ErrorMessage({ error, payerHref }: { error: unknown; payerHref?: string }) {
  const { can } = useCommerce();
  const fields = problemFieldErrors(error);
  return (
    <div role="alert" className="space-y-2 break-words rounded-lg border border-danger/25 bg-danger/5 p-3 text-sm">
      <p className="font-medium">{problemMessage(error)}</p>
      {fields.map((f, i) => {
        const line = f.path.match(/^items\.(\d+)/);
        return (
          <p key={i}>
            {line && "Item " + (Number(line[1]) + 1) + " · "}
            {f.message}
          </p>
        );
      })}
      {error instanceof ProblemError && error.code === "sale.payer_incomplete" && can("patients.write") && (
        <Link
          {...(!payerHref && { target: "_blank", rel: "noopener noreferrer" })}
          className="text-link underline"
          href={payerHref ?? "/pacientes"}
        >
          Completar cadastro do pagador
        </Link>
      )}
    </div>
  );
}

export function Summary({
  cart,
  draft,
  quote,
  limit,
  agreed,
  changeDiscount,
  busy,
  online,
  block,
  save,
  proceed,
  error,
  conflict,
  completed,
}: {
  cart: Cart;
  draft: ReturnType<typeof useSaleDraft>;
  quote: Quote;
  limit: string;
  /** Há item pelo preço do convênio: a venda não aceita desconto geral. */
  agreed: boolean;
  changeDiscount: (discount: Discount) => void;
  busy: boolean;
  online: boolean;
  block?: string;
  save: () => void;
  proceed: () => void;
  error?: unknown;
  conflict: boolean;
  completed: (sale: C.Sale) => void;
}) {
  const { can } = useCommerce();
  const pdv = usePdv();
  const contracting = usePatientRedesign();
  const { sale, saving, uncertain, changed, priceChanged } = draft;
  const totals = quote.totals;
  const received = sale?.paidTotal ?? "0.00";
  const balance = totals ? C.centsToMoney(C.moneyToCents(totals.total) - C.moneyToCents(received)) : undefined;
  const disabled = busy || saving || conflict || uncertain || !quote.input || !!block || priceChanged;
  const action = totals?.approval
    ? "Solicitar aprovação"
    : pdv && cart.customerKind === "person" && can("sales.cash.operate")
      ? "Confirmar e receber"
      : "Confirmar venda";
  const total = totals ? formatMoney(totals.total) : "—";
  const failure = error ?? draft.error;
  const next = (
    <Button className="max-w-full gap-2 lg:w-full" onClick={proceed} disabled={disabled} loading={busy || saving}>
      {action}
      <ArrowRight aria-hidden />
    </Button>
  );
  return (
    <>
      <aside className="surface h-fit min-w-0 space-y-4 p-4 lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto">
        <h2 className="flex items-center justify-between gap-2 text-base font-semibold">
          <span className="flex items-center gap-2">
            <ReceiptText aria-hidden className="size-4 text-primary" />
            Resumo da venda
          </span>
          <span className="text-xs font-medium text-muted-foreground">
            {cart.rows.length} {cart.rows.length === 1 ? "item" : "itens"}
          </span>
        </h2>
        <dl className="space-y-2 tabular-nums">
          <div className="flex flex-wrap justify-between gap-1">
            <dt>Subtotal</dt>
            <dd>{totals ? formatMoney(totals.gross) : "—"}</dd>
          </div>
          <div className="flex flex-wrap justify-between gap-1">
            <dt>Descontos {totals && "· " + totals.effective.replace(".", ",") + "%"}</dt>
            <dd>{totals ? formatMoney(totals.discount) : "—"}</dd>
          </div>
        </dl>
        <fieldset disabled={busy || uncertain || conflict}>
          {agreed && !cart.discount.value ? (
            <p className="text-xs text-muted-foreground">O preço do convênio não aceita outro desconto na venda.</p>
          ) : (
            <DiscountField label="Desconto na venda" value={cart.discount} change={changeDiscount} />
          )}
        </fieldset>
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1">Sua alçada · {limit.replace(".", ",")}%</summary>
          Percentuais arredondados ao centavo, meio centavo para cima. O desconto da venda incide após os descontos por
          item e é rateado pelo maior resto. A alçada usa os valores exatos.
        </details>
        {totals?.approval && (
          <p className="rounded-lg bg-warning-soft p-3 text-sm text-warning">
            {totals.total === "0.00" ? "Cortesia" : "Desconto acima da sua alçada"} · requer aprovação independente.
          </p>
        )}
        <div className="space-y-2 rounded-xl bg-primary/5 p-3 tabular-nums">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-medium">Total</span>
            <strong className="break-words text-2xl tracking-tight text-primary" aria-live="polite">
              {total}
            </strong>
          </div>
          <div className="flex flex-wrap justify-between gap-1 text-xs text-muted-foreground">
            <span>Recebido</span>
            <span>{formatMoney(received)}</span>
          </div>
          <div className="flex flex-wrap justify-between gap-1 font-medium">
            <span>Saldo</span>
            <span>{balance ? formatMoney(balance) : "—"}</span>
          </div>
        </div>
        {(quote.error || block) && (
          <p role="status" className="break-words text-sm text-muted-foreground">
            {quote.error ?? block}
          </p>
        )}
        {priceChanged && (
          <p role="alert" className="break-words text-warning">
            A tabela mudou. Confira os preços atuais e salve novamente.
            {sale && " Total salvo · " + formatMoney(sale.total)}
          </p>
        )}
        {!!failure && (
          <ErrorMessage
            error={failure}
            payerHref={
              contracting && sale && cart.payer
                ? recordHref(cart.payer.personId, { place: "orcamento", sale: sale.id }, "cpf")
                : undefined
            }
          />
        )}
        {conflict && (
          <div role="alert" className="space-y-1">
            <p>O rascunho mudou em outra sessão. A edição foi interrompida para preservar as alterações.</p>
            <Button variant="outline" onClick={() => window.location.reload()}>
              Reabrir a versão salva
            </Button>
          </div>
        )}
        {uncertain && (
          <p role="alert">A primeira gravação ficou sem resposta. Confira o resultado repetindo o mesmo pedido.</p>
        )}
        <div className="hidden lg:block">{next}</div>
        <Button
          variant="outline"
          className="w-full"
          onClick={save}
          disabled={!online || busy || saving || conflict || (!uncertain && !quote.input)}
        >
          {uncertain ? "Recuperar gravação" : priceChanged ? "Atualizar rascunho" : "Salvar rascunho"}
        </Button>
        <div className="flex items-center justify-between gap-1">
          <div role="status" className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            {saving ? (
              <>
                <Loader2 aria-hidden className="size-4 shrink-0 animate-spin" />
                Salvando…
              </>
            ) : draft.error ? (
              <>
                <AlertTriangle aria-hidden className="size-4 shrink-0" />
                Falha ao salvar
              </>
            ) : changed || !sale ? (
              <>
                <FileClock aria-hidden className="size-4 shrink-0" />
                {quote.input ? "Aguardando salvamento" : "Salvamento automático ao completar a venda"}
              </>
            ) : (
              <>
                <Check aria-hidden className="size-4 shrink-0" />
                <Link href={`/vendas/${sale.id}`} className="font-medium text-link underline">
                  Rascunho salvo
                </Link>
              </>
            )}
          </div>
          {sale && (
            <SaleRecordControls
              sale={sale}
              detail={sale}
              variant="detail"
              disabled={busy || saving || conflict || uncertain}
              onChange={completed}
            />
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          O rascunho não recebe pagamentos, movimenta estoque ou emite documentos fiscais.
        </p>
      </aside>
      {/* Some enquanto se digita e volta com um atraso: se voltasse na hora, apareceria embaixo do dedo e engoliria o toque
          que tirou o cursor do campo. */}
      <div className="fixed inset-x-0 bottom-0 z-20 flex flex-wrap items-center justify-between gap-2 border-t bg-background px-4 pt-3 pb-[max(.75rem,env(safe-area-inset-bottom))] shadow-lg transition-[visibility] delay-300 duration-0 lg:hidden print:hidden [body:has(input:focus,textarea:focus)_&]:invisible [body:has(input:focus,textarea:focus)_&]:delay-0">
        <div className="min-w-0 break-words">
          <p className="text-xs text-muted-foreground">Total</p>
          <strong className="tabular-nums">{total}</strong>
        </div>
        {next}
      </div>
    </>
  );
}
