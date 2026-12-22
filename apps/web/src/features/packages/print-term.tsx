"use client";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { CommercePage, useCommerce, useLoad, LoadState, allPages, formatMoney } from "@/features/sales/shared";
import { usePackages, Composition } from "./shared";
import "@/features/sales/print.css";
import { usePatientRedesign } from "@/features/patients/redesign/rollout";
import { Term, TermPage } from "./contract/term-page";
export function PackagePrintPage({ id, itemId }: { id: string; itemId: string }) {
  const redesign = usePatientRedesign();
  if (redesign) return <TermPage id={id} itemId={itemId} />;
  return (
    <CommercePage title="Termo do pacote">
      <PackagePrint id={id} itemId={itemId} />
    </CommercePage>
  );
}
function PackagePrint({ id, itemId }: { id: string; itemId: string }) {
  const { sales, unitId } = useCommerce();
  const api = usePackages();
  const [printing, setPrinting] = useState(false);
  const state = useLoad(
    useCallback(async () => {
      const sale = await sales.get(id);
      const item = sale.items.find((i) => i.id === itemId && i.package);
      if (!item) return null;
      const [detail, terms, doses] = await Promise.all([
        api.get(item.itemId),
        api.terms(),
        allPages((cursor) => sales.entitlements({ unitId, saleId: id, cursor, limit: 100 })),
      ]);
      return {
        sale,
        item,
        version: detail.versions.find((v) => v.id === item.package!.versionId),
        term: terms.items.find((t) => t.version === item.package!.termVersion && t.status === "published"),
        doses: doses.filter((d) => d.saleItemId === itemId && d.package),
      };
    }, [sales, api, id, itemId, unitId]),
  );
  useEffect(() => {
    if (!printing) return;
    document.body.classList.add("commerce-printing");
    const done = () => setPrinting(false);
    window.addEventListener("afterprint", done);
    const timer = window.setTimeout(() => window.print(), 100);
    return () => {
      clearTimeout(timer);
      document.body.classList.remove("commerce-printing");
      window.removeEventListener("afterprint", done);
    };
  }, [printing]);
  const d = state.data;
  // (ADR-0065) Com a tela nova desligada, dois casos seguem na contratação: o termo já enviado ou assinado, que é o
  // documento guardado, e o texto com campos (o modelo oficial), que aqui sairia com as chaves à mostra.
  if (C.partiesLocked(d?.item.package?.term) || (d?.term && C.hasTermFields(d.term.body)))
    return <Term id={id} itemId={itemId} />;
  if (!d?.term || !d.version)
    return (
      <>
        <LoadState state={state} />
        {!state.loading && !state.error && (
          <p role="alert">Não foi possível localizar o item e as versões gravadas do pacote e do termo.</p>
        )}
      </>
    );
  const original = C.moneyToCents(d.item.listPrice) - C.moneyToCents(d.item.discountAmount);
  const avulso = d.doses.reduce((sum, dose) => sum + C.moneyToCents(dose.package!.listPrice), 0n);
  const content = (
    <article className="space-y-4 break-words">
      <h2 className="text-xl font-semibold">Termo do pacote · versão {d.term.version}</h2>
      <p>
        Venda {d.sale.number ?? "em rascunho"} · {d.sale.unitName}
      </p>
      <p>Pagador: {d.sale.payer?.name}</p>
      <p>Beneficiário: {d.item.beneficiary?.name}</p>
      <h3 className="font-semibold">{d.item.itemName}</h3>
      <Composition version={d.version} />
      <p>Total do item na venda: {formatMoney(C.centsToMoney(original))}</p>
      <p>
        {["paid", "partially_refunded"].includes(d.sale.paymentStatus)
          ? `Total pago no item: ${formatMoney(C.centsToMoney(original))}`
          : "Pagamento do pacote ainda não concluído."}
      </p>
      {avulso > original && <p>Economia sobre o avulso na venda: {formatMoney(C.centsToMoney(avulso - original))}</p>}
      <p className="whitespace-pre-wrap">{d.term.body}</p>
      <div className="grid gap-12 pt-12 sm:grid-cols-2">
        <p className="border-t pt-3">Assinatura do contratante</p>
        <p className="border-t pt-3">Assinatura do beneficiário ou responsável</p>
      </div>
      <p>Este documento não é nota fiscal</p>
    </article>
  );
  return (
    <>
      <LoadState state={state} />
      <Button onClick={() => setPrinting(true)}>Imprimir termo do pacote</Button>
      {content}
      {printing && createPortal(<div className="commerce-receipt">{content}</div>, document.body)}
    </>
  );
}
