"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import type * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  RECEIPT_NOTE_ACCEPT,
  receiptNoteFileKind,
  receiptNoteFileProblem,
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
  onXmlFiles,
}: {
  stock: StockData;
  onXmlFiles?: (files: File[], isCurrent: () => boolean) => Promise<void>;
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
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const label = reading === "document" ? "Lendo a nota…" : "Enviar a nota (XML, PDF ou foto)";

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
    if (error) button.current?.focus();
  }, [error]);

  async function read(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    const file = files[0];
    event.target.value = "";
    if (!file) return;
    const generation = ++importGeneration.current;
    setError(null);
    setReading(null);
    setFileName("");
    if (files.length > 1 && files.some((f) => receiptNoteFileKind(f) !== "xml")) {
      setError("Envie vários XML ou apenas um PDF ou foto de cada vez.");
      return;
    }
    if (onXmlFiles && files.every((f) => receiptNoteFileKind(f) === "xml")) {
      setReading("xml");
      try {
        await onXmlFiles(files, () => generation === importGeneration.current);
        if (generation === importGeneration.current) setFileName(files.map((f) => f.name).join(", "));
      } finally {
        if (generation === importGeneration.current) setReading(null);
      }
      return;
    }
    onStart();
    const message = receiptNoteFileProblem(file);
    if (message) {
      setError(message);
      button.current?.focus();
      return;
    }
    const source = receiptNoteFileKind(file);
    if (!source) return;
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
      setFileName(file.name);
    } catch (cause) {
      if (generation !== importGeneration.current) return;
      setError(
        source === "xml"
          ? cause instanceof NfeXmlError
            ? cause.message
            : "Não foi possível ler o arquivo"
          : problemMessage(cause),
      );
    } finally {
      if (generation === importGeneration.current) setReading(null);
    }
  }

  return (
    <div className="min-w-0 space-y-2">
      <Button
        ref={button}
        type="button"
        variant="outline"
        className="h-auto min-h-10 max-w-full whitespace-normal break-words py-2 [&_svg]:motion-reduce:animate-none"
        loading={reading === "document"}
        disabled={reading !== null}
        aria-invalid={!!error}
        aria-describedby={`receipt-document-help${error ? " receipt-document-error" : ""}`}
        onClick={() => input.current?.click()}
      >
        {label}
      </Button>
      <input
        ref={input}
        type="file"
        className="hidden"
        hidden
        accept={RECEIPT_NOTE_ACCEPT}
        multiple
        aria-label={label}
        disabled={reading !== null}
        onChange={(event) => void read(event)}
      />
      {fileName && <p className="break-words text-sm text-muted-foreground">Arquivo: {fileName}</p>}
      <p id="receipt-document-help" className="text-sm text-muted-foreground">
        Envie o XML da NF-e, o PDF ou a foto da DANFE: o sistema preenche o recebimento. Confira tudo antes de
        confirmar.
        {aiEnabled === false && " A leitura dos itens por IA está desligada: da foto ou do PDF, só a chave da nota."}
      </p>
      {reading === "document" && (
        <p role="status" className="text-sm text-muted-foreground">
          A leitura pode levar até 2 minutos.
        </p>
      )}
      {error && (
        <p id="receipt-document-error" role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
