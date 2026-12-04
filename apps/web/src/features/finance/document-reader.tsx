"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { ProblemError } from "@/lib/api/problem";
import { createDocumentReadingData, DOCUMENT_INPUT_ACCEPT, documentFileProblem } from "./document-reading-data";

export function useDocumentReadingStatus(enabled = true) {
  const session = useSession();
  const data = useMemo(() => {
    const unitId =
      session.networkPermissions.includes("finance.write") || session.permissions.includes("finance.write")
        ? session.activeUnitId
        : (session.units.find((unit) => unit.permissions?.includes("finance.write"))?.id ?? session.activeUnitId);
    return createDocumentReadingData({ ...session, activeUnitId: unitId });
  }, [session]);
  const [result, setResult] = useState<{ data: typeof data; status: C.DocumentReadingStatus }>();
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void data.status().then(
      (status) => {
        if (current) setResult({ data, status });
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [data, enabled]);
  return enabled && result?.data === data ? result.status : undefined;
}

/** Arquivo e rascunho ficam apenas na memória desta tela. A fachada também lê o código na foto. */
export function DocumentReader({
  label = "Ler documento",
  disabled = false,
  unitId,
  onRead,
  onManual,
}: {
  label?: string;
  disabled?: boolean;
  unitId?: string;
  onRead: (draft: C.FinanceTitleDocumentDraft) => void;
  onManual: () => void;
}) {
  const session = useSession();
  const data = useMemo(
    () => createDocumentReadingData(unitId ? { ...session, activeUnitId: unitId } : session),
    [session, unitId],
  );
  const status = useDocumentReadingStatus();
  const input = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const busy = useRef(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const helpId = useId();
  useEffect(
    () => () => {
      request.current++;
    },
    [data],
  );
  const limited = status && (!status.aiEnabled || status.usedThisMonth >= status.monthlyLimit);
  return (
    <div className="min-w-0 space-y-2">
      <Button
        type="button"
        variant="outline"
        disabled={disabled || reading}
        aria-describedby={helpId}
        onClick={() => input.current?.click()}
      >
        {label}
      </Button>
      <input
        ref={input}
        type="file"
        className="hidden"
        accept={DOCUMENT_INPUT_ACCEPT}
        aria-label={label}
        disabled={disabled || reading}
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file || busy.current) return;
          const problem = documentFileProblem(file);
          setError(problem ?? "");
          if (problem) return;
          const token = ++request.current;
          busy.current = true;
          setReading(true);
          try {
            const draft = await data.read(file);
            if (token === request.current) onRead(draft);
          } catch (e) {
            if (token === request.current)
              setError(
                e instanceof ProblemError
                  ? e.code === "document.file_invalid" && e.problem.detail
                    ? e.problem.detail
                    : C.problemCodeInfo(e.code).message
                  : C.problemCodeInfo("internal_error").message,
              );
          } finally {
            busy.current = false;
            if (token === request.current) setReading(false);
          }
        }}
      />
      <p id={helpId} className="max-w-xl text-sm text-muted-foreground">
        Envie o PDF ou a foto da conta, do boleto ou da nota: o sistema preenche o lançamento.
        {limited &&
          " A leitura de fotos e PDFs escaneados está limitada: o sistema lê o código do boleto e o texto do PDF."}
      </p>
      {reading && <p role="status">Lendo o documento…</p>}
      {error && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
          <Button type="button" variant="outline" onClick={onManual}>
            Preencher à mão
          </Button>
        </div>
      )}
    </div>
  );
}

export function DocumentWarnings({ draft }: { draft: C.FinanceTitleDocumentDraft }) {
  const warnings = new Set(draft.reading.warnings);
  if ((draft.installments ?? 0) > 1) warnings.add("several_installments");
  return (
    <div className="space-y-2 rounded-lg border bg-muted p-4 text-sm">
      <p>{C.DOCUMENT_KIND_LABELS[draft.reading.kind]}: confira os campos lidos antes de salvar.</p>
      {draft.reading.source === "ai" && <p>Lido com inteligência artificial: confira os valores antes de salvar.</p>}
      {warnings.size > 0 && (
        <ul className="list-disc space-y-1 pl-5">
          {[...warnings].map((w) => (
            <li key={w}>{C.DOCUMENT_READING_WARNING_LABELS[w]}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
