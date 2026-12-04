"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import { OpenVialLossAction } from "./lot-actions";
import { useStock, useCursor, ListState, Section, Result, Stamp, timeLabel } from "./shared";

const number = new Intl.NumberFormat("pt-BR");

export function OpenVials({ onDone }: { onDone: () => void }) {
  const { stock, unitId, timezone } = useStock();
  const list = useCursor(useCallback((cursor?: string) => stock.openVials({ unitId, cursor }), [stock, unitId]));
  const [result, setResult] = useState<{ text: string; id?: string }>();
  return (
    <div id="frascos-abertos" className="min-w-0 scroll-mt-4">
      <Section title="Frascos abertos">
        <Result focusKey={result}>
          {result?.text}
          {result?.id && (
            <>
              {" "}
              <Link className="underline" href={`/estoque/aprovacoes#${result.id}`}>
                Ver aprovação
              </Link>
            </>
          )}
        </Result>
        {(list.busy || list.error || list.items.length > 0) && <ListState list={list} />}
        {!list.busy && !list.error && !list.items.length && <p>Nenhum frasco multidose aberto</p>}
        <div className="grid min-w-0 gap-4 lg:grid-cols-2">
          {list.items.map((vial) => (
            <article key={vial.id} className="min-w-0 space-y-3 rounded-lg border p-4 [overflow-wrap:anywhere]">
              <h3 className="font-semibold">
                {vial.lot.product.tradeName} · Lote {vial.lot.lotNumber}
              </h3>
              <p>{vial.lot.product.vaccineName}</p>
              <p>
                {number.format(vial.dosesUsed)} de {number.format(vial.dosesPerVial)} doses usadas
              </p>
              <p>Restam {number.format(vial.remainingDoses)} doses</p>
              <p className={vial.expired ? "font-medium text-warning" : "text-sm"}>
                {vial.expired ? "Venceu" : "Vence"} às {timeLabel(vial.expiresAt, timezone)}
              </p>
              <p className="text-sm">
                Aberto por <Stamp value={vial.opened} />
              </p>
              <OpenVialLossAction
                vial={vial}
                onDone={(text, id) => {
                  setResult({ text, id });
                  list.reload();
                  onDone();
                }}
              />
            </article>
          ))}
        </div>
      </Section>
    </div>
  );
}
