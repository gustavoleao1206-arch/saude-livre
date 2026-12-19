"use client";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from "@/components/ui/dialog";
import { NoteLines, NoteTaxes } from "./note-content";
import { useFiscal, useLoad, LoadState, SupplyError, Modal, formatMoney } from "./shared";
const environmentLabels = {
  simulated: "Simulação (sem valor fiscal)",
  homologation: "Produção Restrita (testes, sem valor fiscal)",
  production: "Produção",
};
/** A prévia da nota da venda ou, com `dose`, a da nota de uma dose de pacote (ADR-0055 §4). */
export function SalePreview({
  sale,
  dose,
  onEmitted,
}: {
  sale: C.Sale;
  dose?: { entitlementId: string; label: string };
  onEmitted: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (sale.status !== "confirmed") return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {dose ? (
          <Button variant="outline" aria-label={`Visualizar prévia da nota da dose: ${dose.label}`}>
            Visualizar prévia
          </Button>
        ) : (
          <Button variant="outline">Visualizar prévia da nota</Button>
        )}
      </DialogTrigger>
      <DialogContent className="h-dvh max-h-dvh w-full max-w-full overflow-y-auto rounded-none sm:h-auto sm:max-h-[92dvh] sm:max-w-6xl sm:rounded-xl">
        <DialogTitle>{dose ? "Prévia da nota da dose" : "Prévia da nota"}</DialogTitle>
        <DialogDescription>
          Confira os dados antes de colocar a nota na fila. A prévia não reserva numeração.
        </DialogDescription>
        {open && (
          <PreviewBody
            sale={sale}
            entitlementId={dose?.entitlementId}
            onClose={() => setOpen(false)}
            onEmitted={onEmitted}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
function PreviewBody({
  sale,
  entitlementId,
  onClose,
  onEmitted,
}: {
  sale: C.Sale;
  entitlementId?: string;
  onClose: () => void;
  onEmitted: () => void;
}) {
  const { api, canWriteAt, session } = useFiscal();
  const [revision, setRevision] = useState(0);
  const state = useLoad(
    useCallback(() => {
      void revision;
      return api.preview({ saleId: sale.id, entitlementId });
    }, [api, sale.id, entitlementId, revision]),
  );
  const p = state.data;
  const [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>();
  const latch = useRef(false);
  const [message, setMessage] = useState("");
  const environment = p?.environment ? environmentLabels[p.environment] : "Emissão não configurada";
  return (
    <div className="min-w-0 space-y-5">
      <div className="sticky top-0 z-10 rounded-lg bg-primary p-4 text-primary-foreground">
        <p className="font-bold">PRÉVIA — SEM VALOR FISCAL</p>
        <p>{environment}</p>
      </div>
      <LoadState state={state} />
      <SupplyError error={error} />
      <p role="status">{message}</p>
      {p && (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <section>
              <h3 className="font-semibold">Prestador</h3>
              <p className="[overflow-wrap:anywhere]">{p.provider.corporateName}</p>
              <p>{C.formatCnpj(p.provider.cnpj)}</p>
              <p>Inscrição municipal: {p.provider.municipalRegistration ?? "Não informada"}</p>
              <p>Município (IBGE): {p.provider.municipalityCode ?? "Não informado"}</p>
            </section>
            <section>
              <h3 className="font-semibold">Tomador</h3>
              <p className="[overflow-wrap:anywhere]">{p.taker?.name ?? "Não informado"}</p>
              <p>{p.taker?.document ?? "Documento não informado"}</p>
            </section>
            <section>
              <h3 className="font-semibold">Unidade</h3>
              <p>{p.unit.name}</p>
            </section>
          </div>
          <section>
            <h3 className="font-semibold">Descrição</h3>
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {p.description ?? "Descrição indisponível; confira as pendências."}
            </p>
          </section>
          {p.additionalInfo && (
            <section>
              <h3 className="font-semibold">Informações complementares</h3>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{p.additionalInfo}</p>
            </section>
          )}
          <NoteLines lines={p.lines} />
          <dl className="grid grid-cols-3 gap-3 rounded-lg bg-muted/40 p-4">
            {(
              [
                ["Bruto", p.totals.gross],
                ["Desconto", p.totals.discount],
                ["Total", p.totals.total],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className="font-semibold">{formatMoney(value)}</dd>
              </div>
            ))}
          </dl>
          {p.taxes && <NoteTaxes taxes={p.taxes} />}
          <p>
            DPS:{" "}
            {p.dps
              ? `série ${p.dps.series}, próximo número ${p.dps.nextNumber} — não reservado pela prévia`
              : "Numeração não configurada"}
          </p>
          <section aria-label="Conferência">
            <h3 className="font-semibold">Conferência</h3>
            <ul className="space-y-2">
              {p.issues.map((issue, i) => (
                <li
                  key={`${issue.code}:${i}`}
                  className={
                    issue.level === "error"
                      ? "rounded-lg border border-danger/40 bg-danger-soft p-3 text-danger"
                      : "rounded-lg border border-amber-400 bg-amber-50 p-3 text-amber-950 dark:bg-amber-950 dark:text-amber-100"
                  }
                >
                  <p role={issue.level === "error" ? "alert" : undefined}>
                    <span aria-hidden>{issue.level === "error" ? "⛔" : "⚠"}</span>{" "}
                    {issue.level === "error" ? "Erro" : "Aviso"}: {issue.message}
                  </p>
                </li>
              ))}
            </ul>
            {!p.issues.length && <p>Nenhuma inconsistência encontrada.</p>}
          </section>
          {p.existingDocument && (
            <p>
              {entitlementId ? "Esta dose" : "Esta venda"} já tem nota (
              {C.FISCAL_DOCUMENT_STATUS_LABELS[p.existingDocument.status]}) ·{" "}
              <Link className="underline" href={`/fiscal/${p.existingDocument.id}`}>
                Ver detalhe da nota
              </Link>
            </p>
          )}
        </>
      )}
      <div className="flex flex-wrap gap-3 border-t pt-4">
        <Button
          variant="outline"
          disabled={state.loading || busy}
          onClick={async () => {
            setBusy(true);
            setError(undefined);
            try {
              const next = await api.preview({ saleId: sale.id, entitlementId });
              setMessage(
                `Validação concluída: ${next.issues.filter((i) => i.level === "error").length} erros e ${next.issues.filter((i) => i.level === "warning").length} avisos.`,
              );
              setRevision((v) => v + 1);
            } catch (e) {
              setError(e);
            } finally {
              setBusy(false);
            }
          }}
        >
          Validar dados fiscais
        </Button>
        {p && session.networkPermissions.includes("fiscal.settings.manage") && (
          <Button variant="outline" asChild>
            <Link
              href={`/fiscal/configuracao?aba=descricao&cnpj=${encodeURIComponent(p.provider.legalEntityId)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Editar informações permitidas
            </Link>
          </Button>
        )}
        {p?.canEmit && !p.existingDocument && canWriteAt(sale.unitId) && (
          <Button disabled={busy || state.loading} onClick={() => setConfirm(true)}>
            Emitir nota fiscal
          </Button>
        )}
        <Button variant="outline" onClick={onClose}>
          Cancelar
        </Button>
      </div>
      {confirm && (
        <Modal
          title="Confirmar emissão"
          description={`Pôr a nota ${entitlementId ? "desta dose" : "desta venda"} na fila de emissão? No ambiente ${environment}.`}
          onClose={() => {
            if (!busy) setConfirm(false);
          }}
        >
          <SupplyError error={error} />
          <Button
            disabled={busy}
            onClick={async () => {
              if (latch.current) return;
              latch.current = true;
              setBusy(true);
              setError(undefined);
              try {
                await api.enqueue({ saleId: sale.id, entitlementId });
                setMessage("Nota adicionada à fila de emissão.");
                setConfirm(false);
                state.reload();
                onEmitted();
              } catch (e) {
                setError(e);
              } finally {
                latch.current = false;
                setBusy(false);
              }
            }}
          >
            Confirmar emissão
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => setConfirm(false)}>
            Cancelar
          </Button>
        </Modal>
      )}
    </div>
  );
}
