"use client";
import { useCallback, useMemo, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { LoadState, Modal, Section, Stamp, SupplyError, useCommerce, useLoad } from "@/features/sales/shared";
import { useDocumentReadingStatus } from "../document-reader";
import { createDocumentReadingData } from "../document-reading-data";
import type { FinanceOptions } from "../title-form";
import { DocumentTitleDialog } from "./flow";
import { DocumentPreview } from "./preview";

const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${String(Math.max(1, Math.round(bytes / 1024)))} KB`
    : `${(bytes / 1024 / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`;

/** Os arquivos originais da conta: quem vê a conta vê os arquivos, e o `fetch` da API confere de novo a cada abertura. */
export function TitleAttachments({
  title,
  options,
  onChange,
}: {
  title: C.FinanceTitle;
  options?: FinanceOptions;
  onChange: () => void;
}) {
  const { session, canAt } = useCommerce();
  const data = useMemo(() => createDocumentReadingData(session), [session]);
  const state = useLoad(useCallback(() => data.attachments(title.id), [data, title.id]));
  const status = useDocumentReadingStatus();
  const [adding, setAdding] = useState(false);
  const [viewing, setViewing] = useState<{ name: string; file: Blob } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState("");
  const open = async (attachment: C.FinanceTitleAttachment, download: boolean) => {
    setBusy(attachment.id);
    setError(undefined);
    try {
      const file = await data.attachmentFile(attachment.id);
      const blob = new Blob([file], { type: attachment.contentType });
      if (!download) {
        setViewing({ name: attachment.fileName, file: blob });
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = attachment.fileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  const items = state.data ?? [];
  const canAdd = canAt(title.unitId, "finance.write") && title.direction === "payable" && title.status !== "cancelled";
  return (
    <Section title="Documentos">
      <LoadState state={state} />
      <SupplyError error={error} />
      <p role="status" className="text-sm text-success empty:hidden">
        {message}
      </p>
      {state.data && items.length === 0 && (
        <p className="text-sm text-muted-foreground">Nenhum arquivo guardado nesta conta.</p>
      )}
      <ul className="divide-y">
        {items.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-3 py-3">
            <div className="min-w-0 flex-1 basis-60">
              <p className="break-words font-medium">{a.fileName}</p>
              <p className="text-sm text-muted-foreground">
                {size(a.sizeBytes)} · <Stamp value={a.created} unitId={title.unitId} />
              </p>
            </div>
            {a.contentType !== "application/xml" && (
              <Button
                variant="outline"
                disabled={busy !== null}
                loading={busy === a.id}
                onClick={() => void open(a, false)}
              >
                Ver <span className="sr-only">{a.fileName}</span>
              </Button>
            )}
            <Button variant="outline" disabled={busy !== null} onClick={() => void open(a, true)}>
              Baixar <span className="sr-only">{a.fileName}</span>
            </Button>
          </li>
        ))}
      </ul>
      {canAdd && (
        <Button variant="outline" disabled={!options} onClick={() => setAdding(true)}>
          Anexar documento
        </Button>
      )}
      {adding && options && (
        <DocumentTitleDialog
          options={options}
          status={status}
          unitId={title.unitId}
          target={title}
          onClose={() => setAdding(false)}
          onDone={(text) => {
            setMessage(text);
            state.reload();
            onChange();
          }}
        />
      )}
      {viewing && (
        <Modal wide title="Documento da conta" description={viewing.name} onClose={() => setViewing(null)}>
          <DocumentPreview file={viewing.file} name={viewing.name} />
        </Modal>
      )}
    </Section>
  );
}
