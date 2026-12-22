"use client";
import Link from "next/link";
import { useState, useCallback, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { ArrowUpRight, Clock3, ReceiptText, RefreshCw, Syringe } from "lucide-react";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { useCommerce, useLoad, LoadState, allPages, formatMoney, dateTime, SupplyError, bankLabels } from "./shared";
import { integrationText, paymentText, primaryAction, searchDesk } from "./desk-model";
import { ScheduleDose } from "./quick-sale-shortcut";
import { PaymentForm } from "./payment";
import { Receipt } from "./receipt";
import { useAutoRefresh } from "@/features/stock/center/common";
import { usePdv } from "./rollout";

type Row = C.SalesDeskRow;
type Event = { at: string; who: string; label: string; appointmentId?: string | null };
function history(s: C.Sale, row?: Row, events: Event[] = []) {
  const entries: Event[] = [...events];
  const add = (stamp: C.PersonStamp | null, label: string) => {
    if (stamp) entries.push({ at: stamp.at, who: stamp.name, label });
  };
  add(s.created, "Vendas · Criação");
  add(s.confirmed, "Vendas · Confirmação");
  add(s.cancelled, "Vendas · Cancelamento " + (s.cancelled?.reason ?? ""));
  for (const req of s.requests) {
    add(req.requested, C.SALE_REQUEST_KIND_LABELS[req.kind] + " · " + (req.reason ?? "Solicitação"));
    add(req.decided, "Aprovações · " + C.SALE_REQUEST_STATUS_LABELS[req.status] + " " + (req.decisionNote ?? ""));
  }
  for (const p of s.payments) {
    add(
      p.received,
      `Caixa · ${C.PAYMENT_METHOD_LABELS[p.method]} ${formatMoney(p.amount)} · Recibo ${p.receiptNumber} · ${bankLabels[p.bankConfirmation]}`,
    );
    add(p.corrected, "Caixa · Correção " + (p.corrected?.reason ?? ""));
  }
  for (const r of s.refunds) {
    add(r.created, "Caixa · Pedido de devolução " + formatMoney(r.amount));
    add(r.executed, "Devolução realizada " + formatMoney(r.amount));
    add(r.rerouted, "Financeiro · " + (r.rerouted?.reason ?? ""));
  }
  for (const [label, event] of [
    ["Fiscal", row?.fiscal],
    ["RNDS", row?.rnds],
  ] as const) {
    if (event?.updated)
      entries.push({
        at: event.updated,
        who: label,
        label: `Fila · Última atualização · ${event.attempts} tentativa(s)`,
      });
  }
  return entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2 border-t pt-4">
      <h3 className="font-semibold">{title}</h3>
      {children}
    </section>
  );
}
export function Integration({ row, kind }: { row: Row; kind: "fiscal" | "rnds" }) {
  const { session, can, timezone } = useCommerce();
  const i = row[kind],
    isFiscal = kind === "fiscal",
    label = isFiscal ? "NFS-e" : "RNDS";
  if (!isFiscal && !row.doses && !row.rnds) return null;
  const allowed = can(isFiscal ? "fiscal.read" : "applications.read");
  const link = isFiscal
    ? i?.id
      ? "/fiscal/" + i.id
      : i?.state === "disabled" && can("fiscal.settings.manage")
        ? "/fiscal/configuracao"
        : "/fiscal"
    : "/aplicacoes/envios";
  return (
    <div
      className={`space-y-1.5 rounded-lg border p-3 text-xs ${i?.attention ? "border-amber-500/60 bg-amber-500/5" : ""}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <strong>
          {label} · {integrationText(row, kind, session)}
        </strong>
        {allowed && (
          <Link className="inline-flex items-center gap-1 font-medium underline" href={link}>
            {isFiscal && i?.state === "authorized" ? "Abrir nota" : "Ver " + label}
            <ArrowUpRight className="size-3" aria-hidden />
          </Link>
        )}
      </div>
      {i?.state === "disabled" && <p>O setor fiscal precisa revisar a habilitação do estabelecimento.</p>}
      {i?.state === "amount_review" && (
        <p>
          A nota não bate mais com a venda: o valor mudou, ou a dose dela foi estornada. O setor fiscal deve conferir
          antes de qualquer correção.
        </p>
      )}
      {i?.state === "review" && (
        <p>{isFiscal ? "Fiscal" : "Enfermagem"} deve consultar o retorno antes de repetir o envio.</p>
      )}
      {i?.state === "rejected" && <p>O setor fiscal deve conferir a rejeição e corrigir os dados na origem.</p>}
      {i?.state === "error" && <p>A enfermagem deve verificar o cadastro e o motivo na fila de envios.</p>}
      {i?.deadline && (
        <p>
          Prazo da enfermagem até {dateTime(i.deadline, timezone)}
          {i.attention ? " · Prioridade" : ""}
        </p>
      )}
      {i?.updated && (
        <p>
          {i.lastAttempt
            ? "Última tentativa em " + dateTime(i.lastAttempt, timezone)
            : "Atualização em " + dateTime(i.updated, timezone)}{" "}
          · {i.attempts} tentativa(s)
        </p>
      )}
      {i?.next && i.state !== "disabled" && <p>Próxima tentativa prevista em {dateTime(i.next, timezone)}</p>}
    </div>
  );
}
export function SaleHandoff({
  sale,
  rights,
  panel = false,
}: {
  sale: C.Sale;
  rights: C.DoseEntitlement[];
  panel?: boolean;
}) {
  const { session, can, timezone } = useCommerce();
  const state = useLoad(useCallback(() => searchDesk(session, { saleId: sale.id }), [session, sale.id]));
  const row = state.data?.rows[0];
  useAutoRefresh(state.reload);
  return (
    <div className="space-y-3">
      {rights.length > 0 && (
        <Section title="Doses e encaminhamento">
          <p className="text-xs text-muted-foreground">O registro e a conferência do lote cabem à sala de vacinação.</p>
          {rights.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-xs">
              <div>
                <strong>
                  {d.vaccineName} · Dose {d.doseIndex}
                </strong>
                <p>
                  {d.beneficiary?.name} · {C.DOSE_ENTITLEMENT_STATUS_LABELS[d.status]}
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                {d.status === "pending" && d.beneficiary && (
                  <ScheduleDose personId={d.beneficiary.personId} entitlementId={d.id} />
                )}
                {["pending", "scheduled", "reserved"].includes(d.status) &&
                  d.beneficiary &&
                  can("applications.write") && (
                    <Button variant="outline" asChild>
                      <Link href={`/aplicacoes?entitlementId=${d.id}`}>
                        <Syringe aria-hidden />
                        Abrir na sala
                      </Link>
                    </Button>
                  )}
                {["scheduled", "reserved"].includes(d.status) && can("appointments.read") && (
                  <Link className="underline" href="/agendamentos">
                    Ver agenda
                  </Link>
                )}
              </div>
            </div>
          ))}
        </Section>
      )}
      <LoadState state={state} />
      {row && (
        <Section title="Acompanhamento">
          <Integration row={row} kind="fiscal" />
          <Integration row={row} kind="rnds" />
        </Section>
      )}
      {panel ? (
        <Section title="Histórico do atendimento">
          <ol className="space-y-3">
            {history(sale, row, state.data?.events).map((e, i) => (
              <li key={i} className="flex items-start gap-2 text-sm">
                <Clock3 className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span>
                  {e.appointmentId ? (
                    <Link href={"/agendamentos/" + e.appointmentId} className="underline">
                      {e.label}
                    </Link>
                  ) : (
                    e.label
                  )}
                  <span className="block text-xs text-muted-foreground">
                    {dateTime(e.at, timezone)} · {e.who}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </Section>
      ) : (
        state.data?.events?.map((e, i) =>
          e.appointmentId ? (
            <Link key={i} className="block underline" href={"/agendamentos/" + e.appointmentId}>
              {e.label} · {dateTime(e.at, timezone)}
            </Link>
          ) : null,
        )
      )}
    </div>
  );
}

export function DeskPanel({
  row,
  pay,
  onClose,
  onUpdate,
}: {
  row: Row;
  pay: boolean;
  onClose: () => void;
  onUpdate: () => void;
}) {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        showCloseButton={false}
        className="gap-0 overflow-y-auto overscroll-contain data-[side=right]:w-full data-[side=right]:sm:max-w-[34rem]"
      >
        <SheetHeader className="sticky top-0 z-10 border-b bg-popover pe-12">
          <SheetTitle>
            {row.appointment ? "Agendamento" : row.number ? "Venda " + row.number : "Atendimento"} · {row.name}
          </SheetTitle>
          <SheetDescription>{row.items}</SheetDescription>
          <button
            type="button"
            className="absolute right-2 top-3 size-8 rounded text-xl hover:bg-muted"
            onClick={onClose}
            aria-label="Fechar atendimento"
          >
            ×
          </button>
        </SheetHeader>
        {row.appointment ? <AppointmentPanel row={row} /> : <SalePanel row={row} pay={pay} onUpdate={onUpdate} />}
      </SheetContent>
    </Sheet>
  );
}
function AppointmentPanel({ row }: { row: Row }) {
  const { session, timezone } = useCommerce();
  const action = primaryAction(row, session);
  return (
    <div className="space-y-4 p-5">
      <p>
        {dateTime(row.at, timezone)} · {paymentText(row)}
      </p>
      <p>Confira as doses do pacote antes de cobrar um novo item.</p>
      {action.href && (
        <Button asChild>
          <Link href={action.href}>{action.text}</Link>
        </Button>
      )}
      <Link className="block underline" href={"/agendamentos/" + row.id}>
        Detalhes do agendamento
      </Link>
    </div>
  );
}
function SalePanel({ row, pay, onUpdate }: { row: Row; pay: boolean; onUpdate: () => void }) {
  const { sales, unitId, can } = useCommerce();
  const pdv = usePdv();
  const [taking, setTaking] = useState(pay),
    [saved, setSaved] = useState<C.Sale>(),
    [receipt, setReceipt] = useState<C.SaleReceipt>();
  const [printing, setPrinting] = useState(false),
    [error, setError] = useState<unknown>();
  const sale = useLoad(useCallback(() => sales.get(row.id), [sales, row.id]));
  const rights = useLoad(
    useCallback(
      () => allPages((cursor) => sales.entitlements({ unitId, saleId: row.id, cursor })),
      [sales, unitId, row.id],
    ),
  );
  const s = saved ?? sale.data;
  const hasPayment = s?.status === "confirmed" && s.billing === "counter" && C.moneyToCents(s.openBalance) > 0n;
  const receive = hasPayment && can("sales.write") && can("sales.cash.operate");
  const refresh = () => {
    setSaved(undefined);
    sale.reload();
    rights.reload();
    onUpdate();
  };
  const print = async (id: string) => {
    if (printing) return;
    setPrinting(true);
    setError(undefined);
    try {
      setReceipt(await sales.printPaymentReceipt(row.id, id));
    } catch (e) {
      setError(e);
    } finally {
      setPrinting(false);
    }
  };
  return (
    <div className="space-y-4 p-5">
      <LoadState state={sale} />
      {s && s.unitId === unitId && (
        <>
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted/50 p-3 text-xs">
            {[
              ["Total", s.total],
              ["Pago", s.paidTotal],
              ["Saldo", s.openBalance],
            ].map(([k, v]) => (
              <div key={k}>
                {k}
                <strong className="mt-1 block text-sm tabular-nums">{formatMoney(v!)}</strong>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {s.status === "draft" && can("sales.write") && (
              <Button asChild>
                <Link href={`/vendas/${s.id}/editar`}>Continuar venda</Link>
              </Button>
            )}
            {pdv
              ? s.status === "confirmed" && (
                  <Button asChild>
                    <Link href={`/vendas/${s.id}?acao=receber`} prefetch={false}>
                      {receive ? `Receber ${formatMoney(s.openBalance)}` : "Abrir atendimento"}
                    </Link>
                  </Button>
                )
              : receive &&
                !taking && <Button onClick={() => setTaking(true)}>Receber {formatMoney(s.openBalance)}</Button>}
            {s.status === "awaiting_approval" && <p>Aguardando decisão de outra pessoa com alçada.</p>}
            {s.billing === "invoice" && <p>O Financeiro registra a baixa da fatura.</p>}
            {hasPayment && !receive && <p>Recebimento pela equipe de caixa.</p>}
            <Button variant="outline" asChild>
              <Link href={"/vendas/" + s.id}>
                Venda completa <ArrowUpRight aria-hidden />
              </Link>
            </Button>
            <Button variant="outline" size="icon" aria-label="Recarregar venda" onClick={refresh}>
              <RefreshCw aria-hidden />
            </Button>
          </div>
          {saved && (
            <p role="status" className="rounded-md bg-emerald-500/10 p-3 text-sm font-semibold">
              Recebimento registrado. {hasPayment ? "Confira a próxima forma de pagamento." : "Saldo quitado."}
            </p>
          )}
          {receive && taking && (
            <Section title="Recebimento">
              <PaymentForm
                key={s.version}
                sale={s}
                onSave={(result) => {
                  setSaved(result);
                  setTaking(C.moneyToCents(result.openBalance) > 0n);
                  onUpdate();
                }}
              />
            </Section>
          )}
          <Section title="Itens">
            {s.items.map((i) => (
              <div key={i.id} className="flex justify-between gap-2 text-sm">
                <div>
                  {i.quantity} × {i.itemName} {i.cancelledQuantity > 0 && " · " + i.cancelledQuantity + " cancelado(s)"}
                  <p className="text-xs text-muted-foreground">{i.beneficiary?.name}</p>
                </div>
                <strong>{formatMoney(i.total)}</strong>
              </div>
            ))}
          </Section>
          {s.payments.length > 0 && (
            <Section title="Recebimentos e comprovantes">
              {s.payments.map((p) => (
                <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span>
                    {C.PAYMENT_METHOD_LABELS[p.method]} · {formatMoney(p.amount)} ·{" "}
                    {p.corrected ? "Corrigido" : bankLabels[p.bankConfirmation]}
                  </span>
                  {can("sales.write") && !p.corrected && (
                    <Button variant="outline" disabled={printing} onClick={() => void print(p.id)}>
                      <ReceiptText aria-hidden />
                      Recibo {p.receiptNumber}
                    </Button>
                  )}
                </div>
              ))}
              <SupplyError error={error} />
              <p className="text-xs text-muted-foreground">
                O recibo comprova o pagamento. A nota fiscal fica disponível separadamente.
              </p>
            </Section>
          )}
          {receipt && <Receipt receipt={receipt} onClose={() => setReceipt(undefined)} />}
          <LoadState state={rights} />
          <SaleHandoff key={s.version} sale={s} rights={rights.data ?? []} panel />
        </>
      )}
    </div>
  );
}
