import { useEffect, useId, useRef, useState } from "react";
import {
  DATA_IMPORT_KIND_LABELS,
  DATA_IMPORT_STATUS_LABELS,
  type DataImport,
  type DataImportKind,
  type SessionContext,
} from "@sl/contracts";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { DATA_IMPORT_POLL_MS, importFileProblem, isWorking, type ImportsData } from "@/features/admin/imports-data";
import { idempotencyKey } from "@/lib/api/idempotency";
import { ProblemError } from "@/lib/api/problem";
import { ImportConfirmation } from "./import-confirmation";
import { importErrorMessage } from "./import-error";
import { ImportCounts, ImportIssues, number } from "./import-summary";

export function ImportCard({
  kind,
  session,
  data,
  item,
  onChange,
  loading,
  blocked,
}: {
  kind: DataImportKind;
  session: SessionContext;
  data: ImportsData;
  item: DataImport | null;
  onChange: (kind: DataImportKind, item: DataImport | null) => void;
  loading: boolean;
  blocked: string | null;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [dialog, setDialog] = useState<{ action: "confirm" | "cancel"; item: DataImport; key: string } | null>(null);
  const unit = session.units.find((unit) => unit.id === session.activeUnitId);
  const working = item && isWorking(item.status);
  const open = working || item?.status === "ready";

  useEffect(() => {
    if (!item || !isWorking(item.status) || busy) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await data.get(item.id);
        if (disposed) return;
        setError(null);
        onChange(kind, next);
        if (next.status === "done") setNotice("Cadastro concluído.");
        // A mudança de item rearma o efeito apenas se ainda estiver trabalhando.
      } catch (cause) {
        if (disposed) return;
        setError(importErrorMessage(cause));
        if (cause instanceof ProblemError && cause.status === 404) {
          onChange(kind, null);
        } else timer = setTimeout(poll, DATA_IMPORT_POLL_MS);
      }
    };
    timer = setTimeout(poll, DATA_IMPORT_POLL_MS);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [item, data, kind, onChange, busy]);

  function openDialog(action: "confirm" | "cancel", trigger: HTMLElement) {
    if (!item) return;
    returnTo.current = trigger;
    setDialog({ action, item, key: action === "confirm" ? idempotencyKey() : "" });
  }

  return (
    <Card role="region" aria-labelledby={`${id}-title`} className="min-w-0 self-start">
      <CardHeader className="space-y-3">
        <h2
          ref={heading}
          tabIndex={-1}
          id={`${id}-title`}
          className="text-lg font-semibold focus-visible:outline-2 focus-visible:outline-ring"
        >
          {DATA_IMPORT_KIND_LABELS[kind]}
        </h2>
        <p className="text-muted-foreground">
          {kind === "patients"
            ? "Relatório de pacientes do SuaERPWeb (colunas CLICODIGO, CLINOME…)"
            : "Planilha com Nome (contato), telefone, E-mail, Nome (fantasia), Razão Social e CNPJ"}
        </p>
        <p className="rounded-md bg-muted p-3 font-medium">
          {kind === "patients"
            ? unit
              ? `Os cadastros ficam na unidade ${unit.name}`
              : "Escolha a unidade ativa antes de enviar."
            : "CNPJ já cadastrado é pulado, sem alterar"}
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <p role="status" aria-atomic="true" className="text-sm">
          {notice}
        </p>
        {error && (
          <p
            id={`${id}-error`}
            role="alert"
            className="rounded-md border border-destructive/50 bg-destructive/5 p-3 text-destructive"
          >
            {error}
          </p>
        )}
        {loading ? (
          <div role="status" aria-label="Carregando importações" aria-busy="true" className="space-y-3">
            <Skeleton className="h-8 motion-reduce:animate-none" />
            <Skeleton className="h-24 motion-reduce:animate-none" />
          </div>
        ) : (
          <>
            {item && (
              <div className="space-y-4">
                <Badge
                  variant={item.status === "failed" ? "destructive" : "secondary"}
                  className="h-auto max-w-full whitespace-normal py-1"
                >
                  {DATA_IMPORT_STATUS_LABELS[item.status]}
                </Badge>
                <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
                  <p className="font-medium">{item.fileName ?? "Planilha enviada"}</p>
                  <p className="text-muted-foreground">
                    Enviada por {item.createdBy.name} em{" "}
                    {new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(
                      new Date(item.createdAt),
                    )}
                  </p>
                  {kind === "patients" && item.unit && <p>Unidade desta importação: {item.unit.name}</p>}
                </div>
                {working && (
                  <div className="space-y-2">
                    <p>
                      {item.status === "checking"
                        ? "Conferindo a planilha…"
                        : "Cadastrando… não feche esta página para acompanhar. A carga continua mesmo se fechar."}
                    </p>
                    <progress
                      role="progressbar"
                      aria-label={item.status === "checking" ? "Conferindo a planilha" : "Cadastrando"}
                      aria-valuenow={item.progress.processed}
                      aria-valuemax={item.progress.total || 1}
                      aria-valuemin={0}
                      value={item.progress.processed}
                      max={item.progress.total || 1}
                      className="h-3 w-full overflow-hidden rounded-full accent-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary [&::-moz-progress-bar]:bg-primary"
                    />
                    <p role="status" aria-atomic="true" className="text-sm tabular-nums">
                      {number(item.progress.processed)} de {number(item.progress.total)} linhas
                    </p>
                  </div>
                )}
                {item.status === "ready" && (
                  <>
                    <p className="font-medium">
                      A prévia vale até{" "}
                      {new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(
                        new Date(item.expiresAt),
                      )}
                      .
                    </p>
                    {item.preview && <ImportCounts counts={item.preview} preview />}
                    <ImportIssues item={item} />
                    {!item.can.confirm && <p>Só quem enviou pode cadastrar.</p>}
                  </>
                )}
                {(item.status === "done" || item.status === "failed") && (
                  <>
                    {item.status === "failed" && (
                      <div className="space-y-2">
                        {item.failureType && (
                          <p className="break-words text-xs text-muted-foreground">{item.failureType}</p>
                        )}
                        <p>O que já entrou ficou. Envie a planilha de novo: o que já entrou é pulado.</p>
                      </div>
                    )}
                    {item.result && <ImportCounts counts={item.result} preview={false} />}
                    <ImportIssues item={item} />
                  </>
                )}
                {item.status === "expired" && <p>A prévia venceu sem cadastrar. Envie de novo.</p>}
                {item.status === "canceled" && <p>Cancelada.</p>}
                <div className="flex flex-wrap gap-2">
                  {item.status === "ready" && item.can.confirm && item.preview && (
                    <Button onClick={(event) => openDialog("confirm", event.currentTarget)}>Cadastrar</Button>
                  )}
                  {item.can.cancel && (
                    <Button variant="outline" onClick={(event) => openDialog("cancel", event.currentTarget)}>
                      Cancelar
                    </Button>
                  )}
                </div>
              </div>
            )}
            {!open && (
              <form
                method="post"
                className="space-y-3 border-t pt-4"
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (!file || sending.current || blocked) return;
                  const problem = importFileProblem(file);
                  if (problem) {
                    setError(problem);
                    return;
                  }
                  sending.current = true;
                  setBusy(true);
                  setError(null);
                  setNotice("");
                  try {
                    const next = await data.upload(kind, file);
                    onChange(kind, next);
                    setFile(null);
                    setNotice("Planilha enviada. Conferindo…");
                  } catch (cause) {
                    setError(importErrorMessage(cause));
                  } finally {
                    sending.current = false;
                    setBusy(false);
                  }
                }}
              >
                <label htmlFor={`${id}-file`} className="block font-medium">
                  Escolher o arquivo de {DATA_IMPORT_KIND_LABELS[kind].toLowerCase()}
                </label>
                <Input
                  id={`${id}-file`}
                  type="file"
                  accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  disabled={busy || !!blocked}
                  aria-describedby={error ? `${id}-error` : undefined}
                  onChange={(event) => {
                    const next = event.target.files?.[0] ?? null;
                    setFile(next);
                    setError(next ? importFileProblem(next) : null);
                    setNotice("");
                  }}
                />
                {blocked && <p className="text-muted-foreground">{blocked}</p>}
                <Button type="submit" disabled={!file || busy || !!blocked} aria-busy={busy}>
                  {busy ? "Enviando…" : "Enviar"}
                </Button>
              </form>
            )}
          </>
        )}
      </CardContent>
      {dialog && (
        <ImportConfirmation
          action={dialog.action}
          allowed={!!item && item.id === dialog.item.id && item.can[dialog.action]}
          returnTo={returnTo}
          description={
            dialog.action === "confirm"
              ? `Cadastra ${number(dialog.item.preview?.created ?? 0)} ${DATA_IMPORT_KIND_LABELS[kind].toLowerCase()} novos pelo sistema. O que já existe não muda. Não dá para desfazer pela tela.`
              : "Descarta a planilha. Nada foi cadastrado."
          }
          onClose={() => {
            if (!returnTo.current?.isConnected) returnTo.current = heading.current;
            setDialog(null);
          }}
          onConfirm={async () => {
            setBusy(true);
            try {
              const next =
                dialog.action === "confirm"
                  ? await data.confirm(dialog.item.id, dialog.key)
                  : await data.cancel(dialog.item.id);
              onChange(kind, next);
              setError(null);
              setNotice(
                next.status === "done"
                  ? "Cadastro concluído."
                  : dialog.action === "cancel"
                    ? "Importação cancelada."
                    : "Cadastro iniciado.",
              );
              returnTo.current = heading.current;
            } catch (cause) {
              // Uma recusa definitiva pode indicar prévia vencida ou ação de outro administrador.
              // Falhas de transporte mantêm a mesma tentativa e a chave para repetição.
              if (
                cause instanceof ProblemError &&
                ["data_import.not_ready", "data_import.not_cancelable", "data_import.not_owner"].includes(cause.code)
              ) {
                try {
                  onChange(kind, await data.get(dialog.item.id));
                } catch {
                  /* Preserva a mensagem da ação original se a releitura falhar. */
                }
              }
              throw cause;
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
    </Card>
  );
}
