"use client";
import { useState } from "react";
import * as C from "@sl/contracts";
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const a = updated ?? application;
  const r = a.officialRecord;
  const can =
    session.networkPermissions.includes("applications.write") ||
    (session.activeUnitId === a.unit.id && session.permissions.includes("applications.write"));
  return (
    <section className="space-y-2 break-words" aria-label="Envio oficial RNDS">
      <h3 className="font-semibold">Envio oficial (RNDS)</h3>
      <p aria-live="polite">{r ? C.officialRecordLabel(r) : "Sem envio oficial"}</p>
      {r?.externalId && <p>Identificador: {r.externalId}</p>}
      {r?.status === "error" && r.error && (
        <p role="alert">
          {r.error.code}: {r.error.message}
        </p>
      )}
      {r?.cancellation && (
        <div>
          <p>Cancelamento: {C.officialRecordLabel(r.cancellation)}</p>
          {r.cancellation.externalId && <p>Identificador do cancelamento: {r.cancellation.externalId}</p>}
          {r.cancellation.status === "error" && r.cancellation.error && (
            <p role="alert">
              {r.cancellation.error.code}: {r.cancellation.error.message}
            </p>
          )}
        </div>
      )}
      {r?.status === "error" && can && (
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
