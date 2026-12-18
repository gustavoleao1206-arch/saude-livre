"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { saveFiscalFile } from "./data";
import { LoadState, Modal, SupplyError, formatMoney, useFiscal, useLoad } from "./shared";
import { counterpartyDocument, distributionStamp, issLabel } from "./distribution-shared";

/** Código de tributação nacional: "040303" → "04.03.03". */
const serviceCodeLabel = (code: string) =>
  /^\d{6}$/.test(code) ? `${code.slice(0, 2)}.${code.slice(2, 4)}.${code.slice(4)}` : code;
/** Quem está do outro lado da nota, conforme o lado do CNPJ. */
const counterpartyLabel: Record<C.FiscalDistributionRole, string> = {
  issued: "Cliente (tomador)",
  received: "Fornecedor (prestador)",
  intermediary: "Outra parte",
  other: "Outra parte",
};

export function DistributionNoteDialog({ note, onClose }: { note: C.FiscalDistributionNote; onClose: () => void }) {
  const { api } = useFiscal();
  const state = useLoad(useCallback(() => api.distributionNote(note.id), [api, note.id]));
  return (
    <Modal
      title={`Nota ${note.number}`}
      description={`${C.FISCAL_DISTRIBUTION_ROLE_LABELS[note.role]} · ${C.FISCAL_DISTRIBUTION_NOTE_STATUS_LABELS[note.status]}`}
      onClose={onClose}
    >
      {state.data ? <Detail note={state.data} /> : <LoadState state={state} />}
    </Modal>
  );
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function Detail({ note }: { note: C.FiscalDistributionNoteDetail }) {
  const document = counterpartyDocument(note.counterparty);
  return (
    <div className="min-w-0 space-y-5">
      <dl className="grid gap-4 sm:grid-cols-2">
        <Item label="Emissão">{distributionStamp(note.issuedAt)}</Item>
        <Item label="Competência">{formatDate(note.competence)}</Item>
        <Item label={counterpartyLabel[note.role]}>
          {note.counterparty.name ?? "Não identificado"}
          {document && <span className="block text-sm text-muted-foreground">{document}</span>}
        </Item>
        <Item label="Código do serviço">{note.serviceCode ? serviceCodeLabel(note.serviceCode) : "—"}</Item>
        <Item label="Valor do serviço">{formatMoney(note.amount)}</Item>
        <Item label="ISS">{issLabel(note)}</Item>
        <Item label="Valor líquido">{note.netAmount === null ? "—" : formatMoney(note.netAmount)}</Item>
      </dl>
      <section aria-label="Serviço" className="space-y-1">
        <h3 className="font-semibold">Serviço</h3>
        <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
          {note.serviceDescriptionHidden
            ? "A descrição não aparece aqui porque a nota é de uma pessoa e pode trazer dado de saúde. Ela está no XML."
            : (note.serviceDescription ?? "Sem descrição na nota.")}
        </p>
      </section>
      {note.events.length > 0 && (
        <section aria-label="Eventos" className="space-y-2">
          <h3 className="font-semibold">Eventos</h3>
          <ul className="space-y-1 text-sm">
            {note.events.map((event, index) => (
              <li key={`${event.code}-${event.at}-${index}`}>
                {distributionStamp(event.at)} · {event.label}
              </li>
            ))}
          </ul>
        </section>
      )}
      <AccessKey value={note.accessKey} />
      <div className="flex flex-wrap items-center gap-4 border-t pt-4">
        <XmlDownload id={note.id} />
        {note.fiscalDocumentId && (
          <Link
            className="text-sm font-medium text-link underline focus-visible:outline-2 focus-visible:outline-ring"
            href={`/fiscal/${note.fiscalDocumentId}`}
          >
            Abrir a nota da venda
          </Link>
        )}
      </div>
    </div>
  );
}

function AccessKey({ value }: { value: string }) {
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMessage("Chave copiada.");
    } catch {
      setMessage("Não foi possível copiar. Selecione a chave e copie.");
    }
  }
  return (
    <section aria-label="Chave de acesso" className="space-y-2">
      <h3 className="font-semibold">Chave de acesso</h3>
      <p className="font-mono text-sm break-all">{value}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
          Copiar chave
        </Button>
        <p role="status" className="text-sm">
          {message}
        </p>
      </div>
    </section>
  );
}

function XmlDownload({ id }: { id: string }) {
  const { api } = useFiscal();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const latch = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function download() {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const file = await api.downloadDistributionXml(id);
      if (live.current) saveFiscalFile(file);
    } catch (error) {
      if (live.current) setError(error);
    } finally {
      latch.current = false;
      if (live.current) setBusy(false);
    }
  }
  return (
    <div className="min-w-0 space-y-3">
      <Button type="button" variant="outline" loading={busy} disabled={busy} onClick={() => void download()}>
        {busy ? "Baixando…" : "Baixar XML"}
      </Button>
      <SupplyError error={error} />
    </div>
  );
}
