"use client";
import { useCallback, useState } from "react";
import { FileText } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { plural, Problem, RowsLoading } from "@/features/finance/workspace/ui";
import { dateTime, Modal, Stamp, useCommerce, useLoad } from "@/features/sales/shared";
import { PdfViewer } from "./pdf-viewer";

const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024)).toLocaleString("pt-BR")} KB`
    : `${(bytes / 1024 / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`;

/** Os PDFs guardados: abrir pede a gestão das empresas, e cada abertura fica na auditoria. */
export function Documents({ of, id }: { of: "company" | "contract"; id: string }) {
  const { companies } = useCommerce();
  const state = useLoad(
    useCallback(() => companies[of === "company" ? "companyDocuments" : "contractDocuments"](id), [companies, of, id]),
  );
  const [opened, setOpened] = useState<C.ContractDocument | null>(null);
  const list = state.data;
  return (
    <div>
      {state.error ? (
        <div className="p-4">
          <Problem state={state} />
        </div>
      ) : null}
      {!list && !state.error && <RowsLoading rows={2} />}
      {list?.items.length === 0 && (
        <p className="p-4 text-sm text-muted-foreground">
          Nenhum PDF guardado. Os contratos importados ficam aqui, com os anexos.
        </p>
      )}
      <ul className="divide-y">
        {list?.items.map(({ document: d, contractNumber }) => (
          <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-sm">
            <FileText className="size-5 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0 flex-1 basis-40">
              <p className="font-medium break-words">{d.fileName}</p>
              <p className="text-xs text-muted-foreground">
                {[
                  C.CONTRACT_DOCUMENT_KIND_LABELS[d.kind],
                  of === "company" && `contrato nº ${contractNumber}`,
                  d.pages > 0 && plural(d.pages, "página", "páginas"),
                  size(d.sizeBytes),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <p className="text-xs text-muted-foreground">
                <Stamp value={d.uploaded} />
              </p>
            </div>
            {list.canOpen && (
              <Button
                variant="outline"
                size="sm"
                className="h-9 px-3"
                aria-label={`Abrir ${d.fileName}`}
                onClick={() => setOpened(d)}
              >
                Abrir
              </Button>
            )}
          </li>
        ))}
      </ul>
      {opened && <DocumentDialog document={opened} onClose={() => setOpened(null)} />}
    </div>
  );
}
function DocumentDialog({ document: d, onClose }: { document: C.ContractDocument; onClose: () => void }) {
  const { companies } = useCommerce();
  return (
    <Modal wide title={d.fileName} description={C.CONTRACT_DOCUMENT_KIND_LABELS[d.kind]} onClose={onClose}>
      <PdfViewer
        className="h-[72dvh]"
        name={d.fileName}
        load={useCallback(() => companies.documentFile(d.id), [companies, d.id])}
      />
    </Modal>
  );
}

/** O que foi feito, quando e por quem, sem os valores. */
export function History({ of, id, refresh }: { of: "company" | "contract"; id: string; refresh: number }) {
  const { companies, timezone } = useCommerce();
  const [all, setAll] = useState(false);
  const state = useLoad(
    useCallback(
      () => companies[of === "company" ? "companyHistory" : "contractHistory"](id),
      // `refresh` muda depois de cada operação na ficha: o histórico acompanha.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [companies, of, id, refresh],
    ),
  );
  const items = state.data?.items ?? [];
  return (
    <div className="p-4">
      <Problem state={state} />
      {!state.data && !state.error && <RowsLoading rows={2} />}
      {state.data && items.length === 0 && <p className="text-sm text-muted-foreground">Nada registrado ainda.</p>}
      <ol className="space-y-3">
        {(all ? items : items.slice(0, 6)).map((h) => (
          <li key={h.id} className="relative border-l-2 pl-3 text-sm">
            <p className="font-medium">
              {h.action}
              {of === "company" && h.contractNumber !== null && (
                <span className="font-normal text-muted-foreground"> · contrato nº {h.contractNumber}</span>
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              {h.userName ?? "Sistema"} · {dateTime(h.at, timezone)}
            </p>
          </li>
        ))}
      </ol>
      {items.length > 6 && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-3 h-9 px-2"
          aria-expanded={all}
          onClick={() => setAll((v) => !v)}
        >
          {all ? "Mostrar menos" : `Ver tudo (${items.length})`}
        </Button>
      )}
    </div>
  );
}
