"use client";
import Link from "next/link";
import { useState } from "react";
import { CodeReader } from "./code-reader";
import { Section, Notice, useLoad, useStock, dateLabel } from "../shared";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { AutomationState, number } from "../automation/common";
export function CodeLookup() {
  const { stock, unitId } = useStock();
  const [request, setRequest] = useState<{ raw: string }>();
  const state = useLoad(
    useCallback(
      () => (request ? stock.scan({ unitId, code: request.raw }) : Promise.resolve(null)),
      [stock, unitId, request],
    ),
  );
  const r = state.data;
  return (
    <Section title="Consultar pelo código">
      <CodeReader onRead={({ raw }) => setRequest({ raw })} />
      {request && <AutomationState state={state} />}
      {r && (
        <div className="space-y-3" aria-label="Resultado da consulta pelo código" aria-live="polite">
          {r.products.map((p) => (
            <p key={p.id}>
              {p.vaccineName} · {p.tradeName} · {p.manufacturer}
            </p>
          ))}
          {r.reading.format === "unknown" && !r.lots.length && <p>Nenhum lote com esse número nesta unidade</p>}
          {r.warnings.map((w) => (
            <Notice key={w.code}>{w.message}</Notice>
          ))}
          {r.lots.map((b) => (
            <article key={b.lot.id} className="min-w-0 space-y-2 rounded-lg border p-4 [overflow-wrap:anywhere]">
              <h3 className="font-semibold">
                {b.lot.product.tradeName} · Lote {b.lot.lotNumber}
              </h3>
              <p>Validade: {dateLabel(b.lot.expiresOn)}</p>
              <p>
                Físico: {number(b.onHand)} · Disponível: {number(b.available)} · Reservado: {number(b.reserved)} ·
                Bloqueado: {number(b.blocked)}
              </p>
              {b.blockOrigins.map((o) => (
                <p key={o}>{C.STOCK_BLOCK_ORIGIN_LABELS[o]}</p>
              ))}
              <Link className="inline-block py-2 underline" href={`/estoque/lotes?lote=${b.lot.id}#${b.lot.id}`}>
                Ver o lote
              </Link>
            </article>
          ))}
        </div>
      )}
    </Section>
  );
}
