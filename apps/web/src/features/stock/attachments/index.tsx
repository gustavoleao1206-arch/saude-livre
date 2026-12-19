"use client";
import { useCallback, useId, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { useStock, useLoad, Table, Stamp, selectClass } from "../shared";
import { SanitaryState, number } from "../sanitary/common";

export type StockAttachmentsProps = {
  ownerType: C.StockAttachmentOwner;
  ownerId: string;
  /** Permissão efetiva de enviar na unidade do registro; false também para descarte cancelado. */
  canUpload: boolean;
};
/** Arquivos via fachada; somente download. Remonta ao trocar de registro para limpar arquivo e estados locais. */
export function StockAttachments(props: StockAttachmentsProps) {
  return <Attachments key={`${props.ownerType}:${props.ownerId}`} {...props} />;
}
/**
 * (Revisão do Claude, etapa 4) Os arquivos de um item de uma lista (avaliação técnica, ocorrência do equipamento): a
 * lista e o envio só montam ao abrir, para a página não consultar os arquivos de cada item de uma vez.
 */
export function StockAttachmentsToggle(props: StockAttachmentsProps & { label: string }) {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  const { label, ...attachments } = props;
  return (
    <div className="min-w-0 space-y-3">
      <Button
        variant="outline"
        aria-expanded={open}
        aria-controls={open ? regionId : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "Fechar os arquivos" : "Arquivos"}
        <span className="sr-only"> de {label}</span>
      </Button>
      {open && (
        <div id={regionId}>
          <StockAttachments {...attachments} />
        </div>
      )}
    </div>
  );
}
const typeLabels: Record<C.StockAttachmentType, string> = {
  "application/pdf": "PDF",
  "image/jpeg": "JPEG",
  "image/png": "PNG",
  "image/webp": "WebP",
};
/** Escrito para quem envia: os dois primeiros são os que a lei pede para a perda ser dedutível (ADR-0056 §8). */
const DISPOSAL_HINT =
  "O laudo da autoridade sanitária e a prova da inutilização são os dois documentos que o Contábil pede para a perda ser dedutível.";
function Attachments({ ownerType, ownerId, canUpload }: StockAttachmentsProps) {
  const { stock, can } = useStock();
  const id = useId();
  const state = useLoad(useCallback(() => stock.attachments({ ownerType, ownerId }), [stock, ownerType, ownerId]));
  const [file, setFile] = useState<File>();
  const disposal = ownerType === "disposal";
  const [proof, setProof] = useState<C.StockAttachmentDocument | "">("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const latch = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  // No descarte, os arquivos de antes do tipo do documento não contam: sobra lugar para o laudo e a prova.
  const counted = C.stockAttachmentsCounted(state.data?.items ?? []).length;
  const untyped = (state.data?.items.length ?? 0) - counted;
  const limit = counted >= C.STOCK_ATTACHMENTS_PER_OWNER;
  function choose(next?: File) {
    setFile(undefined);
    setError("");
    setStatus("");
    if (!next) return;
    if (!(C.STOCK_ATTACHMENT_TYPES as readonly string[]).includes(next.type))
      setError("Tipo recusado. Escolha PDF, JPEG, PNG ou WebP.");
    else if (next.size === 0 || next.size > C.STOCK_ATTACHMENT_MAX_BYTES)
      setError("O arquivo deve ter conteúdo e no máximo 5 MB.");
    else setFile(next);
  }
  async function upload() {
    if (
      !file ||
      (disposal && !proof) ||
      !canUpload ||
      limit ||
      cancelled ||
      latch.current ||
      state.loading ||
      state.error
    )
      return;
    latch.current = true;
    setBusy(true);
    setError("");
    setStatus("Enviando arquivo…");
    try {
      await stock.uploadAttachment({ ownerType, ownerId, ...(proof ? { document: proof } : {}) }, file);
      setFile(undefined);
      setProof("");
      if (input.current) input.current.value = "";
      setStatus("Arquivo enviado.");
      state.reload();
    } catch (e) {
      setError(problemMessage(e));
      setStatus("");
      if (e instanceof ProblemError && e.code === "stock.disposal_cancelled") setCancelled(true);
      if (e instanceof ProblemError && e.code === "stock.attachment_limit") state.reload();
    } finally {
      setBusy(false);
      latch.current = false;
    }
  }
  async function download(attachment: C.StockAttachment) {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setError("");
    setStatus("Preparando download…");
    try {
      const { blob, fileName } = await stock.downloadAttachment(attachment.id);
      // URL opaca e temporária, nunca data URL, aba, preview ou conteúdo em storage.
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      setStatus("Download iniciado.");
    } catch (e) {
      setError(problemMessage(e));
      setStatus("");
    } finally {
      setBusy(false);
      latch.current = false;
    }
  }
  return (
    <section aria-label="Arquivos" className="min-w-0 space-y-4">
      <h3 className="font-semibold">Arquivos</h3>
      <SanitaryState state={state} />
      {state.data && !state.error && (
        <>
          <p className="text-sm">
            {number(counted)} de {C.STOCK_ATTACHMENTS_PER_OWNER} arquivos
            {untyped > 0 && ` (e ${number(untyped)} sem o tipo do documento)`}
          </p>
          {state.data.items.length ? (
            <Table
              caption="Arquivos do registro"
              labels={[
                "Nome",
                ...(disposal ? ["Documento"] : []),
                "Tipo",
                "Tamanho",
                "Enviado por e quando",
                "Download",
              ]}
            >
              {state.data.items.map((a) => (
                <tr key={a.id}>
                  <td className="max-w-64 break-words">{a.fileName}</td>
                  {disposal && <td>{a.document ? C.STOCK_ATTACHMENT_DOCUMENT_LABELS[a.document] : "Não informado"}</td>}
                  <td>{typeLabels[a.contentType]}</td>
                  <td>{number(a.sizeBytes / 1024)} KB</td>
                  <td>
                    <Stamp value={a.created} />
                  </td>
                  <td>
                    {can("stock.read") && (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => void download(a)}
                        aria-label={`Baixar ${a.fileName}`}
                      >
                        Baixar
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">Nenhum arquivo anexado.</p>
          )}
        </>
      )}
      {canUpload && !cancelled && (
        <div className="space-y-3">
          <label htmlFor={id} className="text-sm font-medium">
            Escolher comprovante ou documento
          </label>
          <p id={`${id}-help`} className="text-sm text-muted-foreground">
            PDF, JPEG, PNG ou WebP, até 5 MB por arquivo. Até {C.STOCK_ATTACHMENTS_PER_OWNER} arquivos por registro.
          </p>
          {limit ? (
            <p role="status">Limite de {C.STOCK_ATTACHMENTS_PER_OWNER} arquivos atingido.</p>
          ) : (
            <>
              <Input
                ref={input}
                id={id}
                type="file"
                accept={C.STOCK_ATTACHMENT_TYPES.join(",")}
                disabled={busy || state.loading || !!state.error}
                aria-describedby={`${id}-help`}
                onChange={(e) => choose(e.target.files?.[0])}
              />
              {disposal && (
                <div className="grid gap-2 text-sm">
                  <label htmlFor={`${id}-prova`} className="font-medium">
                    O que este arquivo comprova
                  </label>
                  <select
                    id={`${id}-prova`}
                    className={selectClass}
                    value={proof}
                    disabled={busy}
                    aria-describedby={`${id}-documento`}
                    onChange={(e) => setProof(e.target.value as C.StockAttachmentDocument | "")}
                  >
                    <option value="">Selecione</option>
                    {C.STOCK_ATTACHMENT_DOCUMENTS.map((value) => (
                      <option key={value} value={value}>
                        {C.STOCK_ATTACHMENT_DOCUMENT_LABELS[value]}
                      </option>
                    ))}
                  </select>
                  <p id={`${id}-documento`} className="text-muted-foreground">
                    {DISPOSAL_HINT}
                  </p>
                </div>
              )}
              {file && (
                <p className="break-words text-sm">
                  {file.name} · {number(file.size / 1024)} KB
                </p>
              )}
              <Button
                disabled={!file || (disposal && !proof) || busy || state.loading || !!state.error}
                onClick={() => void upload()}
              >
                Enviar arquivo
              </Button>
            </>
          )}
        </div>
      )}
      {cancelled && <p>Descarte cancelado: não é possível enviar arquivos.</p>}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <p role="status" aria-live="polite" className="text-sm">
        {status}
      </p>
    </section>
  );
}
