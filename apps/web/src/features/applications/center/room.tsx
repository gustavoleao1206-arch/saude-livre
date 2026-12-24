"use client";
import Link from "next/link";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { CalendarPlus, Syringe } from "lucide-react";
import * as C from "@sl/contracts";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { RecordAction } from "@/components/ds/record-actions";
import { createAppointmentsData } from "@/features/appointments/data";
import {
  type Applied,
  AppliedFilters,
  Chip,
  Choice,
  MoreFilters,
  Panel,
  SearchBox,
  shortDate,
  Toolbar,
} from "@/features/finance/workspace/ui";
import { problemMessage } from "@/lib/api/problem";
import { DosePanel } from "./dose-panel";
import { ForecastDialog, type ForecastTarget } from "./forecast-dialog";
import { LotBox, RangeBox } from "./filters";
import { CenterFrame } from "./frame";
import { Indicators, useSummary } from "./indicators";
import {
  doseNumber,
  DoseSituation,
  hour,
  longDay,
  Note,
  originText,
  PaymentChip,
  PersonLine,
  relativeDay,
  useCenter,
  useVaccineOptions,
} from "./shared";
import { useLive } from "../room/live";
import { RoomPanels } from "../room/panels";
import { useRoomView } from "../room/rollout";
import { scheduleHref } from "./links";
import { useCountedList } from "./lists";
import { SwitchUnit } from "./switch-unit";
import { CenterCell, CenterRow, CenterTable, CountTabs, ListState, RowMenu } from "./table";
import { oneOf, useCenterScope, useCenterUrl, useSearch, validDate, validId, zoneOf } from "./url";

const PERIODS = C.VACCINATION_QUEUE_PERIODS;
type QueueItem = C.VaccinationDose & { id: string };

/**
 * A fila de doses contratadas ainda não aplicadas. A mesma lista serve a Sala (hoje) e as Doses pendentes (sem horário, em
 * todas as datas): muda só o recorte inicial. Com a sala por atendimento ligada (ADR-0074), a mesma lista é a consulta de
 * doses por data e situação (`consult`), e a conferência abre no painel de lá.
 */
export function RoomView({ pending = false, consult = false }: { pending?: boolean; consult?: boolean }) {
  const { api, session, can } = useCenter();
  const scope = useCenterScope();
  const { params, update } = useCenterUrl();
  const modern = useRoomView().enabled;
  const summary = useSummary(!modern);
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
          meta: page,
        };
      },
      [api, scope.unitId, status, period, range, from, to, focus, search, only, vaccineId, lot, origin, payment],
    ),
    scope.unitId,
  );
  // Com a sala por atendimento, as doses também se atualizam sozinhas, menos na busca por CPF, que conta no limite da hora.
  useLive(() => {
    if (modern && search.replace(/\D/g, "").length !== 11) list.refresh();
  });
  const seen = useMemo(() => list.items.map((i) => i.vaccine), [list.items]);
  const vaccines = useVaccineOptions(seen);
  const today = meta?.today ?? C.localDateTimeOf(new Date(), scope.timezone).date;

  const [moving, setMoving] = useState<{ entitlementId: string; unit: { id: string; name: string } }>();
  const [forecasting, setForecasting] = useState<ForecastTarget>();
  const refresh = () => {
    list.reload();
    summary.reload();
  };
  // Uma dose foi registrada, ou pode ter sido: a fila recarrega quando a conferência sai da frente, por qualquer caminho,
  // inclusive o "voltar" do navegador.
  const stale = useRef(false);
  const onLeave = useEffectEvent(refresh);
  useEffect(() => {
    if (!stale.current) return;
    stale.current = false;
    onLeave();
  }, [linked]);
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
  const others = meta?.counts && !list.items.length ? meta.counts.period.all : 0;
  const open = (dose: C.VaccinationDose) => {
    if (dose.unit.id === session.activeUnitId) update({ entitlementId: dose.entitlementId });
    else setMoving({ entitlementId: dose.entitlementId, unit: dose.unit });
  };

  return (
    <CenterFrame
      view={pending ? "pendentes" : "sala"}
      subtitle={longDay(today)}
      action={
        consult ? (
          <Button
            variant="outline"
            className="bg-card"
            onClick={() => update({ situacao: null, periodo: null, de: null, ate: null, foco: null, origem: null })}
          >
            Voltar à fila de hoje
          </Button>
        ) : canApply && !scope.all && !modern ? (
          <NextPatient key={session.activeUnitId} waiting={summary.data?.indicators.waiting} />
        ) : can("appointments.manage") ? (
          <Button asChild>
            <Link href="/agendamentos/novo">
              <CalendarPlus aria-hidden="true" />
              Novo agendamento
            </Link>
          </Button>
        ) : undefined
      }
    >
      {!pending && !consult && (
        <Indicators
          state={summary}
          active={focus === "waiting" ? "waiting" : payment === "paid" && period === "all" ? "paid" : undefined}
        />
      )}
      {scope.all && canApply && !modern && (
        <Note>
          Você está vendo todas as unidades. Para conferir uma dose, o sistema pede a unidade em que ela vai ser
          aplicada.
        </Note>
      )}
      <Panel>
        <div className="space-y-3 border-b p-3 sm:p-4">
          <Toolbar>
            <SearchBox
              label="Buscar na fila"
              placeholder={
                can("patients.read") ? "Nome, código, CPF completo ou nº da venda" : "Nome, código ou nº da venda"
              }
              value={typed}
              onChange={setTyped}
            />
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
          </Toolbar>
          <CountTabs
            label="Período"
            value={period === "range" ? null : (period as (typeof PERIODS)[number])}
            options={PERIODS.map((p) => ({
              id: p,
              label: C.VACCINATION_QUEUE_PERIOD_LABELS[p],
              count: meta?.counts?.period[p],
            }))}
            onChange={(p) => update({ periodo: p, de: null, ate: null })}
          />
          <CountTabs
            label="Situação"
            value={status}
            options={C.VACCINATION_QUEUE_STATUSES.map((v) => ({
              id: v,
              label: C.VACCINATION_QUEUE_STATUS_LABELS[v],
              count: meta?.counts?.status[v],
            }))}
            onChange={(v) => update({ situacao: v })}
          />
          <p className="text-xs text-muted-foreground">
            Agendadas mais pendentes dão “Todas em aberto”. As reservadas já contam entre as agendadas.
          </p>
          <AppliedFilters items={applied} onClear={clear} />
        </div>
        {list.items.length > 0 && (
          <CenterTable
            caption="Fila de doses"
            columns={[
              { label: "Quando", kind: "when" },
              { label: "Paciente", kind: "main" },
              { label: "Vacina e dose", kind: "info" },
              { label: "Situação", kind: "info" },
              { label: canSell ? "Origem e pagamento" : "Origem", kind: "extra" },
              { label: "Ação", kind: "action" },
            ]}
          >
            {list.items.map((dose) => (
              <DoseRow
                key={dose.id}
                dose={dose}
                today={today}
                showUnit={scope.all}
                open={linked === dose.id}
                onOpen={() => open(dose)}
                onForecast={() =>
                  setForecasting({
                    unitId: dose.unit.id,
                    person: dose.patient!,
                    vaccine: dose.vaccine,
                    entitlementId: dose.entitlementId,
                  })
                }
                onChanged={refresh}
              />
            ))}
          </CenterTable>
        )}
        <ListState
          list={list}
          noun={["dose", "doses"]}
          total={period === "range" ? null : meta?.counts?.status[status]}
          empty={{
            title: "Nenhuma dose encontrada para estes filtros",
            description:
              others > 0
                ? `Há ${others.toLocaleString("pt-BR")} ${others === 1 ? "dose" : "doses"} em outras datas com os mesmos filtros.`
                : search
                  ? "Confira a escrita do nome, ou procure pelo código da pessoa ou pelo número da venda."
                  : "Quando houver uma dose contratada neste recorte, ela aparece aqui.",
            action: (
              <div className="flex flex-wrap justify-center gap-2">
                {others > 0 && (
                  <Button onClick={() => update({ periodo: "all", de: null, ate: null })}>Ver todas as datas</Button>
                )}
                <Button variant="outline" onClick={clear}>
                  Limpar filtros
                </Button>
                {can("appointments.read") && (
                  <Button asChild variant="outline">
                    <Link href="/agendamentos">Ver agenda</Link>
                  </Button>
                )}
              </div>
            ),
          }}
        />
      </Panel>
      {fresh?.elsewhereLimited && (
        <Note tone="warning">
          Você chegou ao limite de buscas desta hora, e as outras unidades não foram procuradas. A fila desta unidade
          está completa. Para as outras, troque a unidade ou busque de novo mais tarde.
        </Note>
      )}
      {!!fresh?.elsewhere.length && (
        <Elsewhere
          items={fresh.elsewhere}
          today={today}
          onHere={canApply && !scope.all ? (id) => update({ entitlementId: id }) : undefined}
          onThere={canApply ? (entitlementId, unit) => setMoving({ entitlementId, unit }) : undefined}
        />
      )}
      {modern && (
        <RoomPanels
          rows={[]}
          onChanged={() => {
            list.refresh();
          }}
        />
      )}
      {!modern && linked && canApply && (
        <DosePanel
          key={linked}
          entitlementId={linked}
          onChanged={() => void (stale.current = true)}
          onClose={() => update({ entitlementId: null })}
          onNext={(id) => update({ entitlementId: id })}
        />
      )}
      {moving && <SwitchUnit {...moving} onClose={() => setMoving(undefined)} />}
      {forecasting && (
        <ForecastDialog
          target={forecasting}
          onClose={() => setForecasting(undefined)}
          onDone={() => {
            setForecasting(undefined);
            refresh();
          }}
        />
      )}
    </CenterFrame>
  );
}

/**
 * A ação principal da sala: abre a conferência de quem está esperando há mais tempo. Nada é registrado ao abrir. Sem o
 * número (carregando, ou com falha), o botão continua valendo: não saber não é o mesmo que ninguém esperar.
 */
function NextPatient({ waiting }: { waiting: number | undefined }) {
  const { api, session } = useCenter();
  const { update } = useCenterUrl();
  const [busy, setBusy] = useState(false);
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  return (
    <Button
      loading={busy}
      disabled={waiting === 0}
      onClick={async () => {
        setBusy(true);
        try {
          const page = await api.queue({ unitId: session.activeUnitId, period: "all", focus: "waiting", limit: 1 });
          // Enquanto a resposta vinha, a pessoa saiu da sala ou já abriu outra dose: a conferência aberta não muda sozinha.
          if (!here.current || new URLSearchParams(window.location.search).has("entitlementId")) return;
          const first = page.items[0];
          if (first) update({ entitlementId: first.entitlementId });
          else toast.info("Ninguém está aguardando agora.");
        } catch (error) {
          toast.error(problemMessage(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Syringe aria-hidden="true" />
      {waiting === 0 ? "Ninguém aguardando" : "Atender próximo"}
    </Button>
  );
}

function When({ dose, today }: { dose: C.VaccinationDose; today: string }) {
  const { session } = useCenter();
  if (dose.appointment) {
    const zone = zoneOf(session, dose.unit.id);
    return (
      <>
        <span className="block text-base leading-6 font-semibold">{hour(dose.appointment.startsAt, zone)}</span>
        <span className="block text-xs text-muted-foreground">
          {dose.day && dose.day !== today
            ? `${shortDate(dose.day)} · ${relativeDay(dose.day, today)}`
            : C.VACCINATION_DAY_BASIS_LABELS.appointment}
        </span>
      </>
    );
  }
  if (dose.day)
    return (
      <>
        <span className="block font-semibold">
          {dose.day === today ? "Hoje" : shortDate(dose.day)}
          {dose.day !== today && (
            <span className="font-normal text-muted-foreground"> · {relativeDay(dose.day, today)}</span>
          )}
        </span>
        <span className="block text-xs whitespace-normal text-muted-foreground">
          {dose.dayBasis && C.VACCINATION_DAY_BASIS_LABELS[dose.dayBasis]}
        </span>
      </>
    );
  return (
    <>
      <span className="block font-semibold">Sem data</span>
      <span className="block text-xs whitespace-normal text-muted-foreground">
        {dose.undatedReason && C.VACCINATION_UNDATED_REASON_LABELS[dose.undatedReason]}
      </span>
    </>
  );
}
function DoseRow({
  dose,
  today,
  showUnit,
  open,
  onOpen,
  onForecast,
  onChanged,
}: {
  dose: C.VaccinationDose;
  today: string;
  showUnit: boolean;
  open: boolean;
  onOpen: () => void;
  onForecast: () => void;
  onChanged: () => void;
}) {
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
  return (
    <CenterRow open={open} name={name} when={<When dose={dose} today={today} />}>
      <CenterCell kind="main">
        <span className="block font-semibold">{name}</span>
        {dose.patient && <PersonLine person={dose.patient} today={today} />}
        {showUnit && <span className="block text-xs font-medium">{dose.unit.name}</span>}
      </CenterCell>
      <CenterCell kind="info">
        <span className="block font-medium">{dose.vaccine.name}</span>
        <span className="block text-xs text-muted-foreground">{doseNumber(dose.number, dose.count)}</span>
      </CenterCell>
      <CenterCell kind="info">
        <DoseSituation dose={dose} />
        {dose.block && (
          <span className="mt-1 block text-xs font-medium text-danger">{C.VACCINATION_BLOCKS[dose.block].title}</span>
        )}
        {dose.forecast?.status === "review" && (
          <span className="mt-1 block text-xs text-warning">Data esperando validação</span>
        )}
      </CenterCell>
      <CenterCell kind="extra">
        <span className="block">{originText(dose.origin)}</span>
        <span className="block text-xs text-muted-foreground">
          {dose.packageBalance
            ? `${dose.packageBalance.applied} de ${dose.packageBalance.total} aplicadas · ${dose.packageBalance.open} em aberto`
            : ""}
          {dose.packageBalance ? " · " : ""}Venda nº {dose.saleNumber}
        </span>
        {dose.usableUntil && (
          <span className="block text-xs text-muted-foreground">Usar até {shortDate(dose.usableUntil)}</span>
        )}
        {dose.payment && (
          <span className="mt-1 block">
            <PaymentChip status={dose.payment} />
          </span>
        )}
      </CenterCell>
      <CenterCell kind="action">
        {can("applications.write") ? (
          <Button
            size="sm"
            className="h-9 px-3"
            onClick={onOpen}
            aria-label={`${booking?.status === "in_service" ? "Continuar" : "Conferir dose"}: ${dose.vaccine.name}, ${name}`}
          >
            {booking?.status === "in_service" ? "Continuar" : "Conferir dose"}
          </Button>
        ) : links[0] && links[0].key !== "cadastro" ? (
          <Button asChild size="sm" variant="outline" className="h-9 px-3">
            <Link href={links[0].href}>{links[0].label}</Link>
          </Button>
        ) : null}
        <RowMenu label={`${dose.vaccine.name}, ${name}`} actions={actions} links={links} />
      </CenterCell>
    </CenterRow>
  );
}
/** A pessoa procurada tem dose na fila de outra unidade: diz onde e o que fazer, sem dado financeiro. */
function Elsewhere({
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
