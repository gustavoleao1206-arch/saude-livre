"use client";
import { useEffect, useId, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProblemError } from "@/lib/api/problem";
import { saveFiscalFile } from "./data";
import { useFiscal } from "./shared";

const labels = { xml: "Baixar XML", danfse: "Baixar DANFSe (PDF)" };
const messages = {
  "fiscal.document_without_xml": "Esta nota ainda não tem o arquivo no emissor nacional. Tente de novo mais tarde.",
  "fiscal.provider_unavailable": "O emissor nacional está fora do ar agora. Tente de novo em alguns minutos.",
};

export function FiscalDownloads({ document: d }: { document: C.FiscalDocument }) {
  const { api, session } = useFiscal();
  const noticeId = useId();
  const [busy, setBusy] = useState<keyof typeof labels | null>(null);
  const [error, setError] = useState<unknown>();
  const latch = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const canRead =
    session.permissions.includes("fiscal.read") &&
    session.units.some((unit) => unit.id === d.unit.id) &&
    (session.activeUnitId === d.unit.id || session.networkPermissions.includes("fiscal.read"));
  if (
    !canRead ||
    (d.environment !== "homologation" && d.environment !== "production") ||
    (d.status !== "authorized" && d.status !== "cancelled")
  )
    return null;

  async function download(format: keyof typeof labels) {
    if (latch.current) return;
    latch.current = true;
    setBusy(format);
    setError(undefined);
    try {
      const file = await (format === "xml" ? api.downloadXml(d.id) : api.downloadDanfse(d.id));
      if (live.current) saveFiscalFile(file);
    } catch (error) {
      if (live.current) setError(error);
    } finally {
      latch.current = false;
      if (live.current) setBusy(null);
    }
  }
  const code = error instanceof ProblemError ? error.code : "internal_error";
  const message = code in messages ? messages[code as keyof typeof messages] : C.problemCodeInfo(code).message;
  return (
    <section aria-label="Arquivos da nota" className="min-w-0 space-y-3">
      {d.environment === "homologation" && (
        <p id={noticeId} className="text-sm text-muted-foreground">
          Documento de teste, sem valor fiscal.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {(["xml", "danfse"] as const).map((format) => (
          <Button
            key={format}
            type="button"
            variant="outline"
            disabled={busy !== null}
            loading={busy === format}
            className="[&_svg]:motion-reduce:animate-none"
            aria-describedby={d.environment === "homologation" ? noticeId : undefined}
            onClick={() => void download(format)}
          >
            {busy === format ? "Baixando…" : labels[format]}
          </Button>
        ))}
      </div>
      {!!error && (
        <div
          role="alert"
          className="min-w-0 space-y-2 rounded-lg border border-danger/40 bg-danger-soft p-4 text-sm whitespace-pre-wrap text-danger [overflow-wrap:anywhere]"
        >
          <p>{message}</p>
          {error instanceof ProblemError && error.problem.detail && <p>{error.problem.detail}</p>}
        </div>
      )}
    </section>
  );
}
