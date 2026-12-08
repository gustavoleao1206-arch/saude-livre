"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { useAppointments } from "../shared";
import { periodOf, type AgendaView } from "./model";
type Snapshot = {
  key: string;
  agenda: C.Agenda;
  month: C.Agenda;
  queue: C.AppointmentQueue | null;
  next: C.AppointmentNextAvailable;
  currentDay: C.AppointmentAvailability;
  updated: Date;
};
export function useAgenda(day: string, view: AgendaView, selectedUnit: string, listWeek: boolean) {
  const { api, unitId, session, unit } = useAppointments();
  const timezone = session.units.find((u) => u.id === selectedUnit)?.timezone ?? unit.timezone;
  const { from, to } = periodOf(day, view, listWeek);
  const month = periodOf(day, "month", false);
  const key = [from, to, selectedUnit, view].join(":");
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(true);
  const busy = useRef(false);
  const queued = useRef<(() => void) | null>(null);
  const latest = useRef<(() => void) | null>(null);
  const reload = useCallback(() => latest.current?.(), []);
  useEffect(() => {
    let disposed = false;
    async function fetchData() {
      if (disposed) return;
      if (busy.current) {
        queued.current = () => void fetchData();
        return;
      }
      busy.current = true;
      setLoading(true);
      try {
        const query = { from, to, ...(selectedUnit ? { unitId: selectedUnit } : {}) };
        const results = await Promise.allSettled([
          api.agenda(query),
          view === "month" ? Promise.resolve(null) : api.agenda({ ...query, from: month.from, to: month.to }),
          view === "queue" && selectedUnit ? api.queue({ unitId: selectedUnit }) : Promise.resolve(null),
          api.nextAvailable({ unitId: selectedUnit || unitId }),
          api.availability({ unitId: selectedUnit || unitId, date: C.localDateTimeOf(new Date(), timezone).date }),
        ]);
        // Wait for every endpoint before releasing the refresh lock, including on failure.
        const unwrap = <T>(result: PromiseSettledResult<T>): T => {
          if (result.status === "rejected") throw result.reason;
          return result.value;
        };
        const agenda = unwrap(results[0]);
        const mini = unwrap(results[1]);
        const queue = unwrap(results[2]);
        const next = unwrap(results[3]);
        const currentDay = unwrap(results[4]);
        if (!disposed) {
          setData({ key, agenda, month: mini ?? agenda, queue, next, currentDay, updated: new Date() });
          setError(undefined);
        }
      } catch (e) {
        if (!disposed) setError(e);
      } finally {
        busy.current = false;
        if (!disposed) setLoading(false);
        const pending = queued.current;
        queued.current = null;
        pending?.();
      }
    }
    latest.current = () => void fetchData();
    void fetchData();
    const visible = () => {
      if (document.visibilityState === "visible" && !busy.current) void fetchData();
    };
    const timer = setInterval(visible, C.AGENDA_REFRESH_SECONDS * 1000);
    document.addEventListener("visibilitychange", visible);
    return () => {
      disposed = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [api, unitId, selectedUnit, from, to, view, key, month.from, month.to, timezone]);
  return { data: data?.key === key ? data : undefined, error, loading, reload };
}
