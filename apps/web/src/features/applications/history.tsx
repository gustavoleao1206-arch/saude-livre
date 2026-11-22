"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ApplicationRecord } from "./record";
import { ErrorNotice, Field, Modal, useApplications } from "./shared";
import "./print.css";
export function PatientApplications({ patientId, patientName }: { patientId: string; patientName: string }) {
  const session = useSession();
  return (
    <section className="surface min-w-0 space-y-4 p-4 sm:p-6">
      <h2 className="text-lg font-semibold">Vacinas aplicadas</h2>
      {session.permissions.includes("applications.read") ? (
        <History
          key={`${patientId}:${session.user.id}:${session.activeUnitId}:${session.permissions.join()}`}
          patientId={patientId}
          patientName={patientName}
        />
      ) : (
        <p className="text-sm">Você não tem permissão para consultar o histórico de aplicações nesta unidade.</p>
      )}
    </section>
  );
}
function History({ patientId, patientName }: { patientId: string; patientName: string }) {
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
  async function open() {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const response = await api.history(patientId);
      if (live.current) setItems(response.items);
    } catch (e) {
      if (live.current) setError(e);
    } finally {
      latch.current = false;
      if (live.current) setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">O acesso ao histórico de saúde é registrado na auditoria.</p>
      <ErrorNotice error={error} />
      {!items ? (
        <Button loading={busy} onClick={() => void open()}>
          Ver histórico
        </Button>
      ) : (
        <>
          <div className="flex flex-wrap gap-3">
            <Button
              variant="outline"
              onClick={() => {
                setItems(undefined);
                setError(undefined);
              }}
            >
              Ocultar histórico
            </Button>
            <Button variant="outline" onClick={() => setPrinting(true)}>
              Imprimir caderneta
            </Button>
          </div>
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
                    <Button variant="outline" onClick={() => setReversing(a)}>
                      Estornar<span className="sr-only"> {a.vaccine.name}</span>
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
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
        <PrintBooklet name={patientName} items={items} timezone={timezone} onClose={() => setPrinting(false)} />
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
function PrintBooklet({
  name,
  items,
  timezone,
  onClose,
}: {
  name: string;
  items: C.VaccineApplication[];
  timezone: string;
  onClose: () => void;
}) {
  useEffect(() => {
    document.body.classList.add("applications-printing");
    return () => document.body.classList.remove("applications-printing");
  }, []);
  const content = (
    <>
      <h2>Caderneta de vacinação</h2>
      <p>{name}</p>
      {!items.length && <p>Nenhuma vacina aplicada registrada.</p>}
      {items.map((a) => (
        <article key={a.id}>
          <ApplicationRecord application={a} timezone={timezone} />
        </article>
      ))}
    </>
  );
  return (
    <>
      <Modal
        title="Imprimir caderneta"
        description="A impressão inclui o nome da pessoa e os registros de vacinação, com os estornos identificados."
        onClose={onClose}
      >
        <p>
          {items.length} registro(s) de {name}.
        </p>
        <Button onClick={() => window.print()}>Imprimir</Button>
      </Modal>
      {createPortal(<div className="applications-booklet">{content}</div>, document.body)}
    </>
  );
}
