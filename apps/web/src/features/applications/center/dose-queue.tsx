"use client";
// O que a fila de doses consulta, filtra e oferece em cada linha. As regras são uma só; o desenho é de cada tela: a da Central
// anterior (`room.tsx`) e a das Doses pendentes na Central nova (`../room/pending-view.tsx`).
import { useCallback, useMemo } from "react";
import * as C from "@sl/contracts";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { RecordAction } from "@/components/ds/record-actions";
import { createAppointmentsData } from "@/features/appointments/data";
import { type Applied, Chip, Choice, MoreFilters, Panel, shortDate } from "@/features/finance/workspace/ui";
import { problemMessage } from "@/lib/api/problem";
import { LotBox, RangeBox } from "./filters";
import { scheduleHref } from "./links";
import { useCountedList } from "./lists";
import { PersonLine, useCenter, useVaccineOptions } from "./shared";
import { oneOf, useCenterScope, useCenterUrl, useSearch, validDate, validId } from "./url";

export const PERIODS = C.VACCINATION_QUEUE_PERIODS;
export type QueueItem = C.VaccinationDose & { id: string };

/** A consulta da fila com o que está no endereço. `pending` muda só o recorte inicial: sem horário, em todas as datas. */
export function useDoseQueue(pending: boolean) {
  const { api, can } = useCenter();
  const scope = useCenterScope();
  const { params, update } = useCenterUrl();
  const { typed, setTyped, search } = useSearch(pending ? "pendentes" : "sala");
  const canApply = can("applications.write");
  const canSell = can("sales.read");

  const linked = validId(params.get("entitlementId"));
  const focus = oneOf(C.VACCINATION_QUEUE_FOCUSES, params.get("foco"));
  const status = oneOf(C.VACCINATION_QUEUE_STATUSES, params.get("situacao")) ?? (pending ? "unscheduled" : "open");
  const from = validDate(params.get("de"));
  const to = validDate(params.get("ate"));
  const range = params.get("periodo") === "range" && !!from && !!to && from <= to;
  // Quem procura uma pessoa quer achar a dose dela em qualquer data; o período escolhido à mão continua valendo.
  const period: C.VaccinationQueuePeriod = range
    ? "range"
    : (oneOf(PERIODS, params.get("periodo")) ?? (pending || search || (linked && !canApply) ? "all" : "today"));
  const vaccineId = validId(params.get("vacina"));
  const origin = oneOf(C.APPLICATION_ORIGIN_KINDS, params.get("origem"));
  const payment = canSell ? oneOf(C.VACCINATION_PAYMENT_FILTERS, params.get("pagamento")) : null;
  const lot = params.get("lote") ?? "";
  // Quem não aplica chega pelo atalho à linha da dose, e não à conferência.
  const only = linked && !canApply && !params.get("atendimento") ? linked : null;

  const { list, meta, fresh } = useCountedList(
    useCallback(
      async (cursor?: string) => {
        const page = await api.queue({
          unitId: scope.unitId,
          status,
          period,
          from: range ? from : null,
          to: range ? to : null,
          focus,
          search,
          entitlementId: only,
          vaccineId,
          lot,
          origin,
          payment,
          cursor: cursor ?? null,
        });
        return {
          items: page.items.map((i): QueueItem => ({ ...i, id: i.entitlementId })),
          nextCursor: page.nextCursor,
          // A hora em que esta resposta chegou, no relógio de quem olha: a consulta de doses não traz a do servidor.
          meta: { ...page, receivedAt: new Date().toISOString() },
        };
      },
      [api, scope.unitId, status, period, range, from, to, focus, search, only, vaccineId, lot, origin, payment],
    ),
    scope.unitId,
  );
  const seen = useMemo(() => list.items.map((i) => i.vaccine), [list.items]);
  const vaccines = useVaccineOptions(seen);
  const today = meta?.today ?? C.localDateTimeOf(new Date(), scope.timezone).date;

  const clear = () => {
    setTyped("");
    update({
      situacao: null,
      periodo: null,
      de: null,
      ate: null,
      foco: null,
      vacina: null,
      origem: null,
      pagamento: null,
      lote: null,
      ...(only ? { entitlementId: null } : {}),
    });
  };
  const applied: Applied[] = [
    ...(focus
      ? [
          {
            key: "foco",
            label: focus === "waiting" ? "Aguardando agora" : "Retornos em atraso",
            onRemove: () => update({ foco: null }),
          },
        ]
      : []),
    ...(only ? [{ key: "dose", label: "Só a dose do atalho", onRemove: () => update({ entitlementId: null }) }] : []),
    ...(search ? [{ key: "busca", label: `Busca: ${search}`, onRemove: () => setTyped("") }] : []),
    ...(range
      ? [
          {
            key: "periodo",
            label: `De ${shortDate(from!)} a ${shortDate(to!)}`,
            onRemove: () => update({ periodo: null, de: null, ate: null }),
          },
        ]
      : []),
    ...(vaccineId
      ? [
          {
            key: "vacina",
            label: vaccines.find((v) => v.id === vaccineId)?.name ?? "Vacina escolhida",
            onRemove: () => update({ vacina: null }),
          },
        ]
      : []),
    ...(lot ? [{ key: "lote", label: `Lote ${lot}`, onRemove: () => update({ lote: null }) }] : []),
    ...(origin
      ? [{ key: "origem", label: C.APPLICATION_ORIGIN_LABELS[origin], onRemove: () => update({ origem: null }) }]
      : []),
    ...(payment
      ? [
          {
            key: "pagamento",
            label: `Pagamento: ${C.VACCINATION_PAYMENT_FILTER_LABELS[payment].toLowerCase()}`,
            onRemove: () => update({ pagamento: null }),
          },
        ]
      : []),
  ];
  return {
    list,
    meta,
    fresh,
    today,
    typed,
    setTyped,
    search,
    linked,
    only,
    focus,
    status,
    period,
    range,
    from,
    to,
    vaccineId,
    vaccines,
    origin,
    payment,
    lot,
    applied,
    clear,
  };
}
export type DoseQueue = ReturnType<typeof useDoseQueue>;

/** Os filtros menos usados, iguais nas duas telas. */
export function DoseFilters({
  queue: { vaccineId, vaccines, origin, payment, lot, range, from, to },
}: {
  queue: DoseQueue;
}) {
  const { can } = useCenter();
  const { update } = useCenterUrl();
  const canSell = can("sales.read");
  return (
    <MoreFilters count={[vaccineId, lot, origin, payment, range].filter(Boolean).length}>
      <Choice
        label="Vacina"
        value={vaccineId ?? ""}
        options={[["", "Todas"], ...vaccines.map((v) => [v.id, v.name] as const)]}
        onChange={(v) => update({ vacina: v || null })}
      />
      <Choice
        label="Origem"
        value={origin ?? ""}
        options={[
          ["", "Todas"],
          ...C.APPLICATION_ORIGIN_KINDS.map((o) => [o, C.APPLICATION_ORIGIN_LABELS[o]] as const),
        ]}
        onChange={(v) => update({ origem: v || null })}
      />
      {canSell && (
        <Choice
          label="Pagamento"
          value={payment ?? ""}
          options={[
            ["", "Todos"],
            ...C.VACCINATION_PAYMENT_FILTERS.map((p) => [p, C.VACCINATION_PAYMENT_FILTER_LABELS[p]] as const),
          ]}
          onChange={(v) => update({ pagamento: v || null })}
        />
      )}
      <LotBox label="Lote reservado" value={lot} onChange={(v) => update({ lote: v || null })} />
      <RangeBox from={from} to={to} onChange={(v) => update(v)} />
    </MoreFilters>
  );
}

/** O que dá para fazer com uma dose da fila, conforme a unidade e as permissões de quem olha. */
export function useDoseActions(
  dose: C.VaccinationDose,
  { onForecast, onChanged }: { onForecast: () => void; onChanged: () => void },
) {
  const { session, can } = useCenter();
  const { go } = useCenterUrl();
  const appointments = useMemo(() => createAppointmentsData(session), [session]);
  const name = dose.patient?.name ?? "Pessoa a definir";
  const here = dose.unit.id === session.activeUnitId;
  const booking = dose.appointment;
  const actions: RecordAction[] = [
    ...(here && booking?.status === "arrived" && can("appointments.attend")
      ? [
          {
            key: "start",
            label: "Marcar em atendimento",
            onSelect: () => {
              void (async () => {
                try {
                  const { version } = await appointments.get(booking.id);
                  await appointments.startService(booking.id, { version });
                  toast.success(`${name}: em atendimento.`);
                  onChanged();
                } catch (error) {
                  toast.error(problemMessage(error));
                }
              })();
            },
          },
        ]
      : []),
    ...(dose.patient && can("applications.write") && here
      ? [
          {
            key: "forecast",
            label: dose.forecast ? "Rever a data do retorno" : "Definir a data do retorno",
            onSelect: onForecast,
          },
        ]
      : []),
    ...(dose.patient && can("applications.read")
      ? [{ key: "card", label: "Ver carteira", onSelect: () => go("carteira", { pessoa: dose.patient!.personId }) }]
      : []),
  ];
  const links = [
    ...(booking && can("appointments.read")
      ? [{ key: "agenda", label: "Abrir o agendamento", href: `/agendamentos/${booking.id}` }]
      : dose.patient && here && can("appointments.manage")
        ? [
            {
              key: "agendar",
              label: "Agendar",
              href: scheduleHref(dose.patient.personId, dose.entitlementId, dose.day),
            },
          ]
        : []),
    ...(dose.patient && can("patients.read")
      ? [{ key: "cadastro", label: "Abrir o cadastro", href: `/pacientes/${dose.patient.personId}` }]
      : []),
  ];
  return { name, here, booking, actions, links };
}

/** A pessoa procurada tem dose na fila de outra unidade: diz onde e o que fazer, sem dado financeiro. */
export function Elsewhere({
  items,
  today,
  onHere,
  onThere,
}: {
  items: C.VaccinationQueuePage["elsewhere"];
  today: string;
  onHere?: (entitlementId: string) => void;
  onThere?: (entitlementId: string, unit: { id: string; name: string }) => void;
}) {
  const { session } = useCenter();
  return (
    <Panel title="Também em outras unidades">
      <ul className="divide-y">
        {items.map((e) => (
          <li key={e.entitlementId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
            <div className="min-w-0">
              <p className="font-semibold">{e.patient.name}</p>
              <PersonLine person={e.patient} today={today} />
              <p>
                {e.vaccine.name} · <span className="font-medium">{e.unit.name}</span>
              </p>
              {e.block && (
                <p className="text-xs">
                  <span className="font-medium text-danger">{C.VACCINATION_BLOCKS[e.block].title}.</span>{" "}
                  {C.VACCINATION_BLOCKS[e.block].how}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!e.block && <Chip tone="success">Pode ser aplicada aqui</Chip>}
              {!e.block && onHere && (
                <Button size="sm" className="h-9" onClick={() => onHere(e.entitlementId)}>
                  Conferir nesta unidade
                </Button>
              )}
              {onThere && session.units.some((u) => u.id === e.unit.id) && (
                <Button size="sm" variant="outline" className="h-9" onClick={() => onThere(e.entitlementId, e.unit)}>
                  Abrir em {e.unit.name}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
