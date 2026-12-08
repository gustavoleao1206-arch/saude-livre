"use client";
import { useEffect, useState } from "react";
import { useFormContext } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { CodeReader, readLotNumber, type CodeRead } from "./code-reader";
export function InventoryReader({
  lots,
  products,
  onSelect,
}: {
  lots: C.StockLotRef[];
  products: C.VaccineProduct[];
  onSelect: (id: string) => void;
}) {
  const { getValues, setValue } = useFormContext();
  const [missing, setMissing] = useState<CodeRead>();
  const [target, setTarget] = useState<{ id: string }>();
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!target) return;
    const timer = setTimeout(() => {
      const row = Array.from(document.querySelectorAll<HTMLElement>("[data-count-lot]")).find(
        (r) => r.dataset.countLot === target.id,
      );
      row?.scrollIntoView?.({ block: "center", behavior: "instant" });
      row?.querySelector<HTMLInputElement>("input")?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [target]);
  return (
    <>
      <CodeReader
        onRead={(value) => {
          setMissing(undefined);
          setMessage("");
          const lotNumber = readLotNumber(value);
          if (!lotNumber) {
            setMessage("Leia um código com lote ou digite o número do lote.");
            return;
          }
          const matches = lots.filter(
            (l) =>
              C.normalizeLotNumber(l.lotNumber) === C.normalizeLotNumber(lotNumber) &&
              (!value.reading.gtin ||
                products.some((p) => p.id === l.product.id && C.gtin14(p.gtin) === value.reading.gtin)),
          );
          if (matches.length === 1) {
            onSelect(matches[0]!.id);
            setTarget({ id: matches[0]!.id });
            setMessage(`Lote ${lotNumber} localizado. Informe a contagem.`);
          } else if (matches.length > 1)
            setMessage("Mais de uma apresentação tem esse lote. Leia o GTIN ou escolha a linha na contagem.");
          else {
            setMissing(value);
            setMessage(`O lote ${lotNumber} não está na lista da contagem.`);
          }
        }}
      />
      <p role="status" className="text-sm">
        {message}
      </p>
      {missing && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            const matches = products.filter((p) => missing.reading.gtin && C.gtin14(p.gtin) === missing.reading.gtin);
            const found = getValues("found") ?? [];
            setValue(
              "found",
              [
                ...found,
                {
                  newLot: {
                    productId: matches.length === 1 ? matches[0]!.id : "",
                    lotNumber: C.normalizeLotNumber(readLotNumber(missing)),
                    expiresOn: missing.reading.expiresOn ?? "",
                  },
                  countedDoses: null,
                },
              ],
              { shouldDirty: true },
            );
            setMissing(undefined);
            setMessage("Lote encontrado adicionado. Confira a apresentação, a validade e informe as doses.");
          }}
        >
          Adicionar como lote encontrado
        </Button>
      )}
    </>
  );
}
