"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { statusLabels } from "./model";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { AppointmentActions, ActionDialog } from "../actions";
import { ApplyLinks } from "../apply-links";
import { useAppointments, useLoad, Loading, linkClass, date } from "../shared";
import { entryKind } from "./model";
export function ActionPanel({
  entry: e,
  timezone,
  onClose,
  reload,
}: {
  entry: C.AgendaEntry;
  timezone: string;
  onClose: () => void;
  reload: () => void;
}) {
  const { api, unitId, can } = useAppointments();
  const [remark, setRemark] = useState(false);
  const detail = useLoad(
    useCallback(() => (e.unitId === unitId ? api.get(e.id) : Promise.resolve(null)), [api, e.id, e.unitId, unitId]),
  );
  const previousVersion = useRef(e.version);
  const reloadDetail = detail.reload;
  useEffect(() => {
    if (previousVersion.current === e.version) return;
    previousVersion.current = e.version;
    reloadDetail();
  }, [e.version, reloadDetail]);
  const refresh = () => {
    detail.reload();
    reload();
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="w-full max-w-full overflow-y-auto p-4 sm:max-w-md">
        <SheetHeader className="p-0 pr-10">
          <SheetTitle>{e.patient.name}</SheetTitle>
          <SheetDescription>
            {date(e.date)} às {e.time} · {entryKind(e)}
          </SheetDescription>
        </SheetHeader>
        <p>
          {e.patient.age === null ? "Idade não informada" : `${e.patient.age} anos`}
          {e.patient.isMinor ? " · menor" : ""}
        </p>
        <p>{e.vaccines.join(", ")}</p>
        <p>{statusLabels[detail.data?.status ?? e.status]}</p>
        {e.professional && <p>Profissional: {e.professional.name}</p>}
        <Link className={linkClass} href={`/agendamentos/${e.id}`}>
          Ver agendamento
        </Link>
        {e.unitId !== unitId ? (
          <p>Para alterar, troque a unidade ativa.</p>
        ) : (
          <>
            <Loading loading={detail.loading && !detail.data} error={detail.error} reload={detail.reload} />
            {detail.data && (
              <>
                <ApplyLinks appointment={detail.data} />
                <fieldset disabled={detail.loading} aria-busy={detail.loading} className="contents">
                  {can("appointments.manage") &&
                    (detail.data.status === "scheduled" || detail.data.status === "confirmed") && (
                      <Button
                        variant="outline"
                        onClick={() => setRemark(true)}
                        aria-label={`Remarcar · ${e.patient.name} · ${e.time}`}
                      >
                        Remarcar
                      </Button>
                    )}
                  <AppointmentActions
                    appointment={detail.data}
                    timezone={timezone}
                    reload={refresh}
                    contact
                    variant="detail"
                  />
                </fieldset>
                {remark && (
                  <ActionDialog
                    kind="reschedule"
                    appointment={detail.data}
                    onClose={() => setRemark(false)}
                    reload={refresh}
                    onDone={() => {
                      setRemark(false);
                      onClose();
                      reload();
                    }}
                  />
                )}
              </>
            )}
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
