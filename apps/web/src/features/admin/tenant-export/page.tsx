"use client";
import { useEffect, useRef, useState } from "react";
import { TENANT_EXPORT_STATUS_LABELS, type TenantExport } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemMessage } from "@/lib/api/problem";
import { ConfirmAction, LoadState, dateTime, useLoad } from "../components/shared";
import { SaasPage, useSaas, number } from "../brand/shared";
import { saveTenantExport } from "../saas-data";
export function TenantExportPage() {
  return (
    <SaasPage title="Exportação da rede" permission="admin.data.export">
      <ExportContent />
    </SaasPage>
  );
}
function ExportContent() {
  const api = useSaas();
  const result = useLoad(api.listExports);
  const refreshButton = useRef<HTMLButtonElement>(null);
  // Depois de confirmar ou cancelar, o botão de origem some com a lista nova: o foco vai a "Atualizar lista" quando a
  // lista termina de carregar (antes disso o botão está desabilitado e não recebe o foco).
  const focusRefresh = useRef(false);
  useEffect(() => {
    if (!focusRefresh.current || result.loading) return;
    focusRefresh.current = false;
    refreshButton.current?.focus();
  }, [result.loading]);
  return (
    <div className="space-y-6">
      <section className="surface space-y-4 p-5" aria-label="Como funciona a exportação">
        <h2 className="font-semibold">Como funciona</h2>
        <ol className="ml-5 list-decimal space-y-2 text-sm leading-relaxed">
          <li>O Administrador pede a exportação completa da rede.</li>
          <li>A equipe da plataforma gera o arquivo em até 30 dias.</li>
          <li>Pronta, fica disponível por 72 horas para baixar, até 5 vezes.</li>
          <li>A senha do ZIP chega por telefone ou pessoalmente, nunca pelo sistema.</li>
          <li>O arquivo abre no 7-Zip.</li>
          <li>Depois de conferir, use “Confirmar recebimento” para tirar o arquivo do servidor.</li>
        </ol>
        <ConfirmAction
          label="Pedir exportação completa"
          description="O arquivo terá dados pessoais e de saúde de todas as pessoas da rede."
          action={api.requestExport}
          onDone={result.refresh}
        />
      </section>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Pedidos da rede</h2>
        <Button ref={refreshButton} variant="outline" disabled={result.loading} onClick={result.refresh}>
          Atualizar lista
        </Button>
      </div>
      <LoadState loading={result.loading} error={result.error} retry={result.refresh} />
      {!result.error && result.data && (
        <>
          {!result.data.items.length && <p className="surface p-5 text-sm">Nenhuma exportação pedida.</p>}
          {result.data.items.map((item) => (
            <ExportItem
              key={item.id}
              item={item}
              refresh={result.refresh}
              onRemoved={() => {
                focusRefresh.current = true;
                result.refresh();
              }}
            />
          ))}
        </>
      )}
    </div>
  );
}
function ExportItem({ item, refresh, onRemoved }: { item: TenantExport; refresh: () => void; onRemoved: () => void }) {
  const api = useSaas();
  const [busy, setBusy] = useState(false);
  const [received, setReceived] = useState<string | null | undefined>();
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const ready = item.status === "ready";
  const open = ready || item.status === "requested";
  const exhausted = item.downloads >= item.maxDownloads;
  async function download() {
    setBusy(true);
    setError("");
    try {
      const file = await api.downloadExport(item.id);
      setReceived(file.sha256);
      saveTenantExport(file);
      refresh();
    } catch (cause) {
      setError(problemMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <article
      className="surface min-w-0 space-y-4 p-5"
      aria-label={`Exportação pedida em ${dateTime(item.requested.at)}`}
    >
      <h3 className="font-semibold">{TENANT_EXPORT_STATUS_LABELS[item.status]}</h3>
      <p className="break-words text-sm">
        Pedida por {item.requested.name} em {dateTime(item.requested.at)}
      </p>
      <p className="text-sm">Prazo: {dateTime(item.expiresAt)}</p>
      {ready && item.file && (
        <>
          <p className="break-all font-medium">{item.file.name}</p>
          <p className="text-sm">
            {number(item.file.size)} bytes · {number(item.file.tables)} tabelas · {number(item.file.rows)} linhas
          </p>
          <div className="grid min-w-0 gap-4 md:grid-cols-2">
            <div className="min-w-0 space-y-2">
              <p className="text-sm font-medium">SHA-256 da lista</p>
              <p className="break-all font-mono text-xs">{item.file.sha256}</p>
              <Button
                variant="outline"
                disabled={busy}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(item.file!.sha256);
                    setCopied(true);
                  } catch {
                    setError("Não foi possível copiar. Selecione e copie o SHA-256 exibido.");
                  }
                }}
              >
                Copiar
              </Button>
              <span role="status" className="text-sm">
                {copied ? " SHA-256 copiado." : ""}
              </span>
            </div>
            {received !== undefined && (
              <div className="min-w-0 space-y-2">
                <p className="text-sm font-medium">SHA-256 recebido no download</p>
                <p className="break-all font-mono text-xs">{received ?? "Não informado pela API."}</p>
                {received && received !== item.file.sha256 && (
                  <p role="alert" className="text-sm text-destructive">
                    Os valores são diferentes. Não confirme o recebimento e fale com a equipe da plataforma.
                  </p>
                )}
              </div>
            )}
          </div>
        </>
      )}
      <p className="text-sm">
        Downloads: {number(item.downloads)} de {number(item.maxDownloads)}
      </p>
      {ready && exhausted && (
        <p role="status" className="text-sm">
          Limite de downloads atingido.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {ready && (
          <>
            <Button loading={busy} disabled={exhausted} onClick={() => void download()}>
              Baixar
            </Button>
            <ConfirmAction
              label="Confirmar recebimento"
              description="O arquivo sai do servidor e não pode ser baixado de novo."
              disabled={busy || item.downloads === 0 || (!!received && received !== item.file?.sha256)}
              action={() => api.confirmExport(item.id)}
              onDone={onRemoved}
            />
          </>
        )}
        {open && (
          <ConfirmAction
            label="Cancelar"
            description="Cancelar a exportação remove o arquivo do servidor, se já estiver pronto."
            disabled={busy}
            action={() => api.cancelExport(item.id)}
            onDone={onRemoved}
          />
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </article>
  );
}
