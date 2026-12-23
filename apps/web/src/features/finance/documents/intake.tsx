"use client";
import { CameraIcon, CheckIcon, FileUpIcon, LoaderCircleIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProblemError } from "@/lib/api/problem";
import { DOCUMENT_INPUT_ACCEPT, type DocumentReadingStage } from "../document-reading-data";

/** Escolher, arrastar ou fotografar. A leitura começa sozinha com o arquivo escolhido. */
export function DocumentIntake({ status, onFile }: { status?: C.DocumentReadingStatus; onFile: (file: File) => void }) {
  const [over, setOver] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const help = useId();
  const pick = (input: HTMLInputElement) => {
    const chosen = input.files?.[0];
    input.value = "";
    if (chosen) onFile(chosen);
  };
  const aiReads = !!status?.aiEnabled && status.usedThisMonth < status.monthlyLimit;
  return (
    <div
      data-over={over || undefined}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        const dropped = event.dataTransfer.files[0];
        if (dropped) onFile(dropped);
      }}
      className="flex min-w-0 flex-col items-center gap-4 rounded-xl border-2 border-dashed p-6 text-center transition-colors data-over:border-primary data-over:bg-primary/5 motion-reduce:transition-none sm:p-10"
    >
      <span className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
        <FileUpIcon aria-hidden="true" className="size-6" />
      </span>
      <div className="space-y-1">
        <p className="text-base font-semibold">Solte aqui o boleto, a conta ou a nota</p>
        <p id={help} className="text-sm text-muted-foreground">
          PDF, foto (JPG, PNG ou WebP) ou o XML da nota, com uma ou mais páginas.
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button type="button" aria-describedby={help} onClick={() => file.current?.click()}>
          Escolher arquivo
        </Button>
        <Button type="button" variant="outline" className="pointer-fine:hidden" onClick={() => camera.current?.click()}>
          <CameraIcon aria-hidden="true" />
          Tirar foto
        </Button>
      </div>
      <input
        ref={file}
        type="file"
        className="hidden"
        accept={DOCUMENT_INPUT_ACCEPT}
        aria-label="Arquivo do documento"
        onChange={(event) => pick(event.target)}
      />
      <input
        ref={camera}
        type="file"
        className="hidden"
        accept="image/*"
        capture="environment"
        aria-label="Foto do documento"
        onChange={(event) => pick(event.target)}
      />
      {status?.aiEnabled && !aiReads && (
        <p className="max-w-md text-sm text-muted-foreground">
          A leitura de fotos e PDFs escaneados com inteligência artificial chegou ao limite deste mês.
        </p>
      )}
      {status && !status.ocrEnabled && !aiReads && (
        <p className="max-w-md text-sm text-muted-foreground">
          Do PDF, o sistema lê todos os campos. Da foto e da página escaneada, lê o código de barras, com o valor e o
          vencimento; o resto você completa.
        </p>
      )}
    </div>
  );
}

const STAGES = [
  ["sending", "Enviando"],
  ["reading", "Lendo"],
  ["ready", "Pronto para conferir"],
] as const;

/** As etapas reais: o envio termina quando o último byte sai, e a leitura, quando a resposta chega. */
export function ReadingStages({
  stage,
  fileName,
  onCancel,
}: {
  stage: DocumentReadingStage;
  fileName: string;
  onCancel: () => void;
}) {
  const at = STAGES.findIndex(([key]) => key === stage);
  return (
    <div className="space-y-6 rounded-xl border p-6 text-center sm:p-10">
      <p role="status" className="text-base font-semibold">
        {STAGES[at]![1]}…
      </p>
      <p className="mx-auto max-w-md truncate text-sm text-muted-foreground">{fileName}</p>
      <ol aria-label="Etapas da leitura" className="mx-auto flex max-w-md flex-wrap justify-center gap-x-6 gap-y-3">
        {STAGES.map(([key, label], i) => (
          <li
            key={key}
            aria-current={i === at ? "step" : undefined}
            className={`flex items-center gap-2 text-sm ${i > at ? "text-muted-foreground" : "font-medium"}`}
          >
            {i < at ? (
              <CheckIcon aria-hidden="true" className="size-4 text-success" />
            ) : i === at ? (
              <LoaderCircleIcon aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <span aria-hidden="true" className="size-2 rounded-full bg-current opacity-40" />
            )}
            {label}
          </li>
        ))}
      </ol>
      <Button type="button" variant="outline" onClick={onCancel}>
        Cancelar
      </Button>
    </div>
  );
}

/** Do motivo mais certo ao mais genérico. */
const FAILURE_REASONS = [
  "pdf_password",
  "file_damaged",
  "pdf_without_text",
  "pdf_unreadable",
  "ocr_unavailable",
  "illegible",
  "ocr_disabled",
  "code_invalid",
  "ai_unavailable",
  "nothing_found",
] as const satisfies readonly C.DocumentReadingWarning[];

/** O motivo quando nada útil saiu do documento; nulo quando há o que conferir. */
export function readingFailure(draft: C.FinanceTitleDocumentDraft): string | null {
  if (draft.filled.some((f) => f !== "categoryId") || draft.parcels.length > 0) return null;
  const reason = FAILURE_REASONS.find((w) => draft.reading.warnings.includes(w)) ?? "nothing_found";
  return reason === "ocr_disabled"
    ? "Não achamos o código de barras nesta imagem, e a leitura do texto de fotos não está ligada. Tente uma foto mais de perto, reta e com luz, ou o PDF."
    : C.DOCUMENT_READING_WARNING_LABELS[reason];
}

export function readingErrorMessage(error: unknown): string {
  if (error instanceof ProblemError)
    return error.code === "document.file_invalid" && error.problem.detail
      ? error.problem.detail
      : error.code === "internal_error"
        ? "A leitura não respondeu. O arquivo continua aqui: tente de novo ou preencha à mão."
        : C.problemCodeInfo(error.code).message;
  return "A leitura não respondeu. O arquivo continua aqui: tente de novo ou preencha à mão.";
}

export function ReadingFailure({
  reason,
  onRetry,
  onChange,
  onManual,
  onBoleto,
}: {
  reason: string;
  /** Sem o arquivo (recusado antes de enviar), não há o que tentar de novo. */
  onRetry?: () => void;
  onChange: () => void;
  onManual: () => void;
  /** O papel é um boleto: a pessoa preenche ao lado dele e escolhe a nota. */
  onBoleto?: () => void;
}) {
  return (
    <div className="space-y-4 rounded-xl border p-6">
      <h3 className="text-base font-semibold">Não foi possível ler o documento</h3>
      <p role="alert" className="text-sm">
        {reason}
      </p>
      <div className="flex flex-wrap gap-2">
        {onRetry && <Button onClick={onRetry}>Tentar novamente</Button>}
        {onBoleto && (
          <Button variant="outline" onClick={onBoleto}>
            É um boleto: conferir e vincular
          </Button>
        )}
        <Button variant={onRetry ? "outline" : "default"} onClick={onChange}>
          Trocar arquivo
        </Button>
        <Button variant="outline" onClick={onManual}>
          Preencher manualmente
        </Button>
      </div>
    </div>
  );
}
