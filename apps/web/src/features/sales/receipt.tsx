"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSession } from "@/lib/session/session-provider";
import { NetworkBrand } from "@/components/shell/network-brand";
import type { SaleReceipt } from "@sl/contracts";
import { RECEIPT_NOTICE } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Modal, formatMoney, dateTime, useCommerce } from "./shared";
import "./print.css";
export function Receipt({ receipt, onClose }: { receipt: SaleReceipt; onClose: () => void }) {
  const { brand } = useSession();
  const [printing, setPrinting] = useState(false);
  const [printError, setPrintError] = useState(false);
  const { timezone } = useCommerce();
  const printRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    document.body.classList.add("commerce-printing");
    return () => document.body.classList.remove("commerce-printing");
  }, []);
  const content = (
    <>
      <NetworkBrand brand={brand ?? { name: "Saúde Livre", logoUrl: null }} />
      <h2>
        {receipt.kind === "refund" ? "Comprovante de devolução" : "Recibo de pagamento"} nº {receipt.number}{" "}
        {receipt.copy && "· 2ª via"}
      </h2>
      <p>
        {receipt.unit.name} · {receipt.unit.legalEntityName}
      </p>
      <p>CNPJ: {receipt.unit.cnpj}</p>
      <p>
        Venda {receipt.saleNumber} · Pagador: {receipt.payerName}
      </p>
      {receipt.items.map((i, index) => (
        <p key={index}>
          {[i.itemName, `${i.quantity} dose(s)/unidade(s)`, i.beneficiaryName, formatMoney(i.total)]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ))}
      <p>
        {receipt.method}: <strong>{formatMoney(receipt.amount)}</strong>
      </p>
      {receipt.change && <p>Troco: {formatMoney(receipt.change)}</p>}
      {receipt.installments && <p>Parcelas: {receipt.installments}</p>}
      <p>
        Total da venda: {formatMoney(receipt.saleTotal)} · Em aberto: {formatMoney(receipt.openBalance)}
      </p>
      <p>
        {dateTime(receipt.issuedAt, timezone)} · {receipt.operatorName}
      </p>
      <p>{RECEIPT_NOTICE}</p>
      {receipt.kind === "refund" && (
        <p className="mt-12 border-t pt-3">Assinatura do cliente: __________________________________</p>
      )}
    </>
  );
  return (
    <>
      <Modal
        title={receipt.kind === "refund" ? "Comprovante para assinatura" : "Recibo para impressão"}
        onClose={onClose}
      >
        <div className="space-y-3 text-sm">{content}</div>
        {printError && <p role="alert">Não foi possível preparar a impressão. Tente novamente.</p>}
        <Button
          loading={printing}
          onClick={async () => {
            setPrinting(true);
            setPrintError(false);
            try {
              await Promise.all(Array.from(printRef.current?.querySelectorAll("img") ?? []).map((img) => img.decode()));
              await document.fonts?.ready;
              window.print();
            } catch {
              setPrintError(true);
            } finally {
              setPrinting(false);
            }
          }}
        >
          Imprimir
        </Button>
      </Modal>
      {createPortal(
        <div ref={printRef} className="commerce-receipt space-y-3">
          {content}
        </div>,
        document.body,
      )}
    </>
  );
}
