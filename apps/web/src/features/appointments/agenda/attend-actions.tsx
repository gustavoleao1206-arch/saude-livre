"use client";
import { useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useAppointments, useMutation, SupplyError, Modal } from "../shared";
type Attendable = Pick<C.AgendaEntry, "id" | "unitId" | "version" | "status" | "patient" | "time">;
export function AttendActions({ entry: e, reload }: { entry: Attendable; reload: () => void }) {
  const { api, can, unitId } = useAppointments();
  const [leave, setLeave] = useState(false);
  const action = useMutation(reload);
  const attendable = e.status === "arrived" || e.status === "in_service";
  if (e.unitId !== unitId || !can("appointments.attend")) return null;
  if (!attendable && !action.error && !leave) return null;
  const label = `${e.patient.name} · ${e.time}`;
  return (
    <div className="space-y-2">
      {attendable && (
        <div className="flex flex-wrap gap-2">
          {e.status === "arrived" && (
            <Button
              disabled={action.busy}
              aria-label={`Iniciar atendimento · ${label}`}
              onClick={() => void action.run(() => api.startService(e.id, { version: e.version }), reload)}
            >
              Iniciar atendimento
            </Button>
          )}
          <Button
            variant="outline"
            disabled={action.busy}
            aria-label={`Concluir · ${label}`}
            onClick={() => void action.run(() => api.complete(e.id, { version: e.version }), reload)}
          >
            Concluir
          </Button>
          {e.status === "arrived" && (
            <Button
              variant="outline"
              disabled={action.busy}
              aria-label={`Saiu sem atendimento · ${label}`}
              onClick={() => setLeave(true)}
            >
              Saiu sem atendimento
            </Button>
          )}
        </div>
      )}
      <SupplyError error={action.error} reload={reload} />
      {leave && (
        <Modal
          title="Registrar saída sem atendimento"
          description={`${label}. As doses não aplicadas voltam a pendentes.`}
          onClose={() => {
            if (!action.busy) setLeave(false);
          }}
        >
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={action.busy} onClick={() => setLeave(false)}>
              Voltar
            </Button>
            <Button
              loading={action.busy}
              onClick={() =>
                void action.run(
                  () => api.leave(e.id, { version: e.version }),
                  () => {
                    setLeave(false);
                    reload();
                  },
                )
              }
            >
              Confirmar saída
            </Button>
          </div>
          <SupplyError error={action.error} reload={reload} />
        </Modal>
      )}
    </div>
  );
}
