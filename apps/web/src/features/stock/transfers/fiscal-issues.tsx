"use client";
import { useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { SupplyBadge } from "@/features/purchases/shared";
import { Field, Modal, Section, Stamp } from "../shared";
import { plural, TransferForm, useTransfers } from "./shared";

/** O tamanho da pendência: as doses e quantos insumos diferentes foram atingidos. */
export const issueSize = (issue: Pick<C.StockTransferFiscalIssue, "doses" | "consumables">) =>
  [
    issue.doses > 0 && plural(issue.doses, "dose", "doses"),
    issue.consumables > 0 && plural(issue.consumables, "insumo", "insumos"),
  ]
    .filter(Boolean)
    .join(" e ");

/** Pendências fiscais da transferência (ADR-0054): o que deixou a nota diferente da mercadoria e como foi ajustada. */
export function FiscalIssues({
  transfer: t,
  onSaved,
  onReload,
}: {
  transfer: C.StockTransfer;
  onSaved: () => void;
  onReload: () => void;
}) {
  const [selected, setSelected] = useState<C.StockTransferFiscalIssue>();
  if (!t.fiscalIssues.length) return null;
  return (
    <Section title="Pendências fiscais">
      <ul className="divide-y text-sm">
        {t.fiscalIssues.map((issue) => (
          <li key={issue.id} className="space-y-2 py-3 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-medium">
                {C.STOCK_TRANSFER_FISCAL_ISSUE_KIND_LABELS[issue.kind]}: {issueSize(issue)}
              </p>
              <SupplyBadge warning={!issue.resolved}>{issue.resolved ? "Encerrada" : "Nota a ajustar"}</SupplyBadge>
            </div>
            <p className="text-muted-foreground">
              Aberta por <Stamp value={issue.opened} />
            </p>
            {issue.resolved ? (
              <>
                <p>
                  {C.STOCK_TRANSFER_FISCAL_RESOLUTION_LABELS[issue.resolved.resolution]} ·{" "}
                  <Stamp value={issue.resolved} />
                </p>
                {issue.resolved.nfeKey && <p className="break-all">Chave da nota: {issue.resolved.nfeKey}</p>}
                {issue.resolved.note && <p>{issue.resolved.note}</p>}
              </>
            ) : (
              t.can.adjustNote && (
                <Button variant="outline" onClick={() => setSelected(issue)}>
                  Registrar o ajuste da nota
                </Button>
              )
            )}
          </li>
        ))}
      </ul>
      {selected && (
        <Modal
          title="Registrar o ajuste da nota"
          description="Diga como a nota foi ajustada no emissor. O CRM só registra: não cancela nem emite nota."
          onClose={() => setSelected(undefined)}
        >
          <ResolveIssue transfer={t} issue={selected} onSaved={onSaved} onReload={onReload} />
        </Modal>
      )}
    </Section>
  );
}

const needsNote = (resolution: unknown) => C.FISCAL_RESOLUTIONS_WITH_NOTE.some((r) => r === resolution);
/** A chave só vale para o ajuste feito com outra nota: a digitada antes de trocar a opção não vai junto. */
const schema = z.preprocess((value) => {
  const v = value as Record<string, unknown>;
  return needsNote(v.resolution) ? v : { ...v, nfeKey: null };
}, C.StockTransferFiscalIssueResolveSchema);

function ResolveIssue({
  transfer,
  issue,
  onSaved,
  onReload,
}: {
  transfer: C.StockTransfer;
  issue: C.StockTransferFiscalIssue;
  onSaved: () => void;
  onReload: () => void;
}) {
  const data = useTransfers();
  return (
    <TransferForm
      schema={schema}
      defaults={{ resolution: "", nfeKey: "", note: "" }}
      label="Encerrar a pendência"
      onReload={onReload}
      onSave={async (value) => {
        await data.resolveFiscalIssue(transfer.id, issue.id, value);
        onSaved();
      }}
    >
      <p className="text-sm font-medium">
        {C.STOCK_TRANSFER_FISCAL_ISSUE_KIND_LABELS[issue.kind]}: {issueSize(issue)}
      </p>
      <ResolveFields />
    </TransferForm>
  );
}

function ResolveFields() {
  const { control } = useFormContext();
  const resolution = useWatch({ control, name: "resolution" }) as string;
  const options = Object.fromEntries(
    C.STOCK_TRANSFER_FISCAL_RESOLUTIONS.map((r) => [r, C.STOCK_TRANSFER_FISCAL_RESOLUTION_LABELS[r]]),
  );
  return (
    <>
      <Field name="resolution" label="Como a nota foi ajustada" options={options} required />
      {needsNote(resolution) && (
        <Field name="nfeKey" label="Chave da nota de ajuste" required format={(s) => s.replace(/\s/g, "")} />
      )}
      <Field
        name="note"
        label={resolution === "other" ? "Explicação" : "Observação (opcional)"}
        type="textarea"
        required={resolution === "other"}
      />
    </>
  );
}
