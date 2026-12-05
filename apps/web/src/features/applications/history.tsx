"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { useCallback, useEffect, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { VaccinationCard, PrintVaccinationCard } from "./vaccination-card";
import { AdultVaccinationCard } from "./adult-vaccination-card";
import { ApplicationRecord } from "./record";
import { dateTime, ErrorNotice, Field, Modal, useApplications } from "./shared";
import { ExternalDoseForm, ExternalDoses, VoidExternalDose } from "./external-doses";
import { VaccinationStatus } from "./vaccination-status";
import "./print.css";
export function PatientApplications({ patient }: { patient: C.Patient }) {
  const session = useSession();
  if (!session.permissions.includes("applications.read") && !session.networkPermissions.includes("applications.read"))
    return null;
  return (
    <History
      key={`${patient.id}:${session.user.id}:${session.activeUnitId}:${session.permissions.join()}:${session.networkPermissions.join()}`}
      patient={patient}
    />
  );
}
function History({ patient }: { patient: C.Patient }) {
  const { api, session, timezone } = useApplications();
  const [record, setRecord] = useState<C.VaccinationRecord>();
  const items = record?.applications;
  const [registering, setRegistering] = useState(false);
  const [addingTarget, setAddingTarget] = useState<C.VaccinationCardTarget>();
  const [voiding, setVoiding] = useState<C.ExternalDose>();
  const canWrite = session.permissions.includes("applications.write");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [reversing, setReversing] = useState<C.VaccineApplication>();
  const [model, setModel] = useState(() =>
    C.defaultVaccinationCardModel(patient.birthDate, C.localDateTimeOf(new Date(), timezone).date),
  );
  const Card = model === "adult" ? AdultVaccinationCard : VaccinationCard;
  const [printing, setPrinting] = useState(false);
  const latch = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const open = useCallback(async () => {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setRecord(undefined);
    setError(undefined);
    try {
      const response = await api.record(patient.id);
      if (live.current) setRecord(response);
    } catch (e) {
      if (live.current) setError(e);
    } finally {
      latch.current = false;
      if (live.current) setBusy(false);
    }
  }, [api, patient.id]);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void open();
  }, [open]);
  return (
    <div className="min-w-0 space-y-4 [&_button]:h-auto [&_button]:min-h-10 [&_button]:max-w-full [&_button]:whitespace-normal">
      <p className="text-sm text-muted-foreground">O acesso ao histórico de saúde é registrado na auditoria.</p>
      <ErrorNotice error={error} />
      <div className="flex flex-wrap gap-3">
        {canWrite && (
          <Button disabled={busy || registering || !!voiding || !!reversing} onClick={() => setRegistering(true)}>
            Registrar dose de outro local
          </Button>
        )}
        <Button
          variant="outline"
          disabled={registering || !!voiding || !!reversing}
          loading={busy}
          onClick={() => void open()}
        >
          Atualizar
        </Button>
        <Button variant="outline" disabled={!items || busy || !!error} onClick={() => setPrinting(true)}>
          Imprimir cartão
        </Button>
      </div>
      {busy && <p role="status">Carregando histórico de aplicações…</p>}
      {record && items && (
        <>
          <VaccinationStatus status={record.status} />
          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-semibold">Modelo do cartão</legend>
            <div className="flex flex-wrap gap-2">
              {C.VACCINATION_CARD_MODELS.map((value) => (
                <Button
                  key={value}
                  type="button"
                  variant={model === value ? "default" : "outline"}
                  aria-pressed={model === value}
                  onClick={() => setModel(value)}
                >
                  {C.VACCINATION_CARD_MODEL_LABELS[value]}
                </Button>
              ))}
            </div>
          </fieldset>
          <Card
            patient={patient}
            items={items}
            externalDoses={record.externalDoses}
            timezone={timezone}
            onAdd={
              canWrite
                ? (target) => {
                    setAddingTarget(target);
                    setRegistering(true);
                  }
                : undefined
            }
          />
          <ExternalDoses doses={record.externalDoses} timezone={timezone} canWrite={canWrite} onVoid={setVoiding} />
          <section className="surface min-w-0 space-y-4 p-4 sm:p-6" aria-label="Histórico de aplicações">
            <h2 className="text-lg font-semibold">Histórico de aplicações</h2>
            {!items.length && <p>Nenhuma vacina aplicada registrada.</p>}
            <ul className="space-y-4">
              {items.map((a) => {
                const canReverse =
                  session.networkPermissions.includes("applications.reverse") ||
                  (a.unit.id === session.activeUnitId && session.permissions.includes("applications.reverse"));
                const self = a.applied.userId === session.user.id;
                return (
                  <li key={a.id} className="space-y-3 rounded-lg border p-4">
                    <ApplicationRecord application={a} timezone={timezone} onReload={() => void open()} />
                    <RecordControls
                      label={`${a.vaccine.name} · ${dateTime(a.applied.at, timezone)}`}
                      remove={{
                        onSelect: () => setReversing(a),
                        disabledReason: a.reversed
                          ? "Esta aplicação já foi estornada."
                          : self
                            ? "Quem registrou esta aplicação não pode estorná-la. Peça a outra pessoa autorizada."
                            : !canReverse
                              ? "Sem permissão para estornar aplicações nesta unidade."
                              : busy
                                ? "Aguarde o carregamento."
                                : null,
                      }}
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        </>
      )}
      {reversing && (
        <Reversal
          application={reversing}
          onClose={() => setReversing(undefined)}
          onDone={() => {
            setReversing(undefined);
            void open();
          }}
        />
      )}
      {registering && (
        <ExternalDoseForm
          patientId={patient.id}
          birthDate={patient.birthDate}
          target={addingTarget}
          onClose={() => {
            setRegistering(false);
            setAddingTarget(undefined);
          }}
          onDone={() => {
            setRegistering(false);
            setAddingTarget(undefined);
            void open();
          }}
        />
      )}
      {voiding && (
        <VoidExternalDose
          dose={voiding}
          onClose={() => setVoiding(undefined)}
          onDone={() => {
            setVoiding(undefined);
            void open();
          }}
        />
      )}
      {printing && record && items && (
        <PrintVaccinationCard
          model={model}
          patient={patient}
          items={items}
          externalDoses={record.externalDoses}
          timezone={timezone}
          onClose={() => setPrinting(false)}
        />
      )}
    </div>
  );
}
function Reversal({
  application,
  onClose,
  onDone,
}: {
  application: C.VaccineApplication;
  onClose: () => void;
  onDone: (a: C.VaccineApplication) => void;
}) {
  const { api } = useApplications();
  const [reason, setReason] = useState("");
  const [discarded, setDiscarded] = useState(false);
  const [lossReason, setLossReason] = useState<C.StockLossReason | "">("");
  const [lossError, setLossError] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [fieldError, setFieldError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const latch = useRef(false);
  return (
    <Modal
      title="Estornar aplicação"
      description={`${application.patient.name} · ${application.vaccine.name}. O registro permanece no histórico e a pessoa recupera a dose. Sem descarte, a dose volta ao lote.`}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        method="post"
        autoComplete="off"
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (latch.current) return;
          setLossError(undefined);
          if (discarded && !lossReason) {
            setLossError("Selecione o motivo da perda.");
            return;
          }
          const parsed = C.ApplicationReversalRequestSchema.safeParse({ reason, ...(discarded ? { lossReason } : {}) });
          if (!parsed.success) {
            setFieldError("Informe o motivo do estorno (de 3 a 300 caracteres).");
            setError("Revise o motivo do estorno.");
            return;
          }
          latch.current = true;
          setBusy(true);
          setError(undefined);
          setFieldError(undefined);
          try {
            onDone(await api.reverse(application.id, parsed.data));
          } catch (e) {
            setError(e);
          } finally {
            latch.current = false;
            setBusy(false);
          }
        }}
      >
        <ErrorNotice error={error} />
        <Field id="reversal-reason" label="Motivo do estorno" error={fieldError}>
          <Textarea
            id="reversal-reason"
            aria-invalid={!!fieldError}
            aria-describedby={fieldError ? "reversal-reason-error" : undefined}
            disabled={busy}
            value={reason}
            maxLength={300}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={discarded} disabled={busy} onChange={(e) => setDiscarded(e.target.checked)} />
          O produto foi descartado (não volta ao estoque)
        </label>
        {discarded && (
          <>
            <p>A pessoa recupera a dose contratada. A perda fica registrada no lote.</p>
            <Field id="loss-reason" label="Motivo da perda" error={lossError}>
              <select
                id="loss-reason"
                className="h-11 w-full rounded-lg border bg-background px-3"
                value={lossReason}
                disabled={busy}
                aria-invalid={!!lossError}
                aria-describedby={lossError ? "loss-reason-error" : undefined}
                onChange={(e) => setLossReason(e.target.value as C.StockLossReason)}
              >
                <option value="">Selecione</option>
                {C.STOCK_LOSS_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {C.STOCK_LOSS_REASON_LABELS[r]}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={busy}>
            Confirmar estorno
          </Button>
        </div>
      </form>
    </Modal>
  );
}
