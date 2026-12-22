"use client";
import { useEffect, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProblemError } from "@/lib/api/problem";
import { formatMoney, useCommerce } from "../shared";
import { useTill } from "../till";
import { isUncertain } from "./attempt";
import { ReceiveForm } from "./receive";

type Paid = { sale: C.Sale; payment?: C.SalePayment };
/**
 * (ADR-0063, 2.7) Receber a venda de outra unidade do mesmo CNPJ: a origem é a unidade da venda, e o dinheiro entra no
 * caixa desta. Quem opera só vê o resumo da venda, então a conferência compara o valor pago.
 */
export function OtherUnitReceive({
  sale,
  read,
  onStale,
  onPaid,
  onClose,
  onPending,
}: {
  sale: C.SaleOtherUnitSummary;
  /** Refaz a mesma busca sem mexer na tela: o valor pago antes desta tentativa continua sendo a referência. */
  read: () => Promise<C.SaleOtherUnitSummary[]>;
  onStale: () => void;
  onPaid: (sale: C.Sale, payment?: C.SalePayment) => void;
  onClose: () => void;
  /** Há um pagamento sem resposta: a busca e o saldo em volta ficam parados até a conferência terminar. */
  onPending?: (pending: boolean) => void;
}) {
  const { sales, unitId, session } = useCommerce();
  const till = useTill();
  const mine = typeof till === "object" ? till.mine : null;
  const outcome = (result: C.Sale): Paid => ({
    sale: result,
    payment: result.payments
      .filter(
        (p) => p.unitId === unitId && p.sessionId === mine?.id && p.received.userId === session.user.id && !p.corrected,
      )
      .sort((a, b) => b.received.at.localeCompare(a.received.at) || b.receiptNumber - a.receiptNumber)[0],
  });
  const [pending, setPending] = useState(false);
  useEffect(() => {
    onPending?.(pending);
  }, [onPending, pending]);
  // O valor pago quando esta tentativa saiu: um saldo relido no meio da conferência não muda a comparação.
  const before = useRef({ key: "", paid: 0n });
  return (
    <section aria-label={`Receber venda ${sale.number}`} className="space-y-3 border-t pt-4">
      <dl className="grid gap-2 sm:grid-cols-3">
        {[
          ["Unidade da venda", sale.unit.name],
          ["O valor entra em", session.units.find((u) => u.id === unitId)?.name],
          ["Saldo em aberto", formatMoney(sale.openBalance)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      <ReceiveForm<Paid>
        sale={sale}
        send={async (input, key) => {
          if (before.current.key !== key) before.current = { key, paid: C.moneyToCents(sale.paid) };
          return outcome(await sales.pay(sale.id, input, key));
        }}
        find={async (input, key) => {
          const now = (await read()).find((r) => r.id === sale.id);
          if (!now || C.moneyToCents(now.paid) < before.current.paid + C.moneyToCents(input.amount)) return null;
          try {
            // O valor já entrou: a mesma chave devolve a resposta gravada, com o recibo, sem registrar de novo.
            return outcome(await sales.pay(sale.id, input, key));
          } catch (error) {
            // Era o pagamento de outra pessoa: a versão da venda recusou este, e nada foi registrado.
            if (error instanceof ProblemError && !isUncertain(error)) return null;
            throw error;
          }
        }}
        onPaid={(result) => onPaid(result.sale, result.payment)}
        onStale={onStale}
        onPending={setPending}
      />
      {!pending && (
        <Button type="button" variant="ghost" onClick={onClose}>
          Fechar sem receber
        </Button>
      )}
    </section>
  );
}
