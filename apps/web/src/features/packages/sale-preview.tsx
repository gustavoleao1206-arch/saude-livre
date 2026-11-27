"use client";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { useLoad, LoadState, formatMoney, Notice } from "@/features/sales/shared";
import { usePackages, Composition } from "./shared";
export function PackageSalePreview({ id, prices }: { id: string; prices: C.SaleCurrentPrice[] }) {
  const api = usePackages();
  const state = useLoad(useCallback(async () => ({ detail: await api.get(id), terms: await api.terms() }), [api, id]));
  const p = state.data?.detail,
    price = prices.find((p) => p.itemKind === "package" && p.itemId === id);
  const missing = p?.current.items.some(
    (i) => !prices.some((v) => v.itemKind === "vaccine" && v.itemId === i.vaccineId),
  );
  const list =
    p?.current.items.reduce(
      (sum, i) =>
        sum +
        C.moneyToCents(prices.find((v) => v.itemKind === "vaccine" && v.itemId === i.vaccineId)?.price ?? "0.00") *
          BigInt(i.doses),
      0n,
    ) ?? 0n;
  const saving = list - C.moneyToCents(price?.price ?? "0.00");
  return (
    <div aria-live="polite" className="space-y-3">
      <LoadState state={state} />
      {p && (
        <>
          <Composition version={p.current} />
          {price && (
            <p>
              Preço do pacote: <strong>{formatMoney(price.price)}</strong>
            </p>
          )}
          {!missing && saving > 0n && (
            <p>
              Economia sobre o avulso: <strong>{formatMoney(C.centsToMoney(saving))}</strong>
            </p>
          )}
          {missing && <Notice>{C.problemCodeInfo("package.vaccine_without_price").message}</Notice>}
          {!state.data?.terms.items.some((t) => t.current) && (
            <Notice>{C.problemCodeInfo("package.term_missing").message} Só o Administrador publica o termo.</Notice>
          )}
        </>
      )}
    </div>
  );
}
