"use client";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SupplyBadge } from "@/features/purchases/shared";
import { ProblemError } from "@/lib/api/problem";
import { formatDate } from "@/lib/format";
import { Modal, Result, SupplyError, useFiscal } from "./shared";
import { distributionStamp as stamp, isSearching } from "./distribution-shared";

const POLL_MS = 15_000;

/** Enquanto a busca anda, relê a situação a cada 15 s, só com a aba do navegador à vista. */
function usePolling(active: boolean, reload: () => void) {
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [active, reload]);
}

export function DistributionSync({ sync, reload }: { sync: C.FiscalDistributionSync; reload: () => void }) {
  const { api, session } = useFiscal();
  const id = useId();
  const manage = session.networkPermissions.includes("fiscal.settings.manage");
  // O pedido feito menos de um minuto depois da última busca espera completar o minuto, e até lá a situação não muda: a
  // tela acompanha até a busca pedida começar (o `lastRunAt` avança).
  const [asked, setAsked] = useState<{ after: string | null }>();
  const searching = isSearching(sync) || (sync.enabled && !!asked && asked.after === sync.lastRunAt);
  usePolling(searching, reload);

  const [openedAt] = useState(() => Date.now());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [result, setResult] = useState<{ text: string; at: number }>();
  const latch = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  async function run(action: () => Promise<unknown>, text: string) {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    try {
      await action();
      if (!live.current) return;
      setConfirming(false);
      setResult({ text, at: Date.now() });
      reload();
    } catch (error) {
      if (!live.current) return;
      setError(error);
      // Outra pessoa mudou a busca: a situação da tela está velha.
      if (error instanceof ProblemError && error.code === "resource.version_conflict") {
        setConfirming(false);
        reload();
      }
    } finally {
      latch.current = false;
      if (live.current) setBusy(false);
    }
  }
  const toggle = () =>
    run(
      () => api.updateDistribution(sync.legalEntity.id, { enabled: !sync.enabled, version: sync.version }),
      sync.enabled ? "Busca desligada." : "Busca ligada.",
    );
  const request = () =>
    run(async () => {
      await api.requestDistribution(sync.legalEntity.id);
      setAsked({ after: sync.lastRunAt });
    }, "Busca pedida.");

  const missing = !sync.certificateExpiresAt;
  const expired = !!sync.certificateExpiresAt && Date.parse(sync.certificateExpiresAt) <= openedAt;
  // Só impede LIGAR: com o certificado vencido, desligar continua possível.
  const blocked = !sync.enabled && (missing || expired);
  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 space-y-1 text-sm">
          <SupplyBadge warning={sync.status === "retrying" || sync.status === "blocked"}>
            {C.FISCAL_DISTRIBUTION_SYNC_STATUS_LABELS[sync.status]}
          </SupplyBadge>
          {sync.upToDateAt && <p>Atualizado em {stamp(sync.upToDateAt)}</p>}
          {sync.enabled && sync.nextRunAt && !searching && (
            <p className="text-muted-foreground">Próxima busca: {stamp(sync.nextRunAt)}</p>
          )}
          {sync.enabled && sync.payablesFrom && (
            <p className="text-muted-foreground">
              As notas recebidas com emissão a partir de {formatDate(sync.payablesFrom)} viram conta a pagar, a conferir
              no Financeiro.
            </p>
          )}
        </div>
        {sync.enabled && (
          <Button
            type="button"
            variant="outline"
            disabled={busy || searching}
            loading={busy && !confirming}
            onClick={() => void request()}
          >
            Buscar agora
          </Button>
        )}
      </div>
      {sync.problem && (
        <div
          role="alert"
          className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm text-warning [overflow-wrap:anywhere]"
        >
          {sync.problem.message} ({sync.problem.code})
        </div>
      )}
      {sync.counts.unreadable > 0 && (
        <p className="text-sm">
          {sync.counts.unreadable === 1
            ? "1 documento não pôde ser lido e está guardado."
            : `${sync.counts.unreadable} documentos não puderam ser lidos e estão guardados.`}{" "}
          Avise o suporte do sistema.
        </p>
      )}
      {manage && (
        <div className="space-y-2 border-t pt-4">
          <label className="flex items-center justify-between gap-4 text-sm font-medium sm:justify-start">
            Buscar as notas deste CNPJ
            <Switch
              checked={sync.enabled}
              disabled={busy || blocked}
              aria-describedby={blocked ? `${id}-motivo` : undefined}
              onCheckedChange={() => {
                setError(undefined);
                setConfirming(true);
              }}
            />
          </label>
          {blocked && (
            <p id={`${id}-motivo`} className="text-sm text-muted-foreground">
              {missing
                ? "Este CNPJ ainda não tem o certificado A1."
                : `O certificado A1 deste CNPJ venceu em ${formatDate(sync.certificateExpiresAt!)}.`}{" "}
              <Link
                className="font-medium text-link underline focus-visible:outline-2 focus-visible:outline-ring"
                href="/fiscal/configuracao"
              >
                Enviar o certificado A1
              </Link>
            </p>
          )}
        </div>
      )}
      {sync.environment === "homologation" && (
        <p className="text-sm text-muted-foreground">Ambiente de teste (Produção Restrita), sem valor fiscal.</p>
      )}
      <Result focusKey={result?.at}>{result?.text}</Result>
      {!confirming && <SupplyError error={error} />}
      {confirming && (
        <Modal
          title={sync.enabled ? "Desligar a busca?" : "Ligar a busca das notas?"}
          description={
            sync.enabled
              ? "As notas já recebidas continuam aqui. Ao religar, a busca continua do ponto em que parou."
              : "O sistema consulta o Ambiente Nacional com o certificado A1 deste CNPJ, uma vez por hora, e guarda as notas emitidas e recebidas. A nota recebida vira conta a pagar, a conferir no Financeiro. Nada é emitido nem cancelado."
          }
          onClose={() => {
            if (!busy) setConfirming(false);
          }}
        >
          <SupplyError error={error} />
          <div className="flex flex-wrap justify-end gap-3">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
              Voltar
            </Button>
            <Button type="button" loading={busy} onClick={() => void toggle()}>
              {sync.enabled ? "Desligar a busca" : "Ligar a busca"}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
