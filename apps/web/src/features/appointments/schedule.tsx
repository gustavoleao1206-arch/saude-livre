"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AppointmentPage,
  useAppointments,
  useLoad,
  useMutation,
  Loading,
  SupplyError,
  Modal,
  selectClass,
  Back,
  FieldError,
  date,
} from "./shared";
export function AppointmentSchedulePage() {
  return (
    <AppointmentPage title="Configurações da agenda" permission="appointments.settings">
      <Schedule />
    </AppointmentPage>
  );
}
function Schedule() {
  const { api, unitId, unit } = useAppointments();
  const state = useLoad(useCallback(() => api.schedule(unitId), [api, unitId]));
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [editing, setEditing] = useState(false);
  const [reset, setReset] = useState(false);
  const [year, setYear] = useState(() => Number(C.localDateTimeOf(new Date(), unit.timezone).date.slice(0, 4)));
  const action = useMutation(state.reload);
  const reloadAfterConflict = () => {
    setConflict(true);
    state.reload();
  };
  return (
    <>
      <Back />
      {saved && <p role="status">Grade salva.</p>}
      {conflict && (
        <p role="alert">
          {C.problemCodeInfo("resource.version_conflict").message} A grade foi recarregada; confira os valores antes de
          salvar novamente.
        </p>
      )}
      <Loading loading={state.loading} error={state.error} reload={state.reload} />
      {state.data && (
        <>
          <section className="surface space-y-3 p-4">
            <h2 className="font-semibold">
              {state.data.configured ? "Horário próprio da unidade" : "Horário padrão da rede"}
            </h2>
            {!state.data.configured && (
              <p>Segunda a sexta, 08h às 18h; sábado, 08h às 12h. Horários de 30 minutos, 1 vaga por horário.</p>
            )}
            <Button variant="outline" onClick={() => setEditing(!editing)}>
              {state.data.configured ? "Editar horário próprio" : "Usar horário próprio"}
            </Button>
            {state.data.configured && (
              <Button variant="outline" onClick={() => setReset(true)}>
                Voltar ao padrão da rede
              </Button>
            )}
          </section>
          {editing && (
            <ScheduleForm
              key={state.data.version}
              schedule={state.data}
              reload={reloadAfterConflict}
              onSaved={() => {
                setSaved(true);
                setEditing(false);
                state.reload();
              }}
            />
          )}
          {reset && (
            <Modal
              title="Voltar ao padrão da rede?"
              description="O horário próprio será removido. Os agendamentos existentes serão mantidos."
              onClose={() => {
                if (!action.busy) setReset(false);
              }}
            >
              <SupplyError error={action.error} reload={state.reload} />
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" disabled={action.busy} onClick={() => setReset(false)}>
                  Manter horário próprio
                </Button>
                <Button
                  loading={action.busy}
                  onClick={() =>
                    void action.run(
                      () => api.resetSchedule(unitId, { version: state.data!.version }),
                      () => {
                        setReset(false);
                        setEditing(false);
                        state.reload();
                      },
                    )
                  }
                >
                  Confirmar padrão da rede
                </Button>
              </div>
            </Modal>
          )}
          <section className="surface space-y-4 p-4" aria-label="Feriados do ano">
            <h2 className="font-semibold">
              Feriados de {year} · {unit.city}/{unit.uf}
            </h2>
            <label className="block max-w-40">
              Ano
              <Input
                type="number"
                min={1900}
                max={2200}
                value={year}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (n >= 1900 && n <= 2200) setYear(n);
                }}
              />
            </label>
            <ul className="space-y-3">
              {C.holidaysOf(year, { uf: unit.uf, city: unit.city }).map((h) => (
                <li key={`${h.date}:${h.name}`} className="rounded-lg border p-3 text-sm">
                  <p className="font-medium">
                    {date(h.date)} · {h.name} · {C.HOLIDAY_SCOPE_LABELS[h.scope]}
                  </p>
                  <p>{h.source}</p>
                </li>
              ))}
            </ul>
            <p className="text-sm">
              Conferidos em {date(C.HOLIDAYS_REVIEWED_ON)}. Ponto facultativo não fecha: para fechar num dia, crie um
              fechamento.
            </p>
          </section>
          <Exceptions schedule={state.data} />
        </>
      )}
    </>
  );
}
function ScheduleForm({
  schedule: s,
  reload,
  onSaved,
}: {
  schedule: C.UnitSchedule;
  reload: () => void;
  onSaved: () => void;
}) {
  const { api, unitId } = useAppointments();
  const [form, setForm] = useState<C.UnitScheduleUpdateRequest>({
    version: s.version,
    slotMinutes: s.slotMinutes || 30,
    capacityPerSlot: s.capacityPerSlot || 1,
    minNoticeMinutes: s.minNoticeMinutes,
    maxAdvanceDays: s.maxAdvanceDays || 90,
    hours: s.hours,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState(1);
  const [saved, setSaved] = useState(false);
  const action = useMutation(reload);
  const fields = { ...errors, ...action.fields };
  const update = (key: string, value: number) => {
    setForm({ ...form, [key]: value });
    setSaved(false);
  };
  const a11y = (path: string) => ({
    "aria-invalid": !!fields[path],
    "aria-describedby": fields[path] ? `schedule-${path}-error` : undefined,
  });
  const err = (path: string) => <FieldError id={`schedule-${path}-error`} message={fields[path]} />;
  const monday = C.addDays(
    C.localDateTimeOf(new Date(), s.timezone).date,
    1 - C.weekdayOf(C.localDateTimeOf(new Date(), s.timezone).date),
  );
  return (
    <form
      method="post"
      id="grade-agenda"
      className="surface space-y-5 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        setSaved(false);
        const parsed = C.UnitScheduleUpdateRequestSchema.safeParse(form);
        const issues = C.openingHoursErrors(form.hours, form.slotMinutes);
        if (!parsed.success || issues.length) {
          setErrors(
            Object.fromEntries(
              [
                ...(!parsed.success
                  ? parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }))
                  : []),
                ...issues,
              ].map((i) => [i.path, i.message]),
            ),
          );
          return;
        }
        setErrors({});
        void action.run(
          () => api.updateSchedule(unitId, parsed.data),
          (updated) => {
            setForm({ ...form, version: updated.version });
            setSaved(true);
            onSaved();
          },
        );
      }}
    >
      <h2 className="font-semibold">Horários e vagas</h2>
      <p className="text-sm">Fuso da unidade: {s.timezone}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-2">
          Intervalo
          <select
            {...a11y("slotMinutes")}
            className={selectClass}
            value={form.slotMinutes}
            onChange={(e) => update("slotMinutes", Number(e.target.value))}
          >
            {C.SCHEDULE_SLOT_MINUTES.map((n) => (
              <option key={n} value={n}>
                {n} minutos
              </option>
            ))}
          </select>
          {err("slotMinutes")}
        </label>
        {(
          [
            { key: "capacityPerSlot", label: "Vagas por horário", min: 1, max: 50 },
            { key: "minNoticeMinutes", label: "Antecedência mínima (minutos)", min: 0, max: 2880 },
            { key: "maxAdvanceDays", label: "Antecedência máxima (dias)", min: 1, max: 365 },
          ] as const
        ).map((f) => (
          <label key={f.key} className="space-y-2">
            {f.label}
            <Input
              {...a11y(f.key)}
              type="number"
              required
              min={f.min}
              max={f.max}
              value={form[f.key]}
              onChange={(e) => update(f.key, Number(e.target.value))}
            />
            {err(f.key)}
          </label>
        ))}
      </div>
      {Object.entries(C.WEEKDAY_LABELS).map(([day, label]) => (
        <fieldset key={day} className="space-y-3 rounded-lg border p-3">
          <legend className="px-1 text-sm font-semibold">{label}</legend>
          {form.hours.filter((h) => h.weekday === Number(day)).length === 0 && (
            <p className="text-sm text-muted-foreground">Fechado</p>
          )}
          {form.hours.map((h, i) =>
            h.weekday !== Number(day) ? null : (
              <div key={i} className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
                <label className="space-y-2 text-sm">
                  Início · {label} · Período {i + 1}
                  <Input
                    {...a11y(`hours.${i}.start`)}
                    type="time"
                    step={300}
                    required
                    value={h.start}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        hours: form.hours.map((v, j) => (i === j ? { ...v, start: e.target.value } : v)),
                      })
                    }
                  />
                  {err(`hours.${i}.start`)}
                </label>
                <label className="space-y-2 text-sm">
                  Fim · {label} · Período {i + 1}
                  <Input
                    {...a11y(`hours.${i}.end`)}
                    type="time"
                    step={300}
                    required
                    value={h.end}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        hours: form.hours.map((v, j) => (i === j ? { ...v, end: e.target.value } : v)),
                      })
                    }
                  />
                  {err(`hours.${i}.end`)}
                </label>
                <Button
                  type="button"
                  variant="outline"
                  aria-label={`Remover período ${i + 1} de ${label}`}
                  onClick={() => setForm({ ...form, hours: form.hours.filter((_, j) => i !== j) })}
                >
                  Remover
                </Button>
                {err(`hours.${i}`)}
              </div>
            ),
          )}
          <Button
            type="button"
            variant="outline"
            disabled={form.hours.filter((h) => h.weekday === Number(day)).length >= 4}
            onClick={() =>
              setForm({ ...form, hours: [...form.hours, { weekday: Number(day), start: "08:00", end: "12:00" }] })
            }
          >
            Adicionar período · {label}
          </Button>
        </fieldset>
      ))}
      {err("hours")}
      <section className="space-y-3">
        <h3 className="font-semibold">Prévia dos horários</h3>
        <label className="block space-y-2 text-sm">
          Dia da semana
          <select className={selectClass} value={preview} onChange={(e) => setPreview(Number(e.target.value))}>
            {Object.entries(C.WEEKDAY_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <p role="status" className="text-sm">
          {C.openingHoursErrors(form.hours, form.slotMinutes).length
            ? "Corrija os períodos para ver a prévia."
            : C.slotTimesOf(form, C.addDays(monday, preview - 1), null).join(" · ") || "Sem horários neste dia."}
        </p>
      </section>
      <SupplyError error={action.error} reload={reload} />
      {saved && (
        <p role="status" aria-live="polite">
          Grade salva.
        </p>
      )}
      <Button type="submit" loading={action.busy}>
        Salvar grade
      </Button>
    </form>
  );
}
function Exceptions({ schedule }: { schedule: C.UnitSchedule }) {
  const { api, unitId } = useAppointments();
  const from = C.localDateTimeOf(new Date(), schedule.timezone).date;
  const to = C.addDays(from, 365);
  const list = useLoad(useCallback(() => api.exceptions(unitId, { from, to }), [api, unitId, from, to]));
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState("");
  return (
    <section className="surface space-y-4 p-4">
      <h2 className="font-semibold">Exceções · próximos 12 meses</h2>
      <Button onClick={() => setOpen(true)}>Nova exceção</Button>
      <Loading loading={list.loading} error={list.error} reload={list.reload} />
      {notice && (
        <p role="status" aria-live="polite">
          {notice}
        </p>
      )}
      {list.data?.items.length === 0 && <p>Nenhuma exceção cadastrada.</p>}
      <ul className="space-y-3">
        {list.data?.items.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
            <p>
              {date(x.date)} · {C.SCHEDULE_EXCEPTION_KIND_LABELS[x.kind]}
              {x.start && ` · ${x.start} a ${x.end}`} · {x.reason}
            </p>
            <RecordControls
              label={`Exceção de ${date(x.date)}`}
              remove={{
                effect: "delete",
                recordName: "esta exceção",
                description: "A exceção será apagada. Os horários da grade voltam a valer nesta data.",
                onConfirm: async () => {
                  await api.removeException(unitId, x.id);
                  setNotice("Exceção removida.");
                  list.reload();
                },
              }}
            />
          </li>
        ))}
      </ul>
      {open && (
        <ExceptionDialog
          from={from}
          to={to}
          onClose={() => setOpen(false)}
          onDone={(x) => {
            setOpen(false);
            setNotice(
              x.affectedAppointments > 0
                ? `${x.affectedAppointments} agendamentos ativos ficaram fora do horário: eles estão nas pendências`
                : "Exceção criada.",
            );
            list.reload();
          }}
        />
      )}
    </section>
  );
}
function ExceptionDialog({
  from,
  to,
  onClose,
  onDone,
}: {
  from: string;
  to: string;
  onClose: () => void;
  onDone: (x: C.ScheduleException) => void;
}) {
  const { api, unitId } = useAppointments();
  const action = useMutation();
  const [form, setForm] = useState({
    date: from,
    kind: "closed" as C.ScheduleExceptionKind,
    start: "08:00",
    end: "12:00",
    reason: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const fields = { ...errors, ...action.fields };
  const a11y = (k: string) => ({
    "aria-invalid": !!fields[k],
    "aria-describedby": fields[k] ? `exception-${k}-error` : undefined,
  });
  const err = (k: string) => <FieldError id={`exception-${k}-error`} message={fields[k]} />;
  return (
    <Modal
      title="Nova exceção"
      description="Altere o atendimento de uma data. O motivo deve descrever a mudança, sem dados de pessoas."
      onClose={() => {
        if (!action.busy) onClose();
      }}
    >
      <form
        method="post"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const v = C.ScheduleExceptionCreateRequestSchema.safeParse({
            ...form,
            start: form.kind === "closed" ? null : form.start,
            end: form.kind === "closed" ? null : form.end,
          });
          if (!v.success) {
            setErrors(Object.fromEntries(v.error.issues.map((i) => [i.path.join("."), i.message])));
            return;
          }
          setErrors({});
          void action.run(() => api.createException(unitId, v.data), onDone);
        }}
      >
        <label className="block space-y-2">
          Data
          <Input
            {...a11y("date")}
            type="date"
            required
            min={from}
            max={to}
            value={form.date}
            onChange={(e) => setForm({ ...form, date: e.target.value })}
          />
          {err("date")}
        </label>
        <label className="block space-y-2">
          Tipo
          <select
            {...a11y("kind")}
            className={selectClass}
            value={form.kind}
            onChange={(e) => setForm({ ...form, kind: e.target.value as C.ScheduleExceptionKind })}
          >
            {Object.entries(C.SCHEDULE_EXCEPTION_KIND_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          {err("kind")}
        </label>
        {form.kind === "special_hours" &&
          (["start", "end"] as const).map((k) => (
            <label key={k} className="block space-y-2">
              {k === "start" ? "Início" : "Fim"}
              <Input
                {...a11y(k)}
                type="time"
                step={300}
                required
                value={form[k]}
                onChange={(e) => setForm({ ...form, [k]: e.target.value })}
              />
              {err(k)}
            </label>
          ))}
        <label className="block space-y-2">
          Motivo
          <Input
            {...a11y("reason")}
            required
            minLength={3}
            maxLength={120}
            value={form.reason}
            onChange={(e) => setForm({ ...form, reason: e.target.value })}
          />
          {err("reason")}
        </label>
        <Button type="submit" loading={action.busy}>
          Criar exceção
        </Button>
      </form>
    </Modal>
  );
}
