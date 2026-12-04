"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import type * as C from "@sl/contracts";
import {
  RECEIPT_DOCUMENT_ACCEPT,
  receiptDocumentFileProblem,
  receiptDocumentMessages,
  type StockData,
} from "@/features/stock/data";
import { problemMessage } from "@/lib/api/problem";
import { NfeXmlError, readNfeFile } from "@/lib/nfe/read-nfe-xml";

type Source = "xml" | "document";

export function ReceiptDocument({
  stock,
  onStart,
  onRead,
}: {
  stock: StockData;
  onStart: () => void;
  onRead: (
    draft: C.NfeDraft,
    suggestions: C.StockReceiptDocumentDraft["productSuggestions"],
    messages: string[],
    success: string,
  ) => void;
}) {
  const importGeneration = useRef(0);
  const statusRequest = useRef<Promise<C.DocumentReadingStatus> | null>(null);
  const [aiEnabled, setAiEnabled] = useState<boolean>();
  const [reading, setReading] = useState<Source | null>(null);
  const [error, setError] = useState<{ source: Source; message: string } | null>(null);
  const xmlInput = useRef<HTMLInputElement>(null);
  const documentInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    const invalidateImport = () => importGeneration.current++;
    statusRequest.current ??= stock.receiptDocumentStatus();
    void statusRequest.current.then(
      (status) => {
        if (active) setAiEnabled(status.aiEnabled);
      },
      () => {}, // O status é informativo: sua falha não bloqueia a leitura nem o formulário.
    );
    return () => {
      active = false;
      invalidateImport();
    };
  }, [stock]);

  useEffect(() => {
    if (error) (error.source === "xml" ? xmlInput : documentInput).current?.focus();
  }, [error]);

  async function read(event: ChangeEvent<HTMLInputElement>, source: Source) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const generation = ++importGeneration.current;
    setError(null);
    setReading(null);
    onStart();
    if (source === "document") {
      const message = receiptDocumentFileProblem(file);
      if (message) {
        setError({ source, message });
        return;
      }
    }
    setReading(source);
    try {
      if (source === "xml") {
        const draft = await readNfeFile(file);
        if (generation !== importGeneration.current) return;
        onRead(
          draft,
          [],
          draft.warnings,
          "Dados importados. Confira apresentações, unidades comerciais e doses dos lotes.",
        );
      } else {
        const draft = await stock.readReceiptDocument(file);
        if (generation !== importGeneration.current) return;
        onRead(
          draft.nfe,
          draft.productSuggestions,
          receiptDocumentMessages(draft),
          draft.nfe.items.length
            ? "Nota lida. Confira a nota, as apresentações, os lotes, as validades e as doses antes de confirmar."
            : "Lemos só os dados da nota. Informe os itens, os lotes e as validades.",
        );
      }
    } catch (cause) {
      if (generation !== importGeneration.current) return;
      setError({
        source,
        message:
          source === "xml"
            ? cause instanceof NfeXmlError
              ? cause.message
              : "Não foi possível ler o arquivo"
            : problemMessage(cause),
      });
    } finally {
      if (generation === importGeneration.current) setReading(null);
    }
  }

  return (
    <div className="grid min-w-0 gap-4 sm:grid-cols-2">
      <div className="min-w-0 space-y-2">
        <label className="grid min-w-0 gap-2 text-sm font-medium">
          Importar XML da NF-e (opcional)
          <input
            ref={xmlInput}
            type="file"
            accept=".xml"
            className="w-full min-w-0 rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
            aria-busy={reading === "xml"}
            aria-invalid={error?.source === "xml"}
            aria-describedby={error?.source === "xml" ? "xml-error" : undefined}
            onChange={(event) => void read(event, "xml")}
          />
        </label>
        {error?.source === "xml" && (
          <p id="xml-error" role="alert" className="text-sm text-danger">
            {error.message}
          </p>
        )}
      </div>
      <div className="min-w-0 space-y-2">
        <label className="grid min-w-0 gap-2 text-sm font-medium">
          {reading === "document" ? "Lendo a nota…" : "Ler a nota (foto ou PDF)"}
          <input
            ref={documentInput}
            type="file"
            accept={RECEIPT_DOCUMENT_ACCEPT}
            className="w-full min-w-0 rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
            disabled={reading === "document"}
            aria-busy={reading === "document"}
            aria-invalid={error?.source === "document"}
            aria-describedby={`receipt-document-help${error?.source === "document" ? " receipt-document-error" : ""}`}
            onChange={(event) => void read(event, "document")}
          />
        </label>
        <p id="receipt-document-help" className="text-sm text-muted-foreground">
          {aiEnabled === false
            ? "A leitura dos itens por IA está desligada: da foto ou do PDF, só a chave da nota."
            : "Sem o XML? Envie a foto ou o PDF da nota. Confira tudo antes de confirmar."}
        </p>
        {reading === "document" && (
          <p role="status" className="text-sm text-muted-foreground">
            A leitura pode levar até 2 minutos.
          </p>
        )}
        {error?.source === "document" && (
          <p id="receipt-document-error" role="alert" className="text-sm text-danger">
            {error.message}
          </p>
        )}
      </div>
    </div>
  );
}
