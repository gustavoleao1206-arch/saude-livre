"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { VaccinationCard, PrintVaccinationCard } from "./vaccination-card";
import { ApplicationRecord } from "./record";
import { ErrorNotice, Field, Modal, useApplications } from "./shared";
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
  const [items, setItems] = useState<C.VaccineApplication[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [reversing, setReversing] = useState<C.VaccineApplication>();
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
    setError(undefined);
    try {
      const response = await api.history(patient.id);
      if (live.current) setItems(response.items);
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
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">O acesso ao histórico de saúde é registrado na auditoria.</p>
      <ErrorNotice error={error} />
      <div className="flex flex-wrap gap-3">
        <Button variant="outline" loading={busy} onClick={() => void open()}>
          Atualizar
        </Button>
        <Button variant="outline" disabled={!items || busy || !!error} onClick={() => setPrinting(true)}>
          Imprimir cartão
        </Button>
      </div>
      {busy && <p role="status">Carregando histórico de aplicações…</p>}
      {items && (
        <>
          <VaccinationCard patient={patient} items={items} timezone={timezone} />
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
                    <ApplicationRecord application={a} timezone={timezone} />
                    {!a.reversed && self && (
                      <p className="text-sm text-muted-foreground">
                        Quem registrou esta aplicação não pode estorná-la. Peça a outra pessoa autorizada.
                      </p>
                    )}
                    {!a.reversed && !self && canReverse && (
                      <Button variant="outline" disabled={busy} onClick={() => setReversing(a)}>
                        Estornar<span className="sr-only"> {a.vaccine.name}</span>
                      </Button>
                    )}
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
          onDone={(updated) => {
            setItems((current) => current?.map((a) => (a.id === updated.id ? updated : a)));
            setReversing(undefined);
          }}
        />
      )}
      {printing && items && (
        <PrintVaccinationCard patient={patient} items={items} timezone={timezone} onClose={() => setPrinting(false)} />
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
  const [error, setError] = useState<unknown>();
  const [fieldError, setFieldError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const latch = useRef(false);
  return (
    <Modal
      title="Estornar aplicação"
      description={`${application.patient.name} · ${application.vaccine.name}. O registro permanece no histórico e a dose volta ao estoque e à fila.`}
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
          const parsed = C.ApplicationReversalRequestSchema.safeParse({ reason });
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
