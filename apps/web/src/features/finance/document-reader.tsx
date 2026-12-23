"use client";
import { useEffect, useMemo, useState } from "react";
import * as C from "@sl/contracts";
import { formatMoney } from "@/features/purchases/money";
import { useSession } from "@/lib/session/session-provider";
import { createDocumentReadingData } from "./document-reading-data";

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

export function DocumentWarnings({
  draft,
  unitShown = false,
}: {
  draft: C.FinanceTitleDocumentDraft;
  /** O aviso da outra unidade já está ao lado do campo da unidade. */
  unitShown?: boolean;
}) {
  const warnings = new Set(draft.reading.warnings);
  if ((draft.installments ?? 0) > 1) warnings.add("several_installments");
  // Vários boletos são as parcelas da nota: um aviso só.
  if (warnings.has("several_payment_codes")) warnings.delete("several_installments");
  if (unitShown) warnings.delete("payer_other_unit");
  return (
    <div className="space-y-2 rounded-lg border bg-muted p-4 text-sm">
      <p>{C.DOCUMENT_KIND_LABELS[draft.reading.kind]}: confira os campos lidos antes de salvar.</p>
      {draft.reading.source === "ai" && <p>Lido com inteligência artificial: confira os valores antes de salvar.</p>}
      {draft.reading.source === "local" && draft.method === "ocr" && (
        <p>Texto reconhecido na imagem: compare os números com o documento.</p>
      )}
      {draft.pages.total > 1 && (
        <p>
          {draft.pages.read} de {draft.pages.total} páginas lidas.
        </p>
      )}
      {draft.series && (
        <p>
          Nota {draft.documentNumber}, série {draft.series}
          {draft.documentTotal && `, total ${formatMoney(draft.documentTotal)}`}.
        </p>
      )}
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
