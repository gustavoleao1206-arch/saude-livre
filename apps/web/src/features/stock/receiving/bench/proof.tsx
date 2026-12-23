"use client";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { ArrowRight, CircleCheck } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { count, day, number } from "../../center/common";
import { useStock } from "../../shared";
import type { Done } from "../use-conference";
import { unitPrice } from "./cost";
import { dosesText } from "./rules";

/** O comprovante, com o que a API registrou: os lotes criados, o que ficou retido e onde ver cada movimentação. */
export function Proof({
  receipt,
  done,
  next,
}: {
  receipt: C.StockReceipt;
  done: Done;
  /** Abre a próxima nota em conferência, se há. */
  next: (() => void) | null;
}) {
  const { can } = useStock();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const refused = receipt.refusals.reduce((n, r) => n + (r.doses ?? 0), 0);
  return (
    <section
      aria-label="Comprovante da entrada"
      className="overflow-hidden rounded-xl border border-success/40 bg-card"
    >
      <header className="flex flex-wrap items-start gap-3 bg-success-soft px-4 py-3">
        <CircleCheck className="mt-0.5 size-6 shrink-0 text-success" aria-hidden="true" />
        <div className="min-w-0 flex-1 basis-60 [overflow-wrap:anywhere]">
          <h2 ref={title} tabIndex={-1} className="text-lg font-bold text-primary outline-none">
            Entrada confirmada
          </h2>
          <p className="text-sm">
            NF {receipt.invoice.number} · {receipt.supplier.name} · {receipt.unitName}
          </p>
        </div>
      </header>
      <dl className="grid grid-cols-3 gap-4 border-b px-4 py-3">
        {(
          [
            ["Disponíveis", done.doses - done.held],
            ["Retidas", done.held],
            ["Recusadas", refused],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-lg font-bold tabular-nums">{number(value)}</dd>
            <dd className="text-xs text-muted-foreground">{value === 1 ? "dose" : "doses"}</dd>
          </div>
        ))}
      </dl>
      <ul className="divide-y">
        {receipt.items.map((item) => (
          <li key={item.id} className="px-4 py-3 text-sm [overflow-wrap:anywhere]">
            <p className="font-semibold">
              {item.productName}
              {item.unitCostPerDose !== null && can("stock.costs.read") && (
                <span className="font-normal text-muted-foreground"> · {unitPrice(item.unitCostPerDose)} por dose</span>
              )}
            </p>
            <ul>
              {item.lots.map(({ lot, doses, blockedDoses }) => (
                <li key={lot.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums">
                  <span>
                    Lote {lot.lotNumber} · validade {day(lot.expiresOn)} · {dosesText(doses)}
                    {blockedDoses > 0 && ` (${count(blockedDoses, "retida", "retidas")})`}
                  </span>
                  <Link
                    className="inline-flex min-h-6 items-center font-medium text-link underline"
                    href={`/estoque/lotes/${lot.id}/rastreio`}
                  >
                    Ver o lote<span className="sr-only"> {lot.lotNumber}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </li>
        ))}
        {receipt.refusals.map((r, i) => (
          <li key={i} className="px-4 py-3 text-sm [overflow-wrap:anywhere]">
            <strong>{r.productName}</strong>:{" "}
            {r.doses
              ? dosesText(r.doses)
              : `${number(r.quantity)} ${C.COMMERCIAL_UNIT_LABELS[r.commercialUnit].toLowerCase()}`}{" "}
            recusadas na porta ({C.STOCK_REFUSAL_REASON_LABELS[r.reason].toLowerCase()})
          </li>
        ))}
        {done.consumables > 0 && (
          <li className="px-4 py-3 text-sm">
            {count(done.consumables, "insumo entrou", "insumos entraram")} no estoque.
          </li>
        )}
      </ul>
      {done.reservationsLater && (
        <p className="border-t px-4 py-3 text-sm">
          A entrada está registrada. A agenda ainda vai reservar as doses dos agendamentos, sozinha. Não repita a
          entrada.
        </p>
      )}
      <footer className="flex flex-wrap gap-2 border-t px-4 py-3">
        <Button asChild variant="outline">
          <Link href={`/estoque/recebimentos/${receipt.id}`}>Ver recebimento</Link>
        </Button>
        {can("stock.read") && (
          <Button asChild variant="outline">
            <Link href="/estoque/historico">Ver movimentações</Link>
          </Button>
        )}
        {next ? (
          <Button className="ml-auto" onClick={next}>
            Conferir próxima nota
            <ArrowRight />
          </Button>
        ) : (
          <Button asChild className="ml-auto">
            <Link href="/estoque">Ver o estoque</Link>
          </Button>
        )}
      </footer>
    </section>
  );
}
