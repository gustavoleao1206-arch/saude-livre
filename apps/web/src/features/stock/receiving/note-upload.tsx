"use client";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { FileUp } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  RECEIPT_NOTE_ACCEPT,
  receiptDocumentMessages,
  receiptNoteFileKind,
  receiptNoteFileProblem,
  type StockData,
} from "@/features/stock/data";
import { problemMessage } from "@/lib/api/problem";
import { NfeXmlError, readNfeFile } from "@/lib/nfe/read-nfe-xml";

export interface ReadNote {
  file: string;
  note: C.NfeDraft;
  fromXml: boolean;
  warnings: string[];
}

/** Lê o XML no navegador e o PDF ou a foto na API. Cada arquivo tem o seu resultado: um ruim não derruba os outros. */
export function NoteUpload({
  stock,
  onRead,
}: {
  stock: StockData;
  onRead: (notes: ReadNote[], problems: { file: string; message: string }[]) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const live = useRef(true);
  const [reading, setReading] = useState<"xml" | "document" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(true);
  useEffect(() => {
    live.current = true;
    // Informativo: a falha desta consulta não impede de enviar a nota.
    stock.receiptDocumentStatus().then(
      (status) => live.current && setAiEnabled(status.aiEnabled),
      () => {},
    );
    return () => {
      live.current = false;
    };
  }, [stock]);
  useEffect(() => {
    if (error) button.current?.focus();
  }, [error]);

  async function read(files: File[]) {
    if (!files.length || reading) return;
    setError(null);
    const kinds = files.map(receiptNoteFileKind);
    if (files.length > 1 && kinds.some((k) => k !== "xml"))
      return setError("Envie vários XML ou um PDF ou foto de cada vez.");
    const problem = files.length === 1 ? receiptNoteFileProblem(files[0]!) : null;
    if (problem) return setError(problem);
    setReading(kinds[0] === "xml" ? "xml" : "document");
    const notes: ReadNote[] = [];
    const problems: { file: string; message: string }[] = [];
    try {
      if (kinds[0] === "xml") await readXml(files, notes, problems);
      else {
        const draft = await stock.readReceiptDocument(files[0]!);
        notes.push({ file: files[0]!.name, note: draft.nfe, fromXml: false, warnings: receiptDocumentMessages(draft) });
      }
      // Um arquivo só, e ele não serviu: o motivo aparece aqui, junto do botão.
      if (!notes.length && problems.length === 1) setError(problems[0]!.message);
      else if (live.current) await onRead(notes, problems);
    } catch (cause) {
      if (live.current) setError(problemMessage(cause));
    } finally {
      if (live.current) setReading(null);
    }
  }
  async function readXml(files: File[], notes: ReadNote[], problems: { file: string; message: string }[]) {
    const seen = new Set<string>();
    for (const file of files) {
      try {
        const note = await readNfeFile(file);
        if (C.isValidNfeAccessKey(note.accessKey) && seen.has(note.accessKey)) {
          problems.push({ file: file.name, message: "Repetida entre os arquivos enviados." });
          continue;
        }
        seen.add(note.accessKey);
        const warnings = [...note.warnings];
        // Com o XML guardado, a entrada é conferida contra a nota (ADR-0054). Sem ele, o recebimento continua.
        await stock.storeNfe(file).catch((cause: unknown) => {
          warnings.push(`O XML não foi guardado: ${problemMessage(cause)}`);
        });
        notes.push({ file: file.name, note, fromXml: true, warnings });
      } catch (cause) {
        problems.push({
          file: file.name,
          message: cause instanceof NfeXmlError ? cause.message : "Não foi possível ler o XML",
        });
      }
    }
  }
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void read(Array.from(e.dataTransfer.files));
  };
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      className={`flex min-w-0 flex-1 basis-72 flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-dashed p-3 ${over ? "border-primary bg-brand-50 dark:bg-brand-950" : ""}`}
    >
      <Button
        ref={button}
        type="button"
        loading={reading !== null}
        disabled={reading !== null}
        aria-describedby={`receipt-upload-help${error ? " receipt-upload-error" : ""}`}
        onClick={() => input.current?.click()}
      >
        <FileUp />
        {reading ? "Lendo a nota…" : "Enviar a nota"}
      </Button>
      <input
        ref={input}
        type="file"
        hidden
        multiple
        accept={RECEIPT_NOTE_ACCEPT}
        aria-label="Enviar a nota (XML, PDF ou foto)"
        disabled={reading !== null}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          void read(files);
        }}
      />
      <p id="receipt-upload-help" className="min-w-0 flex-1 basis-40 text-sm text-muted-foreground">
        XML, PDF ou foto. Pode arrastar vários XML de uma vez.
        {!aiEnabled && " Do PDF e da foto vem só a chave da nota."}
      </p>
      {reading === "document" && (
        <p role="status" className="w-full text-sm text-muted-foreground">
          A leitura pode levar até 2 minutos.
        </p>
      )}
      {error && (
        <p id="receipt-upload-error" role="alert" className="w-full text-sm font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
