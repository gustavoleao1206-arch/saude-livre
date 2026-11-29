"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useHydrated } from "@/hooks/use-hydrated";
import { ProblemError, problemFieldErrors } from "@/lib/api/problem";
import { formatDate } from "@/lib/format";
import { SupplyBadge } from "@/features/purchases/shared";
import { useFiscal, useLoad, LoadState, Modal, Result, dateTime } from "./shared";

// Somente textos do catálogo: nunca renderiza erros do leitor, conteúdo do arquivo ou detalhes que possam conter credenciais.
function safeError(error: unknown) {
  return C.problemCodeInfo(error instanceof ProblemError ? error.code : "internal_error").message;
}

export function CertificateCard({
  legalEntityId,
  open,
  onOpen,
  onClose,
  onChanged,
}: {
  legalEntityId: string;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { api, timezone } = useFiscal();
  const state = useLoad(useCallback(() => api.certificate(legalEntityId), [api, legalEntityId]));
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const latch = useRef(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const certificate = state.data?.certificate;
  function changed(message: string) {
    setMessage(message);
    state.reload();
    onChanged();
  }
  async function remove() {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setError("");
    try {
      await api.removeCertificate(legalEntityId);
      setRemoving(false);
      changed("Certificado removido.");
    } catch (error) {
      setError(safeError(error));
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  return (
    <section aria-label="Certificado digital A1" className="min-w-0 space-y-4 border-t pt-5">
      <h3 className="font-semibold">Certificado digital A1</h3>
      <Result focusKey={message}>{message}</Result>
      <LoadState state={state} />
      {state.data && !certificate && <p>Nenhum certificado enviado. Necessário para o emissor nacional.</p>}
      {certificate && (
        <>
          <SupplyBadge warning={certificate.expiresInDays <= C.FISCAL_CERTIFICATE_EXPIRING_DAYS}>
            {C.FISCAL_CERTIFICATE_STATUS_LABELS[certificate.status]}
          </SupplyBadge>
          {certificate.expiresInDays <= C.FISCAL_CERTIFICATE_EXPIRING_DAYS && (
            <p
              role="status"
              className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm font-medium text-danger"
            >
              {certificate.expiresInDays < 0
                ? "Certificado vencido. Envie um novo certificado para voltar a emitir."
                : `Certificado vence em ${certificate.expiresInDays} dia(s). Troque antes do vencimento.`}
            </p>
          )}
          <dl className="grid min-w-0 gap-4 text-sm sm:grid-cols-2 [&_dt]:text-muted-foreground [&_dd]:mt-1 [&_dd]:[overflow-wrap:anywhere]">
            <div>
              <dt>Titular</dt>
              <dd>{certificate.subjectName}</dd>
            </div>
            <div>
              <dt>Emissora</dt>
              <dd>{certificate.issuerName}</dd>
            </div>
            <div>
              <dt>CNPJ do certificado</dt>
              <dd>{C.formatCnpj(certificate.cnpj)}</dd>
            </div>
            <div>
              <dt>Número de série</dt>
              <dd>{certificate.serialNumber}</dd>
            </div>
            <div>
              <dt>Validade</dt>
              <dd>
                {formatDate(certificate.notBefore)} a {formatDate(certificate.notAfter)}
              </dd>
            </div>
            <div>
              <dt>Enviado por</dt>
              <dd>
                {certificate.uploaded.name} · {dateTime(certificate.uploaded.at, timezone)}
              </dd>
            </div>
          </dl>
        </>
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="button" variant="outline" disabled={state.loading || busy} onClick={onOpen}>
          {certificate ? "Trocar certificado" : "Enviar certificado"}
        </Button>
        {certificate && (
          <Button
            type="button"
            variant="outline"
            disabled={state.loading || busy}
            onClick={() => {
              setError("");
              setRemoving(true);
            }}
          >
            Remover certificado
          </Button>
        )}
      </div>
      {open && (
        <CertificateUpload
          legalEntityId={legalEntityId}
          replacing={Boolean(certificate)}
          onClose={onClose}
          onSuccess={(stillOpen) => {
            if (stillOpen) onClose();
            changed(certificate ? "Certificado trocado com sucesso." : "Certificado enviado com sucesso.");
          }}
        />
      )}
      {removing && (
        <Modal
          title="Remover certificado"
          description="O emissor nacional deste CNPJ para de emitir até um novo certificado ser enviado."
          onClose={() => {
            if (!busy) setRemoving(false);
          }}
        >
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          <Button type="button" loading={busy} disabled={busy} onClick={() => void remove()}>
            Confirmar remoção
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setRemoving(false)}>
            Manter certificado
          </Button>
        </Modal>
      )}
    </section>
  );
}

function CertificateUpload({
  legalEntityId,
  replacing,
  onClose,
  onSuccess,
}: {
  legalEntityId: string;
  replacing: boolean;
  onClose: () => void;
  onSuccess: (stillOpen: boolean) => void;
}) {
  const { api } = useFiscal();
  const hydrated = useHydrated();
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const reader = useRef<FileReader | null>(null);
  const live = useRef(true);
  const latch = useRef(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      reader.current?.abort();
      reader.current = null;
    };
  }, []);
  function clearSecrets() {
    setFile(null);
    setPassword("");
    if (fileInput.current) fileInput.current.value = "";
    if (passwordInput.current) passwordInput.current.value = "";
  }
  function close() {
    live.current = false;
    reader.current?.abort();
    clearSecrets();
    onClose();
  }
  async function submit() {
    if (latch.current) return;
    const validation: Record<string, string> = {};
    if (!file) validation.pfxBase64 = "Selecione o arquivo do certificado.";
    else if (file.size > C.FISCAL_CERTIFICATE_MAX_BYTES)
      validation.pfxBase64 = "O arquivo passa de 64 KB. Selecione um certificado A1 menor.";
    if (!password) validation.password = "Informe a senha do certificado.";
    setErrors(validation);
    if (Object.keys(validation).length) {
      (validation.pfxBase64 ? fileInput : passwordInput).current?.focus();
      return;
    }
    latch.current = true;
    setBusy(true);
    let selected: File | null = file;
    let secret = password;
    let pfxBase64 = "";
    clearSecrets();
    try {
      pfxBase64 = await new Promise<string>((resolve, reject) => {
        const current = new FileReader();
        reader.current = current;
        current.onload = () => resolve(String(current.result).split(",")[1] ?? "");
        current.onerror = current.onabort = () => reject(new Error("Falha ao ler certificado"));
        current.readAsDataURL(selected!);
      });
      reader.current = null;
      selected = null;
      if (!live.current) return;
      const request = api.uploadCertificate(legalEntityId, { pfxBase64, password: secret });
      pfxBase64 = "";
      secret = "";
      await request;
      onSuccess(live.current);
    } catch (error) {
      if (live.current) {
        clearSecrets();
        const fields = problemFieldErrors(error).filter(({ path }) => path === "pfxBase64" || path === "password");
        setErrors(
          Object.fromEntries((fields.length ? fields : [{ path: "root" }]).map(({ path }) => [path, safeError(error)])),
        );
        (fields[0]?.path === "password" ? passwordInput : fileInput).current?.focus();
      }
    } finally {
      selected = null;
      secret = "";
      pfxBase64 = "";
      reader.current = null;
      latch.current = false;
      if (live.current) setBusy(false);
    }
  }
  return (
    <Modal
      title={replacing ? "Trocar certificado A1" : "Enviar certificado A1"}
      description="O arquivo e a senha são guardados cifrados e nunca são mostrados de novo."
      onClose={close}
    >
      <form
        method="post"
        noValidate
        className="min-w-0 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {errors.root && (
          <p role="alert" className="text-sm text-danger">
            {errors.root}
          </p>
        )}
        <div className="space-y-2">
          <Label htmlFor={`${id}-file`}>Arquivo do certificado A1</Label>
          <Input
            ref={fileInput}
            id={`${id}-file`}
            type="file"
            accept=".pfx,.p12"
            disabled={busy}
            aria-invalid={Boolean(errors.pfxBase64)}
            aria-describedby={`${id}-file-help ${id}-file-error`}
            onChange={(event) => {
              const selected = event.target.files?.[0] ?? null;
              if (selected && selected.size > C.FISCAL_CERTIFICATE_MAX_BYTES) {
                setFile(null);
                event.target.value = "";
                setErrors({ pfxBase64: "O arquivo passa de 64 KB. Selecione um certificado A1 menor." });
              } else {
                setFile(selected);
                setErrors({});
              }
            }}
          />
          <p id={`${id}-file-help`} className="text-sm text-muted-foreground">
            Arquivo .pfx ou .p12, até 64 KB.
          </p>
          <p id={`${id}-file-error`} role={errors.pfxBase64 ? "alert" : undefined} className="text-sm text-danger">
            {errors.pfxBase64}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-password`}>Senha do certificado</Label>
          <Input
            ref={passwordInput}
            id={`${id}-password`}
            type="password"
            autoComplete="new-password"
            value={password}
            disabled={busy}
            aria-invalid={Boolean(errors.password)}
            aria-describedby={`${id}-password-error`}
            onChange={(event) => setPassword(event.target.value)}
          />
          <p id={`${id}-password-error`} role={errors.password ? "alert" : undefined} className="text-sm text-danger">
            {errors.password}
          </p>
        </div>
        {busy && <p role="status">Enviando certificado…</p>}
        <Button type="submit" disabled={!hydrated || busy} loading={busy}>
          Confirmar envio
        </Button>
        <Button type="button" variant="outline" onClick={close}>
          Fechar envio
        </Button>
      </form>
    </Modal>
  );
}
