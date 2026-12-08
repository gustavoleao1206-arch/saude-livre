"use client";
import { Suspense, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import * as C from "@sl/contracts";
import { statusLabels } from "./model";
import { z } from "zod";
import { Settings2, ChevronLeft, ChevronRight, PanelLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import {
  AppointmentPage,
  useAppointments,
  Loading,
  Modal,
  useMutation,
  SupplyError,
  date,
  linkClass,
  selectClass,
} from "../shared";
import { views, type AgendaView, type EntryFilter, matches, dateObject, dateValue, closedLabel } from "./model";
import { useAgenda } from "./use-agenda";
import { DaySummary } from "./summary";
import { AgendaSidebar } from "./sidebar";
import { TimeGrid } from "./time-grid";
import { MonthGrid } from "./month-grid";
import { AgendaList } from "./list-view";
import { QueueView } from "./queue-view";
import { ActionPanel } from "./action-panel";
import { NextSuggestions } from "./next-available";
import { FitInDialog } from "./fit-in-dialog";
const subscribe = (notify: () => void) => {
  window.addEventListener("storage", notify);
  return () => window.removeEventListener("storage", notify);
};
const savedView = (): AgendaView => {
  try {
    const saved = localStorage.getItem("sl:agenda:view");
    if (saved && saved in views) return saved as AgendaView;
  } catch {}
  return window.innerWidth < 768 ? "day" : "week";
};
const serverView = (): AgendaView => "week";
export function AgendaPage() {
  return (
    <AppointmentPage title="Agenda">
      <Suspense fallback={<p>Carregando agenda…</p>}>
        <Agenda />
      </Suspense>
    </AppointmentPage>
  );
}
function Agenda() {
  const { api, unit, unitId, session, can } = useAppointments();
  const query = useSearchParams();
  const today = C.localDateTimeOf(new Date(), unit.timezone).date;
  const [day, setDay] = useState(() =>
    z.iso.date().safeParse(query.get("data")).success ? query.get("data")! : today,
  );
  const preferred = useSyncExternalStore(subscribe, savedView, serverView);
  const [chosenView, setView] = useState<AgendaView | undefined>(
    () => (({ mes: "month", semana: "week", lista: "list" }) as Record<string, AgendaView>)[query.get("visao") ?? ""],
  );
  const view = chosenView ?? preferred;
  const [selectedUnit, setUnit] = useState(unitId);
  const [listWeek, setListWeek] = useState(false);
  const [filter, setFilter] = useState<EntryFilter>({});
  const [sidebar, setSidebar] = useState(true);
  const [mobileSidebar, setMobileSidebar] = useState(false);
  const [selected, setSelected] = useState<C.AgendaEntry>();
  const [nextOpen, setNextOpen] = useState(false);
  const [fitIn, setFitIn] = useState(false);
  const [notice, setNotice] = useState("");
  const [dragged, setDragged] = useState<C.AgendaEntry | null>(null);
  const [drop, setDrop] = useState<{ entry: C.AgendaEntry; slot: C.AppointmentSlot }>();
  const state = useAgenda(day, view, selectedUnit, listWeek);
  const action = useMutation(state.reload);
  const units = session.units.filter((u) =>
    (u.id === unitId ? session.permissions : (u.permissions ?? session.networkPermissions)).includes(
      "appointments.read",
    ),
  );
  const data = state.data;
  const currentSelected = selected && (data?.agenda.entries.find((e) => e.id === selected.id) ?? selected);
  const active = selectedUnit === unitId;
  const open = active && !!data?.next.openNow;
  const actualDay = data?.currentDay;
  const closed =
    actualDay && actualDay.closedReason
      ? closedLabel(actualDay)
      : "Unidade fechada agora: fora do horário de atendimento.";
  function changeView(v: AgendaView) {
    setView(v);
    try {
      localStorage.setItem("sl:agenda:view", v);
    } catch {
      /* Preference storage is optional. */
    }
  }
  function navigate(direction: number) {
    if (view === "month") {
      const d = dateObject(`${day.slice(0, 7)}-01`);
      d.setMonth(d.getMonth() + direction);
      setDay(dateValue(d));
    } else setDay(C.addDays(day, direction * (view === "week" || (view === "list" && listWeek) ? 7 : 1)));
  }
  const sidebarContent = (
    <AgendaSidebar
      day={day}
      today={today}
      days={data?.month.days ?? []}
      filter={filter}
      onFilter={setFilter}
      onDay={(d) => {
        setDay(d);
        setMobileSidebar(false);
      }}
    />
  );
  return (
    <Tabs value={view} onValueChange={(v) => changeView(v as AgendaView)} className="min-w-0 max-w-full space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="block min-w-0 space-y-1 text-sm">
          Unidade
          <select
            className={selectClass}
            value={selectedUnit}
            onChange={(e) => {
              setUnit(e.target.value);
              setSelected(undefined);
            }}
          >
            {units.length > 1 && <option value="">Todas as unidades</option>}
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setNextOpen(true)}>
            Próximo horário disponível
          </Button>
          {can("appointments.manage") && (
            <>
              <Link className={linkClass} href="/agendamentos/novo">
                + Novo agendamento
              </Link>
              <span title={!active ? "Selecione a unidade ativa" : !open ? closed : undefined}>
                <Button disabled={!open} onClick={() => setFitIn(true)}>
                  + Encaixe
                </Button>
              </span>
            </>
          )}
          {can("appointments.settings") && (
            <Link className={linkClass} href="/agendamentos/grade" aria-label="Configurações da agenda">
              <Settings2 className="size-4" />
              <span className="sr-only">Configurações da agenda</span>
            </Link>
          )}
        </div>
      </div>
      {can("appointments.manage") && !open && (
        <p className="text-xs text-muted-foreground">
          Encaixe:{" "}
          {!active
            ? "selecione a unidade ativa para encaixar."
            : data
              ? closed
              : "verificando se a unidade está aberta…"}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          className="hidden md:inline-flex"
          aria-label={sidebar ? "Recolher filtros" : "Mostrar filtros"}
          aria-expanded={sidebar}
          onClick={() => setSidebar(!sidebar)}
        >
          <PanelLeft className="size-4" />
        </Button>
        <Button variant="outline" className="md:hidden" onClick={() => setMobileSidebar(true)}>
          Calendário e filtros
        </Button>
        <Button variant="outline" onClick={() => setDay(today)}>
          Hoje
        </Button>
        <Button variant="outline" aria-label="Período anterior" onClick={() => navigate(-1)}>
          <ChevronLeft className="size-4" />
        </Button>
        <Button variant="outline" aria-label="Próximo período" onClick={() => navigate(1)}>
          <ChevronRight className="size-4" />
        </Button>
        <div className="w-40">
          <DatePicker
            value={dateObject(day)}
            onChange={(d) => {
              if (d) setDay(dateValue(d));
            }}
            label="Escolher data da agenda"
          />
        </div>
        <TabsList aria-label="Visão da agenda">
          {Object.entries(views).map(([v, l]) => (
            <TabsTrigger key={v} value={v}>
              {l}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {data
            ? `Atualizado às ${new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: unit.timezone }).format(data.updated)}`
            : "Preparando agenda"}
          {state.loading && data ? " · Atualizando…" : ""}
        </span>
        <div className="flex flex-wrap gap-2">
          <Link className={linkClass} href="/agendamentos/pendencias">
            Pendências
          </Link>
          {can("admin.users.manage") && (
            <Link className={linkClass} href="/agendamentos/calendarios-assinados">
              Calendários assinados
            </Link>
          )}
          <Button variant="ghost" disabled={state.loading} onClick={state.reload}>
            Atualizar
          </Button>
        </div>
      </div>
      {notice && (
        <p role="status" className="rounded-lg bg-green-50 p-3 text-green-950">
          {notice}
        </p>
      )}
      <Loading loading={state.loading && !data} error={state.error} reload={state.reload} />
      {data && (
        <DaySummary
          summary={C.agendaSummaryOf(data.agenda.entries, data.agenda.days, day, data.updated)}
          filter={filter}
          onFilter={setFilter}
        />
      )}
      {(filter.status || filter.kind) && (
        <div className="flex flex-wrap gap-2" aria-label="Filtros ativos">
          {filter.status && (
            <Button variant="secondary" onClick={() => setFilter({ ...filter, status: undefined })}>
              Remover filtro: {statusLabels[filter.status]} ×
            </Button>
          )}
          {filter.kind && (
            <Button variant="secondary" onClick={() => setFilter({ ...filter, kind: undefined })}>
              Remover filtro: {C.APPOINTMENT_KIND_LABELS[filter.kind]} ×
            </Button>
          )}
        </div>
      )}
      <TabsContent value={view} className="min-w-0">
        <div className="flex min-w-0 gap-5">
          {sidebar && <aside className="hidden w-56 shrink-0 rounded-lg border p-3 md:block">{sidebarContent}</aside>}
          <div className="min-w-0 flex-1 space-y-3">
            {data && (
              <>
                {data.agenda.units.map((u) => (
                  <p key={u.id} className="text-xs text-muted-foreground">
                    {u.code} · {C.AGENDA_SCHEDULE_SOURCE_LABELS[u.scheduleSource]} · {u.timezone}
                  </p>
                ))}
                {(view === "day" || view === "week") && (
                  <TimeGrid
                    agenda={data.agenda}
                    entries={data.agenda.entries.filter((e) => matches(e, filter))}
                    week={view === "week"}
                    now={data.updated}
                    onSelect={setSelected}
                    onDrag={setDragged}
                    onDrop={(slot, targetUnit) => {
                      if (dragged && dragged.unitId === targetUnit && targetUnit === unitId) {
                        action.setError(undefined);
                        setDrop({ entry: dragged, slot });
                        setDragged(null);
                      }
                    }}
                  />
                )}
                {view === "month" && (
                  <>
                    <MonthGrid
                      filteredEntries={
                        filter.status || filter.kind ? data.agenda.entries.filter((e) => matches(e, filter)) : undefined
                      }
                      agenda={data.agenda}
                      today={today}
                      onDay={(d) => {
                        setDay(d);
                        changeView("day");
                      }}
                    />
                    {(filter.status || filter.kind) && (
                      <AgendaList
                        entries={data.agenda.entries.filter((e) => matches(e, filter))}
                        units={data.agenda.units}
                        onSelect={setSelected}
                      />
                    )}
                  </>
                )}
                {view === "list" && (
                  <>
                    <label className="flex min-h-10 items-center gap-2">
                      <input type="checkbox" checked={listWeek} onChange={(e) => setListWeek(e.target.checked)} />
                      Ver a semana
                    </label>
                    {data.agenda.days
                      .filter((d) => d.closedReason)
                      .map((d) => (
                        <p key={`${d.unitId}:${d.date}`} className="rounded-lg bg-muted p-3 text-sm">
                          {date(d.date)} · {closedLabel(d)}
                          {d.holiday && ` · ${d.holiday.source}`}
                        </p>
                      ))}
                    <AgendaList
                      entries={data.agenda.entries.filter((e) => matches(e, filter))}
                      units={data.agenda.units}
                      onSelect={setSelected}
                    />
                  </>
                )}
                {view === "queue" &&
                  (selectedUnit ? (
                    data.queue && <QueueView queue={data.queue} reload={state.reload} onSelect={setSelected} />
                  ) : (
                    <p className="rounded-lg border p-6">Escolha uma unidade para ver a fila de hoje.</p>
                  ))}
              </>
            )}
          </div>
        </div>
      </TabsContent>
      <Sheet open={mobileSidebar} onOpenChange={setMobileSidebar}>
        <SheetContent side="left" className="overflow-y-auto p-4">
          <SheetHeader>
            <SheetTitle>Calendário e filtros</SheetTitle>
            <SheetDescription>Escolha o dia e os atendimentos que deseja ver.</SheetDescription>
          </SheetHeader>
          {sidebarContent}
        </SheetContent>
      </Sheet>
      {currentSelected && (
        <ActionPanel
          key={`${currentSelected.id}:${currentSelected.version}`}
          entry={currentSelected}
          timezone={data?.agenda.units.find((u) => u.id === currentSelected.unitId)?.timezone ?? unit.timezone}
          onClose={() => setSelected(undefined)}
          reload={state.reload}
        />
      )}
      {nextOpen && (
        <Modal title="Próximo horário disponível" onClose={() => setNextOpen(false)}>
          {data ? (
            <NextSuggestions
              data={data.next}
              onFitIn={
                open
                  ? () => {
                      setNextOpen(false);
                      setFitIn(true);
                    }
                  : undefined
              }
            />
          ) : (
            <Loading loading={state.loading} error={state.error} reload={state.reload} />
          )}
        </Modal>
      )}
      {fitIn && open && data && (
        <FitInDialog
          next={data.next}
          onClose={() => setFitIn(false)}
          onDone={(name) => {
            setFitIn(false);
            setNotice(`${name} entrou na fila`);
            state.reload();
          }}
        />
      )}
      {drop && (
        <Modal
          title={`Remarcar ${drop.entry.patient.name} para ${date(C.localDateTimeOf(new Date(drop.slot.startsAt), unit.timezone).date).slice(0, 5)} às ${drop.slot.time}?`}
          description="A vaga será conferida novamente ao confirmar."
          onClose={() => {
            if (!action.busy) setDrop(undefined);
          }}
        >
          <SupplyError error={action.error} reload={state.reload} />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={action.busy} onClick={() => setDrop(undefined)}>
              Voltar
            </Button>
            <Button
              loading={action.busy}
              onClick={() =>
                void action.run(
                  () => api.reschedule(drop.entry.id, { version: drop.entry.version, startsAt: drop.slot.startsAt }),
                  () => {
                    setDrop(undefined);
                    setNotice("Agendamento remarcado");
                    state.reload();
                  },
                )
              }
            >
              Confirmar remarcação
            </Button>
          </div>
        </Modal>
      )}
    </Tabs>
  );
}
