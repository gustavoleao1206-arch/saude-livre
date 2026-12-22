"use client";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ArrowUpRight, CircleCheck, ReceiptText } from "lucide-react";
import { TermStatus } from "@/features/packages/contract/status";
import { usePatientRedesign } from "@/features/patients/redesign/rollout";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useAutoRefresh } from "@/features/stock/center/common";
import { useQueueFilters } from "../desk-filters";
import { searchDesk } from "../desk-model";
import { Integration } from "../desk-panel";
import { Receipt } from "../receipt";
import {
  allPages,
  bankLabels,
  dateTime,
  formatMoney,
  LoadState,
  Notice,
  SupplyBadge,
  SupplyError,
  useCommerce,
  useLoad,
} from "../shared";
import { isOpen } from "./doses";
import { forwardLabel, NextSteps, useForwarding, type Dose, type Forwarding } from "./forwarding";
import { Receive } from "./receive";

/** Doses escolhidas de compras anteriores (`?usar=`), relidas na API: só as que ainda valem nesta unidade. */
export function useUsedDoses(ids: readonly string[]) {
  const { sales, unitId } = useCommerce();
  const list = ids.join(",");
  return useLoad(
    useCallback(async () => {
      if (!list) return [];
      const pages = await Promise.all(
        list.split(",").map((entitlementId) => sales.entitlements({ unitId, entitlementId, limit: 1 })),
      );
      return pages.flatMap((p) => p.items).filter((d) => isOpen(d) && !!d.beneficiary);
    }, [list, sales, unitId]),
  );
}

/** "Próximo atendimento": encerra só esta área. A unidade, a sessão e os filtros da fila continuam os mesmos. */
export function useNextAttendance() {
  const router = useRouter();
  const [, setView] = useQueueFilters();
  return () => {
    setView((prev) => ({ ...prev, focus: undefined, search: true }));
    router.push("/vendas");
  };
}

/**
 * (ADR-0063, 2.4) O atendimento depois de confirmado: o resumo recebe no mesmo lugar, e os próximos passos ficam ao
 * lado. O endereço tem a venda, então atualizar, voltar ou abrir em outro computador retoma daqui.
 */
export function PdvSale({ id, used, fallback }: { id: string; used: readonly string[]; fallback: ReactNode }) {
  const { sales, unitId } = useCommerce();
  const state = useLoad(useCallback(() => sales.get(id), [sales, id]));
  const [saved, setSaved] = useState<C.Sale>();
  // A resposta do recebimento vale até uma leitura mais nova: o saldo na tela nunca volta atrás.
  const sale = saved && (!state.data || saved.version > state.data.version) ? saved : state.data;
  if (!sale) return <LoadState state={state} />;
  // Rascunho, pedido, cancelada ou de outra unidade: a página completa tem as ações de cada caso.
  if (sale.status !== "confirmed" || sale.unitId !== unitId) return fallback;
  return <Attendance sale={sale} used={used} paid={setSaved} state={state} />;
}

function Attendance({
  sale,
  used,
  paid,
  state,
}: {
  sale: C.Sale;
  used: readonly string[];
  paid: (sale: C.Sale) => void;
  state: { loading: boolean; error?: unknown; reload: () => void };
}) {
  const { sales, unitId, session, timezone } = useCommerce();
  const contracting = usePatientRedesign();
  const rights = useLoad(
    useCallback(
      () => allPages((cursor) => sales.entitlements({ unitId, saleId: sale.id, cursor })),
      [sales, unitId, sale.id],
    ),
  );
  const chosen = useUsedDoses(used);
  const track = useLoad(useCallback(() => searchDesk(session, { saleId: sale.id }), [session, sale.id]));
  const { reload: reloadRights } = rights;
  const { reload: reloadTrack } = track;
  const { reload: reloadSale } = state;
  const [pending, setPending] = useState(false);
  useAutoRefresh(
    useCallback(() => {
      // O saldo é relido ao voltar à aba, menos com um pagamento sem resposta: aí vale a conferência dele.
      if (!pending) reloadSale();
      reloadRights();
      reloadTrack();
    }, [pending, reloadSale, reloadRights, reloadTrack]),
  );
  const owes = C.moneyToCents(sale.openBalance) > 0n;
  const doses: Dose[] = [
    ...(chosen.data ?? [])
      .filter((right) => right.saleId !== sale.id)
      .map((right) => ({ right, used: true, unpaid: false })),
    ...(rights.data ?? [])
      .filter((right) => right.status !== "cancelled")
      .map((right) => ({ right, used: false, unpaid: !!right.package && owes })),
  ];
  const forwarding = useForwarding(doses);
  const row = track.data?.rows[0];
  const onPaid = (next: C.Sale) => {
    paid(next);
    reloadTrack();
  };
  return (
    <div className="grid min-w-0 gap-4 text-sm lg:grid-cols-[minmax(0,2fr)_minmax(19rem,1fr)] lg:items-start">
      <SaleSummary
        sale={sale}
        owes={owes}
        forwarding={forwarding}
        pending={pending}
        setPending={setPending}
        onPaid={onPaid}
        refresh={state.reload}
        loadError={state.error}
      />
      <div className="min-w-0 space-y-4">
        <section aria-label="Atendimento" className="surface min-w-0 space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">
              Venda {sale.number} · {sale.payer?.name ?? sale.company?.corporateName}
            </h2>
            <div className="flex flex-wrap gap-2">
              <SupplyBadge>{C.SALE_STATUS_LABELS[sale.status]}</SupplyBadge>
              <SupplyBadge>{C.SALE_PAYMENT_STATUS_LABELS[sale.paymentStatus]}</SupplyBadge>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {sale.unitName}
            {sale.company && ` · Contrato nº ${sale.company.contractNumber}`}
            {sale.confirmed && ` · Confirmada em ${dateTime(sale.confirmed.at, timezone)}, por ${sale.confirmed.name}`}
          </p>
          <ul className="divide-y">
            {sale.items.map((i) => (
              <li key={i.id} className="flex items-baseline justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="font-medium">
                    {i.quantity} × {i.itemName}
                    {i.cancelledQuantity > 0 && ` · ${i.cancelledQuantity} cancelado(s)`}
                  </p>
                  {i.beneficiary && <p className="text-xs text-muted-foreground">{i.beneficiary.name}</p>}
                  {contracting && i.package && (
                    <p className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                      <Link
                        href={`/vendas/${sale.id}/pacote/${i.id}`}
                        prefetch={false}
                        className="inline-flex min-h-8 items-center font-medium text-link underline"
                      >
                        Contratação e termo
                      </Link>
                      <TermStatus status={i.package.term} />
                    </p>
                  )}
                </div>
                <span className="shrink-0 whitespace-nowrap font-semibold tabular-nums">{formatMoney(i.total)}</span>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <p className="text-xs text-muted-foreground">
              Os preços ficaram combinados na confirmação e não mudam com a tabela.
            </p>
            <Link
              href={`/vendas/${sale.id}`}
              prefetch={false}
              className="inline-flex min-h-8 items-center gap-1 text-xs font-medium text-link underline"
            >
              Detalhes, correção e cancelamento
              <ArrowUpRight aria-hidden className="size-3.5" />
            </Link>
          </div>
        </section>
        {(rights.error || !rights.data) && <LoadState state={rights} />}
        <SupplyError error={chosen.error} reload={chosen.reload} />
        <NextSteps forwarding={forwarding} />
        {(track.error || !track.data) && <LoadState state={track} />}
        {row && (
          <section aria-label="Nota e registro" className="surface min-w-0 space-y-2 p-4">
            <h2 className="text-base font-semibold">Nota e registro da aplicação</h2>
            <Integration row={row} kind="fiscal" />
            <Integration row={row} kind="rnds" />
            <p className="text-xs text-muted-foreground">
              Uma pendência aqui se resolve na própria área. O pagamento já registrado não muda.
            </p>
          </section>
        )}
      </div>
    </div>
  );
}

function SaleSummary({
  sale,
  owes,
  forwarding,
  pending,
  setPending,
  onPaid,
  refresh,
  loadError,
}: {
  sale: C.Sale;
  owes: boolean;
  forwarding: Forwarding;
  pending: boolean;
  setPending: (pending: boolean) => void;
  onPaid: (sale: C.Sale) => void;
  refresh: () => void;
  loadError?: unknown;
}) {
  const { sales, can } = useCommerce();
  const next = useNextAttendance();
  const [later, setLater] = useState(false);
  const [message, setMessage] = useState("");
  const [receipt, setReceipt] = useState<C.SaleReceipt>();
  const [printing, setPrinting] = useState<string>();
  const [error, setError] = useState<unknown>();
  const counter = sale.billing === "counter";
  const mayReceive = can("sales.write") && can("sales.cash.operate");
  const receiving = counter && (owes || pending) && mayReceive && !later;
  const ready = forwarding.ready;
  // Depois de quitar, o próximo passo é a sala. Sem ninguém a encaminhar, é o próximo atendimento.
  const forwardFirst = !receiving && ready.length > 0;
  useEffect(() => {
    if (message) document.getElementById("pdv-resultado")?.focus();
  }, [message]);
  async function print(paymentId: string) {
    if (printing) return;
    setPrinting(paymentId);
    setError(undefined);
    try {
      setReceipt(await sales.printPaymentReceipt(sale.id, paymentId));
    } catch (e) {
      setError(e);
    } finally {
      setPrinting(undefined);
    }
  }
  const parts: [string, string][] = [
    ["Subtotal", sale.grossTotal],
    ["Descontos", sale.discountTotal],
    ["Recebido", sale.paidTotal],
  ];
  return (
    <aside
      aria-label="Resumo da venda"
      className="surface h-fit min-w-0 space-y-3 p-4 lg:sticky lg:top-24 lg:order-2 lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto"
    >
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <ReceiptText aria-hidden className="size-4 text-primary" />
        {receiving ? "Receber" : "Resumo"} · Venda {sale.number}
      </h2>
      <p className="-mt-3 truncate text-xs text-muted-foreground">{sale.payer?.name ?? sale.company?.corporateName}</p>
      <SupplyError error={loadError} reload={refresh} />
      <div className="space-y-2 tabular-nums">
        <dl className="grid grid-cols-3 gap-2 text-xs">
          {parts.map(([label, value]) => (
            <div key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="whitespace-nowrap font-medium">{formatMoney(value)}</dd>
            </div>
          ))}
        </dl>
        <dl className="space-y-2 border-t pt-2" aria-live="polite">
          <div className="flex items-baseline justify-between gap-2">
            <dt className="font-medium">Total</dt>
            <dd className="whitespace-nowrap font-semibold">{formatMoney(sale.total)}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt className="font-medium">Saldo</dt>
            <dd className="whitespace-nowrap text-xl font-semibold text-primary">{formatMoney(sale.openBalance)}</dd>
          </div>
        </dl>
      </div>
      {message && (
        <p
          id="pdv-resultado"
          tabIndex={-1}
          role="status"
          className="flex items-start gap-2 rounded-lg bg-emerald-500/10 p-3 font-medium text-emerald-800 dark:text-emerald-300"
        >
          <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
          {message}
        </p>
      )}
      {sale.payments.length > 0 && (
        <section aria-label="Recebimentos" className="space-y-1 border-t pt-3">
          <h3 className="font-semibold">Recebimentos</h3>
          <ul className="divide-y">
            {sale.payments.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                <span className="min-w-0">
                  {C.PAYMENT_METHOD_LABELS[p.method]}
                  {(p.installments ?? 1) > 1 && ` em ${p.installments} vezes`} ·{" "}
                  <strong className="whitespace-nowrap tabular-nums">{formatMoney(p.amount)}</strong>
                  <span className="block text-muted-foreground">
                    {p.corrected ? "Corrigido" : bankLabels[p.bankConfirmation]}
                    {p.change && C.moneyToCents(p.change) > 0n && ` · Troco ${formatMoney(p.change)}`}
                  </span>
                </span>
                {can("sales.write") && !p.corrected && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    loading={printing === p.id}
                    disabled={!!printing}
                    onClick={() => void print(p.id)}
                  >
                    Recibo {p.receiptNumber}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <SupplyError error={error} />
          <p className="text-xs text-muted-foreground">O recibo comprova o pagamento e não é nota fiscal.</p>
        </section>
      )}
      {receiving && (
        <section aria-label="Recebimento" className="space-y-3 border-t pt-3">
          <Receive
            sale={sale}
            onStale={refresh}
            onPending={setPending}
            onPaid={(result) => {
              setPending(false);
              const rest = C.moneyToCents(result.openBalance) > 0n;
              setMessage(
                rest
                  ? `Recebimento registrado. Falta ${formatMoney(result.openBalance)}: escolha a próxima forma de pagamento.`
                  : "Recebimento registrado. Venda quitada.",
              );
              onPaid(result);
            }}
          />
          {!pending && (
            <Button type="button" variant="ghost" className="w-full" onClick={() => setLater(true)}>
              Deixar para receber depois
            </Button>
          )}
        </section>
      )}
      {counter && owes && mayReceive && later && (
        <>
          <Notice>A venda fica em Vendas a receber. Nada foi cobrado além do que já aparece como recebido.</Notice>
          <Button type="button" variant="outline" className="w-full" onClick={() => setLater(false)}>
            Receber saldo · {formatMoney(sale.openBalance)}
          </Button>
        </>
      )}
      {counter && owes && !mayReceive && (
        <Notice>Venda pronta para receber. Quem opera o caixa encontra em Vendas a receber.</Notice>
      )}
      {!counter && <Notice>A fatura do contrato fica com o Financeiro, que registra a baixa.</Notice>}
      <div className="space-y-2 border-t pt-3">
        {ready.length > 0 && (
          <Button
            type="button"
            variant={forwardFirst ? "default" : "outline"}
            className="w-full"
            loading={!!forwarding.busy}
            onClick={() => forwarding.forward(ready)}
          >
            {forwardLabel(ready.length)}
          </Button>
        )}
        <Button
          type="button"
          variant={receiving || forwardFirst ? "ghost" : "default"}
          className="w-full"
          disabled={pending}
          onClick={next}
        >
          Próximo atendimento
          <ArrowRight aria-hidden />
        </Button>
      </div>
      {receipt && <Receipt receipt={receipt} onClose={() => setReceipt(undefined)} />}
    </aside>
  );
}
