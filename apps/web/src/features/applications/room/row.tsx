"use client";
import { useState } from "react";
import { ChevronDown } from "lucide-react";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { toast } from "sonner";
import type { RecordAction } from "@/components/ds/record-actions";
import { Button } from "@/components/ui/button";
import { shortDate } from "@/features/finance/workspace/ui";
import { problemMessage } from "@/lib/api/problem";
import { hour, PaymentChip, relativeDay, useCenter } from "../center/shared";
import { RowMenu } from "../center/table";
import { useCenterUrl, zoneOf } from "../center/url";
import { DOSE_STATUS, doseText, minutesText, OriginChip, personText } from "./parts";
import styles from "./room.module.css";

type Attendance = C.VaccinationAttendance;

export const QUEUE_COLUMNS = {
  waiting: ["Chegada", "Paciente", "Vacinas e doses", "Espera"],
  in_service: ["Início", "Paciente", "Vacinas e doses", "Em sala"],
  expected: ["Previsto", "Paciente", "Vacinas e doses", "Horário"],
  purchase: ["Chegada", "Paciente", "Vacinas e doses", "Situação"],
  started: ["Início", "Paciente", "Vacinas e doses", "Espera"],
  applied: ["Hora", "Paciente", "Vacina e lote", "Profissional"],
} as const;
export function QueueTable({
  caption,
  stage,
  children,
}: {
  caption: string;
  stage: keyof typeof QUEUE_COLUMNS;
  children: React.ReactNode;
}) {
  return (
    <table role="table" className={styles.queue} data-stage={stage}>
      <caption className="sr-only">{caption}</caption>
      <thead role="rowgroup">
        <tr role="row">
          {[...QUEUE_COLUMNS[stage], "Próxima ação"].map((c, i) => (
            <th key={c} role="columnheader" scope="col" data-cell={["when", "main", "doses", "time", "action"][i]}>
              {i === 4 ? <span className="sr-only">{c}</span> : c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">{children}</tbody>
    </table>
  );
}

const quiet = "block text-xs leading-4 text-muted-foreground";

/** Onde está quem comprou: a compra nova não entra sozinha no atendimento que a pessoa já tem hoje. */
const PRESENT: Partial<Record<NonNullable<Attendance["status"]>, string>> = {
  scheduled: "Tem horário",
  confirmed: "Tem horário",
  arrived: "Na fila",
  in_service: "Na sala",
};
function When({ a, zone, today }: { a: Attendance; zone: string; today: string }) {
  if (a.stage === "purchase")
    return (
      <>
        <span className="block font-semibold">{(a.status && PRESENT[a.status]) ?? "Sem chegada"}</span>
        <span className={quiet}>Compra de hoje</span>
      </>
    );
  if (a.stage === "expected")
    return (
      <>
        <span className="block text-base font-semibold">{a.startsAt ? hour(a.startsAt, zone) : "Hoje"}</span>
        <span className={quiet}>{a.status === "confirmed" ? "Confirmado" : "Agendado"}</span>
      </>
    );
  const at = a.stage === "waiting" ? a.arrivedAt : a.startedAt;
  const day = at ? C.localDateTimeOf(new Date(at), zone).date : null;
  return (
    <>
      <span className="block text-base font-semibold">{at ? hour(at, zone) : "Sem hora"}</span>
      <span className={quiet}>
        {day && day !== today
          ? shortDate(day)
          : a.stage === "waiting"
            ? a.startsAt
              ? `Marcado ${hour(a.startsAt, zone)}`
              : "Por chegada"
            : a.arrivedAt
              ? `Chegou ${hour(a.arrivedAt, zone)}`
              : "Sem a hora da chegada"}
      </span>
    </>
  );
}
/** Os minutos são do servidor, da hora em que ele respondeu: não dependem do relógio de quem olha. */
function Time({ a, asOf }: { a: Attendance; asOf: string }) {
  if (a.stage === "purchase")
    return (
      <span className={quiet}>{a.appointmentId ? "Fora do atendimento de hoje" : "Falta registrar a chegada"}</span>
    );
  if (a.stage === "expected") {
    if (!a.startsAt) return null;
    const n = Math.floor((Date.parse(a.startsAt) - Date.parse(asOf)) / 60_000);
    return n >= 0 ? (
      <span className="block">em {minutesText(n)}</span>
    ) : (
      <span className="block font-medium text-warning">passou há {minutesText(-n)}</span>
    );
  }
  if (a.stage === "waiting")
    return (
      <>
        <span className="block text-base font-semibold">
          {a.waitMinutes === null ? "–" : minutesText(a.waitMinutes)}
        </span>
        <span className={quiet}>de espera</span>
      </>
    );
  const wait = a.waitMinutes === null ? "espera sem registro" : `esperou ${minutesText(a.waitMinutes)}`;
  return a.stage === "in_service" ? (
    <>
      <span className="block text-base font-semibold">
        {a.serviceMinutes === null ? "–" : minutesText(a.serviceMinutes)}
      </span>
      <span className={quiet}>{wait}</span>
    </>
  ) : (
    <>
      <span className="block font-semibold">
        {a.waitMinutes === null ? "Sem registro" : minutesText(a.waitMinutes)}
      </span>
      <span className={quiet}>{a.status === "completed" ? "Concluído" : a.status === "left" ? "Saiu" : "Na sala"}</span>
    </>
  );
}

/** Um atendimento por linha, com as doses juntas. A mesma pessoa duas vezes no dia se distingue pelo código. */
export function AttendanceRow({
  attendance: a,
  asOf,
  today,
  showUnit,
  repeated,
  open,
  onOpen,
  onDose,
  onChanged,
}: {
  attendance: Attendance;
  asOf: string;
  today: string;
  showUnit: boolean;
  repeated: boolean;
  open: boolean;
  onOpen: () => void;
  /** Compra fora da fila: a conferência é de uma dose. */
  onDose: (entitlementId: string) => void;
  onChanged: () => void;
}) {
  const { api, session, can } = useCenter();
  const { go } = useCenterUrl();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const zone = zoneOf(session, a.unit.id);
  const here = a.unit.id === session.activeUnitId;
  const first = a.doses[0];
  const rest = a.doses.length - 1;
  const blocked = a.doses.filter((d) => d.block);
  const { name, personId } = a.patient;
  const run = (send: () => Promise<void>, done: string) => {
    void (async () => {
      setBusy(true);
      try {
        await send();
        toast.success(done);
      } catch (error) {
        toast.error(problemMessage(error));
      } finally {
        setBusy(false);
        // Com ou sem recusa, a linha mostra a situação que vale agora.
        onChanged();
      }
    })();
  };
  const arrive = () =>
    a.appointmentId
      ? run(() => api.checkIn(a.appointmentId!, a.version!), `Chegada de ${name} registrada.`)
      : run(
          () =>
            api.walkIn({
              unitId: a.unit.id,
              patientId: personId,
              entitlementIds: a.doses.flatMap((d) => (d.entitlementId ? [d.entitlementId] : [])),
            }),
          `Chegada de ${name} registrada.`,
        );
  const canArrive =
    here &&
    can("appointments.manage") &&
    (a.stage === "expected" || (a.stage === "purchase" && !a.appointmentId && !!first?.entitlementId));
  const direct = a.stage === "purchase" && here && can("applications.write") && !!first?.entitlementId;
  const main =
    a.stage === "purchase"
      ? a.appointmentId
        ? "Abrir atendimento"
        : null
      : a.stage === "waiting"
        ? can("appointments.attend") && can("applications.write")
          ? "Conferir"
          : "Ver"
        : a.stage === "in_service" && a.mine
          ? "Continuar"
          : a.stage === "expected" && !canArrive
            ? "Ver"
            : a.stage === "expected"
              ? null
              : "Ver";
  const actions: RecordAction[] = [
    ...(a.stage === "expected" && canArrive ? [{ key: "ver", label: "Ver o atendimento", onSelect: onOpen }] : []),
    ...(direct && (canArrive || main)
      ? [
          {
            key: "direto",
            label: canArrive ? "Conferir sem registrar a chegada" : "Conferir só esta dose",
            onSelect: () => onDose(first!.entitlementId!),
          },
        ]
      : []),
    ...(can("applications.read")
      ? [{ key: "carteira", label: "Ver carteira", onSelect: () => go("carteira", { pessoa: personId }) }]
      : []),
  ];
  const links = [
    ...(a.appointmentId && can("appointments.read")
      ? [{ key: "agenda", label: "Abrir o agendamento", href: `/agendamentos/${a.appointmentId}` }]
      : []),
    ...(can("patients.read") ? [{ key: "cadastro", label: "Abrir o cadastro", href: `/pacientes/${personId}` }] : []),
  ];
  const listId = `doses-${a.key.replaceAll(":", "-")}`;
  return (
    <tr role="row" data-open={open || undefined}>
      <td role="cell" data-cell="when">
        <When a={a} zone={zone} today={today} />
      </td>
      <td role="cell" data-cell="main">
        <span className={styles.name}>{name}</span>
        <span className={quiet}>
          {personText(a.patient, today)}
          {(repeated || showUnit) && (
            <span className="font-medium text-foreground">
              {[showUnit && a.unit.name, repeated && a.code && `Atend.\u00a0${a.code}`]
                .filter(Boolean)
                .map((text) => ` · ${text}`)
                .join("")}
            </span>
          )}
        </span>
      </td>
      <td role="cell" data-cell="doses">
        <span className="line-clamp-2 font-medium">{first?.vaccine.name ?? "Nenhuma dose neste atendimento"}</span>
        <span className="flex flex-wrap items-center gap-x-1.5">
          <span className={styles.dose}>
            {first && (
              <span className="text-xs text-muted-foreground">
                {first.number && first.count && first.count > 1
                  ? `Dose ${first.number} de ${first.count}`
                  : "Dose única"}
              </span>
            )}
            <OriginChip origin={first?.origin ?? null} title={first?.packageName} />
            {rest > 0 && (
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={listId}
                aria-label={`${expanded ? "Fechar" : "Mostrar"} as ${a.doses.length} doses de ${name}`}
                onClick={() => setExpanded(!expanded)}
                className="-my-0.5 inline-flex min-h-6 items-center gap-0.5 rounded-md px-1 text-xs font-semibold text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                +{rest} {rest === 1 ? "dose" : "doses"}
                <ChevronDown
                  aria-hidden="true"
                  className={cn(
                    "size-3.5 transition-transform motion-reduce:transition-none",
                    expanded && "rotate-180",
                  )}
                />
              </button>
            )}
          </span>
          {blocked.length > 0 && !expanded && (
            <span className="text-xs font-medium text-danger">
              {blocked.length === 1
                ? C.VACCINATION_BLOCKS[blocked[0]!.block!].title
                : `${blocked.length} com impedimento`}
            </span>
          )}
        </span>
      </td>
      <td role="cell" data-cell="time">
        <Time a={a} asOf={asOf} />
        {a.professional && (
          <span className={cn(quiet, "truncate")}>{a.mine ? "Com você" : `Com ${a.professional.name}`}</span>
        )}
      </td>
      <td role="cell" data-cell="action">
        <div className={styles.actions}>
          {canArrive && (
            <Button
              size="sm"
              className="h-9 px-3"
              loading={busy}
              onClick={arrive}
              aria-label={`Registrar chegada: ${name}`}
            >
              Registrar chegada
            </Button>
          )}
          {direct && !canArrive && !main && (
            <Button
              size="sm"
              className="h-9 px-3"
              onClick={() => onDose(first!.entitlementId!)}
              aria-label={`Conferir dose: ${name}`}
            >
              Conferir dose
            </Button>
          )}
          {main && (
            <Button
              size="sm"
              variant={["Conferir", "Continuar"].includes(main) ? "default" : "outline"}
              className="h-9 px-3"
              onClick={onOpen}
              aria-label={`${main}: ${name}${repeated && a.code ? `, atendimento ${a.code}` : ""}`}
            >
              {main}
            </Button>
          )}
          <RowMenu compact label={name} actions={actions} links={links} />
        </div>
      </td>
      {expanded && (
        <td role="cell" data-cell="more">
          <ul id={listId} aria-label={`Doses de ${name}`} className="divide-y rounded-lg border bg-card">
            {a.doses.map((d, i) => (
              <li key={d.entitlementId ?? i} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <span className="min-w-0 flex-1 basis-48 font-medium">
                  {doseText(d)}
                  <span className={quiet}>
                    {[
                      d.packageName,
                      d.saleNumber !== null && `Venda nº ${d.saleNumber}`,
                      d.reservedLot && `Lote ${d.reservedLot} reservado`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <OriginChip origin={d.origin} title={d.packageName} />
                <span className="text-xs font-medium">{DOSE_STATUS[d.status][0]}</span>
                {d.payment && <PaymentChip status={d.payment} />}
                {d.block && (
                  <span className="text-xs font-medium text-danger">{C.VACCINATION_BLOCKS[d.block].title}</span>
                )}
                {direct && d.entitlementId && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-9"
                    onClick={() => onDose(d.entitlementId!)}
                    aria-label={`Conferir ${doseText(d)}, ${name}`}
                  >
                    Conferir
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </td>
      )}
    </tr>
  );
}

/** Uma aplicação de hoje. */
export function AppliedRow({
  record: r,
  today,
  showUnit,
  open,
  onOpen,
}: {
  record: C.VaccinationHistoryRow;
  today: string;
  showUnit: boolean;
  open: boolean;
  onOpen: () => void;
}) {
  const { session } = useCenter();
  const zone = zoneOf(session, r.unit.id);
  const day = C.localDateTimeOf(new Date(r.appliedAt), zone).date;
  return (
    <tr role="row" data-open={open || undefined}>
      <td role="cell" data-cell="when">
        <span className="block text-base font-semibold">{hour(r.appliedAt, zone)}</span>
        <span className={quiet}>{day === today ? "Aplicada" : relativeDay(day, today)}</span>
      </td>
      <td role="cell" data-cell="main">
        <span className={styles.name}>{r.patient.name}</span>
        <span className={quiet}>{personText(r.patient, today)}</span>
        {showUnit && <span className={cn(quiet, "font-medium text-foreground")}>{r.unit.name}</span>}
      </td>
      <td role="cell" data-cell="doses">
        <span className="block">
          {r.vaccineName} · {C.APPLICATION_DOSE_LABELS[r.dose]}
        </span>
        <span className={cn(quiet, "wrap-anywhere")}>
          Lote {r.lotNumber}
          {r.correction && " · registro corrigido"}
        </span>
      </td>
      <td role="cell" data-cell="time">
        <span className="line-clamp-2 text-xs leading-4">{r.vaccinatorName}</span>
      </td>
      <td role="cell" data-cell="action">
        <div className={styles.actions}>
          <Button
            size="sm"
            variant="outline"
            className="h-9 px-3"
            onClick={onOpen}
            aria-label={`Ver registro: ${r.vaccineName}, ${r.patient.name}`}
          >
            Ver registro
          </Button>
        </div>
      </td>
    </tr>
  );
}
