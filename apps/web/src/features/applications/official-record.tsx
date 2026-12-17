"use client";
import { useRef, useState } from "react";
import * as C from "@sl/contracts";
import { RiaContextFields } from "./ria-context";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { useApplications, Modal, ErrorNotice } from "./shared";
export function ApplicationOrigin({ origin }: { origin: C.ApplicationOrigin }) {
  return (
    <span>
      {origin.kind === "package"
        ? `${C.APPLICATION_ORIGIN_LABELS.package}: ${origin.packageName}`
        : C.APPLICATION_ORIGIN_LABELS.single}
    </span>
  );
}
export function OfficialRecord({
  application,
  onReload,
}: {
  application: C.VaccineApplication;
  onReload?: () => void;
}) {
  const { api, session } = useApplications();
  const [updated, setUpdated] = useState<C.VaccineApplication>();
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState(false);
  const [group, setGroup] = useState("");
  const [maternal, setMaternal] = useState("");
  const [reason, setReason] = useState("");
  const latch = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const a = updated ?? application;
  const r = a.officialRecord;
  const completion = C.RiaContextCompletionSchema.safeParse({ unitId: a.unit.id, ria: { group, maternal }, reason });
  const can =
    session.networkPermissions.includes("applications.write") ||
    (session.activeUnitId === a.unit.id && session.permissions.includes("applications.write"));
  return (
    <section className="space-y-2 break-words" aria-label="Envio oficial RNDS">
      <h3 className="font-semibold">Envio oficial (RNDS)</h3>
      <p aria-live="polite">
        {r ? (C.officialRecordNeedsReview(r) ? "A conferir" : C.officialRecordLabel(r)) : "Sem envio oficial"}
      </p>
      {r?.externalId && <p>Identificador: {r.externalId}</p>}
      {r?.status === "error" && r.error && (
        <p role="alert">
          {r.error.code}: {r.error.message}
        </p>
      )}
      {r?.cancellation && (
        <div>
          <p>
            Cancelamento:{" "}
            {C.officialRecordNeedsReview(r.cancellation) ? "A conferir" : C.officialRecordLabel(r.cancellation)}
          </p>
          {r.cancellation.externalId && <p>Identificador do cancelamento: {r.cancellation.externalId}</p>}
          {r.cancellation.status === "error" && r.cancellation.error && (
            <p role="alert">
              {r.cancellation.error.code}: {r.cancellation.error.message}
            </p>
          )}
        </div>
      )}
      {r?.contextPending &&
        !a.reversed &&
        can &&
        session.activeUnitId === a.unit.id &&
        a.applied.userId === session.user.id &&
        ["pending", "error"].includes(r.status) &&
        !C.officialRecordNeedsReview(r) && (
          <Button
            variant="outline"
            onClick={() => {
              setError(undefined);
              setEditing(true);
            }}
          >
            Completar dados da RNDS
          </Button>
        )}
      {editing && (
        <Modal
          title="Completar dados da RNDS"
          onClose={() => {
            if (!busy) {
              setEditing(false);
              setGroup("");
              setMaternal("");
              setReason("");
            }
          }}
        >
          <p className="text-sm">
            Confira com o registro original. Os dados serão vinculados a esta aplicação uma única vez.
          </p>
          <RiaContextFields group={group} maternal={maternal} setGroup={setGroup} setMaternal={setMaternal} />
          <label className="block space-y-2 text-sm">
            <span>Motivo da complementação (10 a 300 caracteres)</span>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} minLength={10} maxLength={300} />
          </label>
          <ErrorNotice error={error} />
          <Button
            loading={busy}
            disabled={!completion.success || busy}
            onClick={async () => {
              if (latch.current || !completion.success) return;
              latch.current = true;
              setBusy(true);
              setError(undefined);
              try {
                setUpdated(await api.completeRiaContext(a.id, completion.data));
                setEditing(false);
                setReason("");
                setGroup("");
                setMaternal("");
                onReload?.();
              } catch (e) {
                setError(e);
              } finally {
                latch.current = false;
                setBusy(false);
              }
            }}
          >
            Confirmar complementação
          </Button>
        </Modal>
      )}
      {((r?.status === "error" && !C.officialRecordNeedsReview(r)) ||
        (r?.cancellation?.status === "error" && !C.officialRecordNeedsReview(r.cancellation))) &&
        can && (
          <Button variant="outline" onClick={() => setConfirm(true)}>
            Reprocessar
          </Button>
        )}
      {confirm && (
        <Modal
          title="Reprocessar envio oficial"
          onClose={() => {
            if (!busy) setConfirm(false);
          }}
        >
          <p>O envio volta para a fila. A aplicação não muda.</p>
          <ErrorNotice error={error} />
          <Button
            loading={busy}
            onClick={async () => {
              if (busy) return;
              setBusy(true);
              setError(undefined);
              try {
                setUpdated(await api.retryOfficialRecord(a.id));
                setConfirm(false);
                onReload?.();
              } catch (e) {
                setError(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            Confirmar reprocessamento
          </Button>
        </Modal>
      )}
    </section>
  );
}
