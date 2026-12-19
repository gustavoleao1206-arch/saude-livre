"use client";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import { useFormContext } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { FormField } from "@/components/ds/form-field";
import { formatDate } from "@/lib/format";
import { SupplyForm } from "@/features/sales/form-errors";
import { DocumentContent } from "./note-content";
import { FiscalDownloads } from "./downloads";
import {
  FiscalPage,
  FiscalBadges,
  useFiscal,
  useLoad,
  LoadState,
  Section,
  Result,
  SupplyError,
  Modal,
  Field,
  dateTime,
  formatMoney,
  rateLabel,
} from "./shared";
export function FiscalDetailPage({ id }: { id: string }) {
  return (
    <FiscalPage title="Detalhes da nota fiscal">
      <FiscalDetail key={id} id={id} />
    </FiscalPage>
  );
}
function CancellationReason() {
  const { control, watch } = useFormContext();
  const reason = String(watch("reason") ?? "");
  return (
    <FormField
      control={control}
      name="reason"
      label="Motivo do cancelamento"
      help={`${reason.trim().length}/255 caracteres. Informe de 15 a 255 caracteres.`}
    >
      {(field, a11y) => <Textarea {...field} {...a11y} value={reason} maxLength={255} rows={4} />}
    </FormField>
  );
}
function FiscalDetail({ id }: { id: string }) {
  const { api, canWriteAt, session } = useFiscal();
  const state = useLoad(useCallback(() => api.document(id), [api, id]));
  const [cancelling, setCancelling] = useState(false);
  const [busy, setBusy] = useState(false);
  const latch = useRef(false);
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState("");
  const d = state.data;
  const canWrite = d ? canWriteAt(d.unit.id) : false;
  const timezone = session.units.find((u) => u.id === d?.unit.id)?.timezone ?? "America/Maceio";
  const [reviewedId, setReviewedId] = useState<string | null>(null);
  const review = d?.rejection?.code === "NFSE-FILA-ANTIGA";
  const consult = d?.rejection?.code === "NFSE-CONFERIR";
  // A dose foi estornada antes de emitir: a nota só volta, sozinha, se ela for aplicada de novo.
  const reversed = d?.status === "rejected" && !!d.dose && !d.dose.appliedOn;
  async function retry() {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    setMessage("");
    try {
      await api.retry(id, review && reviewedId === id);
      setReviewedId(null);
      setMessage(
        consult ? "Consulta da DPS encaminhada. Aguarde o resultado do emissor." : "Nota reenviada para a fila.",
      );
      state.reload();
    } catch (e) {
      setError(e);
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <LoadState state={state} />
      <SupplyError error={error} />
      <Result focusKey={message}>{message}</Result>
      <Button variant="outline" disabled={state.loading || busy} onClick={state.reload}>
        Atualizar
      </Button>
      {d && (
        <>
          <DocumentContent id={id} revision={`${d.status}:${d.attempts}`} />
          <Section title={`Nota ${d.number ?? "sem número"}`}>
            <FiscalBadges document={d} />
            {d.review && (
              <p className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm text-warning">
                {C.FISCAL_NOTE_REVIEW_LABELS[d.review]}. Nada é cancelado sozinho: se a nota não vale mais, cancele-a e
                emita outra pela venda.
              </p>
            )}
            <dl className="grid min-w-0 gap-4 text-sm sm:grid-cols-2 [&_dt]:text-muted-foreground [&_dd]:mt-1 [&_dd]:font-medium">
              <div>
                <dt>CNPJ</dt>
                <dd>
                  {d.legalEntity.corporateName} · {C.formatCnpj(d.legalEntity.cnpj)}
                </dd>
              </div>
              <div>
                <dt>Unidade</dt>
                <dd>{d.unit.name}</dd>
              </div>
              <div>
                <dt>Tomador</dt>
                <dd>{d.taker.name}</dd>
              </div>
              <div>
                <dt>Venda</dt>
                <dd>
                  <Link className="underline" href={`/vendas/${d.sale.id}`}>
                    {d.sale.number ?? "Sem número"}
                  </Link>
                </dd>
              </div>
              {d.dose && (
                <div>
                  <dt>Dose do pacote</dt>
                  <dd>
                    {d.dose.vaccine} ·{" "}
                    {d.dose.appliedOn ? `aplicada em ${formatDate(d.dose.appliedOn)}` : "aplicação estornada"}
                  </dd>
                </div>
              )}
              <div>
                <dt>Valor</dt>
                <dd>{formatMoney(d.amount)}</dd>
              </div>
              {(["iss", "cbs", "ibs"] as const).map((tax) => (
                <div key={tax}>
                  <dt>{tax.toUpperCase()}</dt>
                  <dd>
                    {formatMoney(d[`${tax}Amount`])} · Alíquota {rateLabel(d[`${tax}Rate`])}
                  </dd>
                </div>
              ))}
              <div>
                <dt>Código do serviço</dt>
                <dd>{d.serviceCode}</dd>
              </div>
              <div>
                <dt>Data de emissão</dt>
                <dd>{d.issuedAt ? dateTime(d.issuedAt, timezone) : "Ainda não emitida"}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt>Chave de acesso</dt>
                <dd className="break-all">{d.accessKey ?? "Ainda não disponível"}</dd>
              </div>
              <div>
                <dt>Tentativas</dt>
                <dd>{new Intl.NumberFormat("pt-BR").format(d.attempts)}</dd>
              </div>
            </dl>
          </Section>
          <FiscalDownloads document={d} />
          {d.rejection && (
            <Section title="Rejeição">
              <p className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {d.rejection.code} · {d.rejection.message}
              </p>
            </Section>
          )}
          {d.cancelled && (
            <Section title="Cancelamento">
              <p>
                {d.cancelled.name} · {dateTime(d.cancelled.at, timezone)}
              </p>
              <p className="whitespace-pre-wrap break-words">{d.cancelled.reason}</p>
            </Section>
          )}
          {canWrite && (
            <div className="space-y-3">
              {d.status === "rejected" && !reversed && (
                <>
                  {review ? (
                    <label className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1 size-4 shrink-0"
                        checked={reviewedId === id}
                        onChange={(e) => setReviewedId(e.target.checked ? id : null)}
                      />
                      Conferi a competência e o canal deste CNPJ. Não há outra nota emitida para esta venda.
                    </label>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {consult
                        ? "A consulta preserva a DPS e não emite uma nova nota."
                        : "A nota volta para a fila com a configuração fiscal do CNPJ e o valor que a venda tem agora"}
                    </p>
                  )}
                  <Button
                    disabled={busy || state.loading || (review && reviewedId !== id)}
                    onClick={() => void retry()}
                  >
                    {consult ? "Consultar DPS" : review ? "Liberar esta nota" : "Reenviar"}
                  </Button>
                </>
              )}
              {d.status === "authorized" && (
                <Button variant="outline" disabled={state.loading} onClick={() => setCancelling(true)}>
                  Cancelar nota
                </Button>
              )}
            </div>
          )}
          {canWrite && cancelling && (
            <Modal
              title="Cancelar nota"
              onClose={() => setCancelling(false)}
              description="Informe o motivo. O cancelamento ficará registrado no histórico da nota."
            >
              <div className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
                <SupplyForm
                  schema={C.FiscalDocumentCancelRequestSchema}
                  defaults={{ reason: "", reasonCode: "9" }}
                  label="Confirmar cancelamento"
                  onSave={async (input) => {
                    await api.cancel(id, input);
                    setCancelling(false);
                    setMessage("Nota cancelada.");
                    state.reload();
                  }}
                >
                  <Field name="reasonCode" label="Motivo no padrão nacional" options={C.FISCAL_CANCEL_REASON_LABELS} />
                  <CancellationReason />
                </SupplyForm>
              </div>
            </Modal>
          )}
        </>
      )}
    </>
  );
}
