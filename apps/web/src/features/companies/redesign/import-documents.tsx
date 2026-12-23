"use client";
import { useRef, useState } from "react";
import { FileText, FileUp, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { RecordActions } from "@/components/ds/record-actions";
import { Button } from "@/components/ui/button";
import { plural } from "@/features/finance/workspace/ui";
import { selectClass, useCommerce } from "@/features/sales/shared";
import { cn } from "cn";
import { UploadError } from "./import-start";

const busy = (d: C.ContractDocument) => d.status === "queued" || d.status === "reading";
/** O que aconteceu com a leitura, em uma linha. */
function progress(d: C.ContractDocument): string {
  if (d.status === "queued") return "Na fila para ler";
  if (d.status === "reading")
    return d.pages > 0 ? `Lendo ${d.pagesRead} de ${plural(d.pages, "página", "páginas")}` : "Abrindo o arquivo";
  if (d.pages === 0) return "Não foi lido";
  const read =
    d.pagesRead === d.pages
      ? plural(d.pages, "página lida", "páginas lidas")
      : `${d.pagesRead} de ${plural(d.pages, "página lida", "páginas lidas")}`;
  return d.pagesFromImage > 0 ? `${read}, ${d.pagesFromImage} por imagem` : read;
}

/** Os arquivos desta importação, com o andamento real e a saída para cada problema. */
export function ImportDocuments({
  data: d,
  onKind,
  onAttach,
  onReread,
  onRemove,
}: {
  data: C.ContractImport;
  onKind: (id: string, kind: C.ContractDocumentKind) => void;
  /** Envia um arquivo e traz a importação de novo. */
  onAttach: (send: () => Promise<C.ContractImportUploadResult>) => Promise<C.ContractImportUploadResult>;
  onReread: () => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const { companies } = useCommerce();
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<unknown>();
  const input = useRef<HTMLInputElement>(null);
  const target = useRef<Pick<C.ContractImportUploadQuery, "kind" | "replaces">>({});
  const attempt = async (name: string, action: () => Promise<unknown>) => {
    setSending(name);
    setError(undefined);
    try {
      await action();
    } catch (failure) {
      setError(failure);
    } finally {
      setSending(null);
    }
  };
  const pick = (to: typeof target.current) => {
    target.current = to;
    input.current?.click();
  };
  const full = d.documents.length >= C.CONTRACT_IMPORT_MAX_DOCUMENTS;
  return (
    <div className="space-y-3">
      <ul className="space-y-2">
        {d.documents.map((doc, i) => (
          <li key={doc.id} className="space-y-2 rounded-lg border px-3 py-2.5 text-sm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {busy(doc) ? (
                <LoaderCircle
                  className="size-5 shrink-0 animate-spin text-primary motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : (
                <FileText className="size-5 shrink-0 text-primary" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1 basis-40">
                <p className="font-medium break-words">{doc.fileName}</p>
                <p className="text-xs text-muted-foreground" role={busy(doc) ? "status" : undefined}>
                  {progress(doc)}
                </p>
              </div>
              <select
                aria-label={`Tipo de ${doc.fileName}`}
                className={cn(selectClass, "h-9 w-auto bg-card py-0")}
                value={doc.kind}
                onChange={(e) => onKind(doc.id, e.target.value as C.ContractDocumentKind)}
              >
                {C.CONTRACT_DOCUMENT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {C.CONTRACT_DOCUMENT_KIND_LABELS[k]}
                  </option>
                ))}
              </select>
              <RecordActions
                label={doc.fileName}
                items={[
                  {
                    key: "replace",
                    label: "Substituir arquivo",
                    onSelect: () => pick({ replaces: doc.id, kind: doc.kind }),
                  },
                  {
                    key: "remove",
                    label: "Retirar",
                    tone: "danger",
                    // O primeiro da lista é o contrato ou o aditivo que abriu a importação.
                    disabledReason: i === 0 ? "É o arquivo principal. Substitua ou descarte a importação." : null,
                    onSelect: () => void attempt(doc.fileName, () => onRemove(doc.id)),
                  },
                ]}
              />
            </div>
            {doc.problem && (
              <div className="space-y-2 rounded-md bg-warning-soft px-3 py-2 text-warning">
                <p role="alert" className="text-sm">
                  {C.CONTRACT_DOCUMENT_PROBLEM_LABELS[doc.problem]}
                </p>
                <div className="flex flex-wrap gap-2 text-foreground">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-9 bg-card px-3"
                    onClick={() => pick({ replaces: doc.id, kind: doc.kind })}
                  >
                    Substituir arquivo
                  </Button>
                  {RETRY.has(doc.problem) && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-9 bg-card px-3"
                      disabled={!!sending}
                      onClick={() => void attempt(doc.fileName, onReread)}
                    >
                      Tentar de novo
                    </Button>
                  )}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      {d.missingAnnexes.map((a) => (
        <div
          key={a.label}
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning-soft/40 p-3 text-sm"
        >
          <p className="min-w-0 flex-1 basis-56">
            O contrato cita <strong>{a.label}</strong>, que não veio.
            {a.prices && " Os preços dele ficam pendentes."}
          </p>
          <Button
            size="sm"
            variant="outline"
            className="h-9 bg-card px-3"
            disabled={!!sending || full}
            onClick={() => pick({ kind: a.prices ? "price_table" : "other" })}
          >
            <FileUp aria-hidden="true" />
            {a.prices ? "Anexar tabela" : "Anexar arquivo"}
            <span className="sr-only">: {a.label}</span>
          </Button>
        </div>
      ))}
      {error ? <UploadError error={error} /> : null}
      <Button
        variant="outline"
        size="sm"
        className="h-9 px-3"
        disabled={full}
        loading={!!sending}
        onClick={() => pick({})}
      >
        <FileUp aria-hidden="true" />
        Anexar outro PDF
      </Button>
      <input
        ref={input}
        type="file"
        className="hidden"
        accept="application/pdf,.pdf"
        aria-label="Anexo do contrato"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file)
            void attempt(file.name, async () => {
              const sent = await onAttach(() => companies.uploadContract(file, { importId: d.id, ...target.current }));
              if (sent.duplicate) toast.info("Este PDF já está nesta importação. Nada foi anexado de novo.");
            });
        }}
      />
    </div>
  );
}
/** Ler de novo só ajuda quando o problema foi da leitura, não do arquivo. */
const RETRY: ReadonlySet<C.ContractDocumentProblem> = new Set([
  "ocr_disabled",
  "ocr_unavailable",
  "pages_not_read",
  "interrupted",
]);
