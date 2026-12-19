"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { Result, SupplyError, formatMoney } from "./shared";

/**
 * As contas a pagar da nota recebida (ADR-0054 §13). `payables` nulo: a pessoa não vê o Financeiro. `onLaunch` só vem
 * quando a nota pode virar conta e a pessoa pode lançar; a API confere as duas coisas de novo.
 */
export function NotePayables({
  payables,
  onLaunch,
}: {
  payables: C.FinanceNotePayable[] | null;
  onLaunch?: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [launched, setLaunched] = useState(0);
  const latch = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function launch() {
    if (latch.current || !onLaunch) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await onLaunch();
      if (live.current) setLaunched(Date.now());
    } catch (error) {
      if (live.current) setError(error);
    } finally {
      latch.current = false;
      if (live.current) setBusy(false);
    }
  }
  if (payables === null || (!payables.length && !onLaunch)) return null;
  return (
    <section aria-label="Contas a pagar" className="space-y-3">
      <h3 className="font-semibold">Contas a pagar</h3>
      <Result focusKey={launched || undefined}>
        {launched ? "Conta lançada. Falta conferir a categoria e o vencimento no Financeiro." : undefined}
      </Result>
      {payables.length ? (
        <ul className="space-y-2 text-sm">
          {payables.map((payable) => (
            <li key={payable.id}>
              <Link
                className="font-medium text-link underline focus-visible:outline-2 focus-visible:outline-ring"
                href={`/financeiro/titulos/${payable.id}`}
              >
                {payable.installments > 1
                  ? `Parcela ${payable.installment} de ${payable.installments}`
                  : "Abrir a conta"}
              </Link>
              {` · ${formatMoney(payable.amount)} · ${payable.dueOn ? `vence em ${formatDate(payable.dueOn)}` : "sem vencimento"} · ${C.FINANCE_TITLE_STATUS_LABELS[payable.status]}`}
            </li>
          ))}
        </ul>
      ) : (
        <>
          <p className="text-sm">Esta nota ainda não tem conta a pagar.</p>
          <Button type="button" variant="outline" loading={busy} disabled={busy} onClick={() => void launch()}>
            {busy ? "Lançando…" : "Lançar conta a pagar"}
          </Button>
        </>
      )}
      <SupplyError error={error} />
    </section>
  );
}
