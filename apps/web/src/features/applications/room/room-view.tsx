"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, CalendarPlus, CheckCircle2, Clock3, Hourglass, Syringe } from "lucide-react";
import * as C from "@sl/contracts";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  type Applied,
  AppliedFilters,
  Choice,
  MoreFilters,
  Panel,
  plural,
  SearchBox,
  shortDate,
} from "@/features/finance/workspace/ui";
import { Modal, useLoad } from "@/features/purchases/shared";
import { problemMessage } from "@/lib/api/problem";
import { LotBox } from "../center/filters";
import { CenterFrame } from "../center/frame";
import { useCountedList } from "../center/lists";
import { RoomView } from "../center/room";
import { isUncertain, Note, useCenter, useVaccineOptions } from "../center/shared";
import { SwitchUnit } from "../center/switch-unit";
import { ListState } from "../center/table";
import { oneOf, useCenterScope, useCenterUrl, useSearch, validDate, validId } from "../center/url";
import { LiveStatus, useLive } from "./live";
import { RoomPanels } from "./panels";
import type { Stage } from "./parts";
import { AppliedRow, AttendanceRow, QueueTable } from "./row";
import styles from "./room.module.css";

/** A etapa no endereço, em português e sem dado de ninguém. */
const STAGE_PARAMS = {
  fila: "waiting",
  atendimento: "in_service",
  chegar: "expected",
  aplicadas: "applied",
  compras: "purchase",
  iniciados: "started",
} as const satisfies Record<string, Stage>;
type StageParam = keyof typeof STAGE_PARAMS;
const STAGE_KEYS = Object.keys(STAGE_PARAMS) as StageParam[];
export const stageParam = (stage: Stage) => STAGE_KEYS.find((k) => STAGE_PARAMS[k] === stage)!;
const STAGE_TEXT: Record<Stage, { label: string; hint: string; empty: string }> = {
  waiting: { label: "Na fila", hint: "chegaram e esperam", empty: "Ninguém está esperando agora" },
  in_service: { label: "Em atendimento", hint: "na sala agora", empty: "Ninguém está em atendimento agora" },
  expected: { label: "A chegar", hint: "previstos para hoje", empty: "Ninguém mais é esperado hoje" },
  applied: { label: "Doses aplicadas", hint: "hoje", empty: "Nenhuma dose foi aplicada hoje" },
  purchase: { label: "Compras fora da fila", hint: "hoje", empty: "Nenhuma compra de hoje está fora da fila" },
  started: { label: "Atendimentos iniciados", hint: "no período", empty: "Nenhum atendimento começou neste período" },
};

/**
 * A Sala de vacinação: a fila de hoje por atendimento. Um atalho com período ou situação das doses (dos links salvos e da
 * Visão geral) abre a consulta de doses, que é a mesma lista da Central anterior e das Doses pendentes.
 */
export function AttendanceRoom() {
  const { params } = useCenterUrl();
  const doses =
    params.get("foco") !== "waiting" &&
    (!!params.get("periodo") ||
      !!params.get("situacao") ||
      params.get("foco") === "overdue" ||
      params.get("origem") === "single");
  return doses ? <RoomView consult /> : <DayRoom />;
}

const isCpf = (text: string) => text.replace(/\D/g, "").length === 11;
type Unit = C.VaccinationAttendance["unit"];
type Row = C.VaccinationAttendance & { id: string };
/** Os filtros da fila, no endereço. A busca fica só na memória da página. */
function useRoomFilters() {
  const { can } = useCenter();
  const { params } = useCenterUrl();
  const stage: Stage = STAGE_PARAMS[oneOf(STAGE_KEYS, params.get("etapa")) ?? "fila"];
  const from = validDate(params.get("de"));
  const to = validDate(params.get("ate"));
  const ranged = stage === "started" && !!from && !!to && from <= to;
  return {
    stage: stage === "started" && !ranged ? ("waiting" as Stage) : stage,
    from: ranged ? from : null,
    to: ranged ? to : null,
    vaccineId: validId(params.get("vacina")),
    lot: params.get("lote") ?? "",
    origin: oneOf(C.VACCINATION_ORIGINS, params.get("origem")),
    professionalId: validId(params.get("profissional")),
    payment: can("sales.read") ? oneOf(C.VACCINATION_PAYMENT_FILTERS, params.get("pagamento")) : null,
  };
}

function DayRoom() {
  const { api, session, can } = useCenter();
  const scope = useCenterScope();
  const { params, update } = useCenterUrl();
  const { typed, setTyped, search, submit } = useSearch("sala");
  const { stage, from, to, vaccineId, lot, origin, professionalId, payment } = useRoomFilters();
  const applied = stage === "applied";
  const { list, fresh, meta } = useCountedList(
    useCallback(
      async (cursor?: string) => {
        const page = await api.room({
          unitId: scope.unitId,
          stage: applied ? "waiting" : (stage as Exclude<Stage, "applied">),
          search,
          vaccineId,
          lot,
          origin,
          payment,
          professionalId,
          from,
          to,
          cursor: cursor ?? null,
          // Nas doses aplicadas a lista é a do Histórico: daqui saem só os totais.
          limit: applied ? 1 : 25,
        });
        return {
          items: applied ? [] : page.items.map((i): Row => ({ ...i, id: i.key })),
          nextCursor: applied ? null : page.nextCursor,
          meta: page,
        };
      },
      [api, scope.unitId, applied, stage, search, vaccineId, lot, origin, payment, professionalId, from, to],
    ),
    scope.unitId,
  );
  // Cada consulta pelo CPF conta no limite da hora e fica na auditoria: com ele na busca, a tela não se repete sozinha.
  const byCpf = isCpf(search);
  useLive(() => {
    if (!byCpf) list.refresh();
  });
  const today = meta?.today ?? C.localDateTimeOf(new Date(), scope.timezone).date;
  const seen = useMemo(() => list.items.flatMap((i) => i.doses.map((d) => d.vaccine)), [list.items]);
  const vaccines = useVaccineOptions(seen);
  const people = useLoad(useCallback(() => api.professionals(), [api]));
  const narrowed = !!(search || vaccineId || lot || origin || payment || professionalId);
  /** Sobe quando algo foi gravado pelo painel: as doses aplicadas têm a sua própria consulta. */
  const [changes, setChanges] = useState(0);
  const onChanged = () => {
    list.refresh();
    setChanges((n) => n + 1);
  };
  const [moving, setMoving] = useState<{ attendanceId?: string; entitlementId?: string; unit: Unit }>();
  const visit = validId(params.get("atendimento"));

  const clear = () => {
    setTyped("");
    update({ vacina: null, lote: null, origem: null, profissional: null, pagamento: null });
  };
  const chips: Applied[] = [
    ...(search ? [{ key: "busca", label: `Busca: ${search}`, onRemove: () => setTyped("") }] : []),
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
      ? [{ key: "origem", label: C.VACCINATION_ORIGIN_LABELS[origin], onRemove: () => update({ origem: null }) }]
      : []),
    ...(professionalId
      ? [
          {
            key: "profissional",
            label: `Com ${people.data?.items.find((p) => p.id === professionalId)?.name ?? "um profissional"}`,
            onRemove: () => update({ profissional: null }),
          },
        ]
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
  // Quem aplicou ou atendeu só vale na fila de hoje: a consulta por datas é de doses, sem profissional.
  const allDates = () => update({ periodo: "all", etapa: null, origem: null, profissional: null });
  const show = (next: Stage) => update({ etapa: next === "waiting" ? null : stageParam(next), de: null, ate: null });
  const open = (row: { appointmentId: string | null; unit: Unit }, entitlementId?: string) => {
    if (row.unit.id !== session.activeUnitId)
      setMoving({ attendanceId: row.appointmentId ?? undefined, entitlementId, unit: row.unit });
    else update({ atendimento: row.appointmentId, entitlementId: entitlementId ?? null });
  };
  // Quem aparece mais de uma vez se distingue pelo código do atendimento.
  const twice = useMemo(() => {
    const count = new Map<string, number>();
    for (const i of list.items) count.set(i.patient.personId, (count.get(i.patient.personId) ?? 0) + 1);
    return count;
  }, [list.items]);
  const elsewhere = narrowed && fresh?.matches ? othersWith(fresh.matches, stage) : [];
  const text = STAGE_TEXT[stage];
  const nobody = !!meta && !meta.next;
  const canAttend = can("appointments.attend") && can("applications.write") && !scope.all;
  const agendaIsMain = canAttend && nobody && can("appointments.read");
  // Com a última resposta válida na tela, a falha da atualização vira um aviso: a fila não some.
  const kept = !!list.error && !!fresh;

  return (
    <CenterFrame
      view="sala"
      agenda={!agendaIsMain}
      action={
        !can("applications.write") && can("appointments.manage") ? (
          <Button asChild variant="outline" className="bg-card">
            <Link href="/agendamentos/novo">
              <CalendarPlus aria-hidden="true" />
              Novo agendamento
            </Link>
          </Button>
        ) : undefined
      }
    >
      <Counters
        stage={stage}
        counts={meta?.counts ?? null}
        matches={(fresh ?? meta)?.matches ?? null}
        failed={!!list.error && !meta}
        onSelect={show}
      />
      <Panel>
        <div className="space-y-2 border-b p-3">
          <div role="search" className="flex flex-wrap items-center gap-2">
            <form
              method="post"
              className="flex min-w-0 flex-1 basis-60"
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              <SearchBox
                label="Buscar na sala"
                placeholder={
                  can("patients.read") ? "Nome, código, CPF completo ou nº da venda" : "Nome, código ou nº da venda"
                }
                value={typed}
                onChange={setTyped}
              />
            </form>
            <MoreFilters count={[vaccineId, lot, origin, payment, professionalId].filter(Boolean).length}>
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
                  ...C.VACCINATION_ORIGINS.map((o) => [o, C.VACCINATION_ORIGIN_LABELS[o]] as const),
                ]}
                onChange={(v) => update({ origem: v || null })}
              />
              <Choice
                label="Profissional"
                value={professionalId ?? ""}
                options={[["", "Todos"], ...(people.data?.items ?? []).map((p) => [p.id, p.name] as const)]}
                onChange={(v) => update({ profissional: v || null })}
              />
              {can("sales.read") && (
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
              <fieldset className="space-y-2 border-t pt-3">
                <legend className="float-left mb-2 w-full text-sm font-medium">Doses fora da fila de hoje</legend>
                <Choice
                  className="clear-both"
                  label="Datas"
                  value=""
                  options={[
                    ["", "Fila de hoje"],
                    ...C.VACCINATION_QUEUE_PERIODS.map(
                      (p) =>
                        [
                          p as string,
                          p === "today" ? "Hoje, dose a dose" : C.VACCINATION_QUEUE_PERIOD_LABELS[p],
                        ] as const,
                    ),
                  ]}
                  onChange={(v) => v && update({ periodo: v, etapa: null, origem: null, profissional: null })}
                />
                <Choice
                  label="Situação"
                  value=""
                  options={[
                    ["", "Fila de hoje"],
                    ...C.VACCINATION_QUEUE_STATUSES.map(
                      (v) => [v as string, C.VACCINATION_QUEUE_STATUS_LABELS[v]] as const,
                    ),
                  ]}
                  onChange={(v) =>
                    v && update({ situacao: v, periodo: "all", etapa: null, origem: null, profissional: null })
                  }
                />
              </fieldset>
            </MoreFilters>
            {agendaIsMain ? (
              <Button asChild>
                <Link href="/agendamentos">
                  <CalendarDays aria-hidden="true" />
                  Ver agenda
                </Link>
              </Button>
            ) : canAttend ? (
              <NextPatient
                narrowed={narrowed || !!typed.trim()}
                load={async () => {
                  // Vale o que está escrito, mesmo antes de a lista responder. A busca por CPF não se repete: usa a resposta
                  // que já veio e, sem ela, trata a pessoa como fora da busca, para a tela perguntar antes de abrir.
                  const asked = typed.trim();
                  const cpf = isCpf(asked);
                  if (cpf && fresh && asked === search) return fresh.next;
                  const page = await api.room({
                    unitId: scope.unitId,
                    stage: "waiting",
                    search: cpf ? "" : asked,
                    vaccineId,
                    lot,
                    origin,
                    payment,
                    professionalId,
                    limit: 1,
                  });
                  return page.next && cpf ? { ...page.next, inResults: false } : page.next;
                }}
                onOpen={(id) => update({ atendimento: id, entitlementId: null })}
                onClear={clear}
                onNobody={list.refresh}
              />
            ) : null}
          </div>
          <AppliedFilters items={chips} onClear={clear} />
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <p className="text-xs text-muted-foreground">
              {narrowed ? "Procurando em: " : ""}
              <span className="font-semibold text-foreground">{text.label}</span>
              {stage === "started" ? `, de ${shortDate(from!)} a ${shortDate(to!)}` : ", hoje"}
              {byCpf && " · na busca por CPF, a lista não se atualiza sozinha"}
            </p>
            <LiveStatus
              asOf={fresh?.asOf}
              timezone={scope.timezone}
              failed={
                kept ? (isUncertain(list.error) ? "Sem conexão com o sistema." : problemMessage(list.error)) : null
              }
              busy={list.busy}
              onRetry={list.reload}
            />
          </div>
          {elsewhere.length > 0 && (
            <p className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-muted-foreground">Também encontrado em:</span>
              {elsewhere.map(([key, n]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => show(key)}
                  className="min-h-7 rounded-md border bg-secondary px-2 font-semibold text-secondary-foreground outline-none hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {STAGE_TEXT[key].label} ({n.toLocaleString("pt-BR")})
                </button>
              ))}
            </p>
          )}
        </div>
        {(stage === "waiting" || stage === "expected") && !!meta?.counts?.purchase && !narrowed && (
          <p className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b bg-info-soft px-4 py-1.5 text-sm text-info">
            {plural(meta.counts.purchase, "pessoa comprou", "pessoas compraram")} hoje para aplicar agora, e a dose está
            fora da fila.
            <button
              type="button"
              onClick={() => show("purchase")}
              className="min-h-7 font-semibold underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Ver quem são
            </button>
          </p>
        )}
        {applied ? (
          <AppliedToday
            today={today}
            filters={{ search, vaccineId, lot, origin, payment, professionalId }}
            paused={byCpf}
            changes={changes}
            quiet={kept}
            onAllDates={allDates}
            onClear={narrowed ? clear : undefined}
          />
        ) : (
          <>
            {list.items.length > 0 && (
              <QueueTable caption={text.label} stage={stage}>
                {list.items.map((a) => (
                  <AttendanceRow
                    key={a.id}
                    attendance={a}
                    asOf={fresh?.asOf ?? new Date().toISOString()}
                    today={today}
                    showUnit={scope.all}
                    repeated={(twice.get(a.patient.personId) ?? 0) > 1}
                    open={!!visit && visit === a.appointmentId}
                    onOpen={() => open(a)}
                    onDose={(id) => open({ appointmentId: null, unit: a.unit }, id)}
                    onChanged={list.refresh}
                  />
                ))}
              </QueueTable>
            )}
            <ListState
              list={kept ? { ...list, error: undefined } : list}
              noun={stage === "purchase" ? ["pessoa", "pessoas"] : ["atendimento", "atendimentos"]}
              total={fresh?.total}
              empty={
                narrowed
                  ? {
                      title: "Ninguém encontrado com esta busca",
                      description: elsewhere.length
                        ? "A pessoa está em outra etapa de hoje: escolha uma das opções acima."
                        : "Confira a escrita, ou procure pelo código da pessoa ou pelo número da venda.",
                      action: (
                        <div className="flex flex-wrap justify-center gap-2">
                          <Button onClick={allDates}>Procurar em todas as datas</Button>
                          <Button variant="outline" onClick={clear}>
                            Limpar filtros
                          </Button>
                        </div>
                      ),
                    }
                  : {
                      title: text.empty,
                      description:
                        stage === "waiting"
                          ? "Quando a chegada for registrada, a pessoa aparece aqui sozinha."
                          : stage === "expected"
                            ? "Os horários marcados para hoje aparecem aqui até a chegada."
                            : stage === "in_service"
                              ? "Ao iniciar um atendimento, ele passa da fila para cá."
                              : "",
                      action:
                        stage === "started" ? (
                          <Button variant="outline" onClick={() => show("waiting")}>
                            Voltar à fila de hoje
                          </Button>
                        ) : undefined,
                    }
              }
            />
          </>
        )}
      </Panel>
      {scope.all && stage === "purchase" && (
        <Note>A chegada é registrada na unidade em que a dose vai ser aplicada. Troque a unidade no alto do menu.</Note>
      )}
      <RoomPanels rows={list.items} onChanged={onChanged} />
      {moving && <SwitchUnit {...moving} onClose={() => setMoving(undefined)} />}
    </CenterFrame>
  );
}
/** Em que outras etapas de hoje a busca encontrou alguém. */
const othersWith = (m: C.VaccinationRoomCounts, stage: Stage) =>
  (["waiting", "in_service", "expected", "purchase", "applied"] as const).flatMap((key) =>
    key !== stage && m[key] ? [[key, m[key]] as const] : [],
  );

const COUNTERS = [
  ["waiting", Hourglass, "var(--warning)"],
  ["in_service", Syringe, "var(--info)"],
  ["expected", Clock3, "var(--primary)"],
  ["applied", CheckCircle2, "var(--success)"],
] as const;
/**
 * Os quatro números da sala, que também escolhem a lista. Atendimentos e doses são unidades diferentes: não se somam. O
 * número é o da unidade inteira, com todas as páginas; a busca aparece ao lado.
 */
function Counters({
  stage,
  counts,
  matches,
  failed,
  onSelect,
}: {
  stage: Stage;
  counts: C.VaccinationRoomCounts | null;
  matches: C.VaccinationRoomCounts | null;
  failed: boolean;
  onSelect: (stage: Stage) => void;
}) {
  return (
    <section aria-label="Situação da sala" className={styles.indicators}>
      {COUNTERS.map(([key, Icon, tone]) => {
        const { label, hint } = STAGE_TEXT[key];
        const value = counts?.[key];
        return (
          <button
            key={key}
            type="button"
            aria-pressed={stage === key}
            onClick={() => onSelect(key)}
            style={{ "--tone": tone } as React.CSSProperties}
            className={styles.indicator}
          >
            <strong className={styles.number}>{typeof value === "number" ? value.toLocaleString("pt-BR") : "–"}</strong>
            <span className="min-w-0 flex-1">
              <span className="block text-sm leading-4 font-semibold">{label}</span>
              <span className="block text-xs leading-4 text-muted-foreground">
                {failed
                  ? "indisponível"
                  : value === undefined
                    ? "carregando"
                    : value === null
                      ? "sem acesso"
                      : matches
                        ? `${(matches[key] ?? 0).toLocaleString("pt-BR")} na busca`
                        : hint}
              </span>
            </span>
            <Icon className="hidden size-4 shrink-0 text-muted-foreground @4xl:block" aria-hidden="true" />
          </button>
        );
      })}
    </section>
  );
}

/**
 * "Ver próximo" abre a conferência do primeiro da fila: não inicia nem registra nada. Se ele não está na busca de agora, a
 * tela pergunta antes de abrir outra pessoa.
 */
function NextPatient({
  narrowed,
  load,
  onOpen,
  onClear,
  onNobody,
}: {
  narrowed: boolean;
  load: () => Promise<C.VaccinationRoomPage["next"]>;
  onOpen: (appointmentId: string) => void;
  onClear: () => void;
  onNobody: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [outside, setOutside] = useState<NonNullable<C.VaccinationRoomPage["next"]>>();
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  return (
    <>
      <Button
        loading={busy}
        onClick={async () => {
          setBusy(true);
          try {
            const next = await load();
            // Enquanto a resposta vinha, a pessoa saiu da sala ou já abriu outro atendimento.
            if (!here.current || new URLSearchParams(window.location.search).has("atendimento")) return;
            if (!next) {
              toast.info("Ninguém está esperando agora.");
              onNobody();
            } else if (narrowed && !next.inResults) setOutside(next);
            else onOpen(next.appointmentId);
          } catch (error) {
            toast.error(problemMessage(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Syringe aria-hidden="true" />
        Ver próximo
      </Button>
      {outside && (
        <Modal
          title="O próximo da fila não está na sua busca"
          description={`${outside.patient.name} é a próxima pessoa da fila e não aparece na busca ou nos filtros de agora.`}
          onClose={() => setOutside(undefined)}
        >
          <div className="flex flex-wrap gap-3">
            <Button type="button" variant="outline" onClick={() => setOutside(undefined)}>
              Continuar na busca
            </Button>
            <Button
              type="button"
              onClick={() => {
                setOutside(undefined);
                onClear();
                onOpen(outside.appointmentId);
              }}
            >
              Limpar a busca e abrir
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

type AppliedItem = C.VaccinationHistoryRow & { id: string };
/** As aplicações de hoje que valem, uma linha por dose: a mesma consulta do Histórico. */
function AppliedToday({
  today,
  filters: { search, vaccineId, lot, origin, payment, professionalId },
  paused,
  quiet,
  changes,
  onAllDates,
  onClear,
}: {
  today: string;
  filters: Pick<ReturnType<typeof useRoomFilters>, "vaccineId" | "lot" | "origin" | "payment" | "professionalId"> & {
    search: string;
  };
  paused: boolean;
  /** A tela já avisa que a sala inteira não se atualizou. */
  quiet: boolean;
  changes: number;
  onAllDates: () => void;
  onClear?: () => void;
}) {
  const { api, can } = useCenter();
  const scope = useCenterScope();
  const { params, update } = useCenterUrl();
  const allowed = can("applications.read") || can("applications.write");
  const { list, fresh } = useCountedList(
    useCallback(
      async (cursor?: string) => {
        if (!allowed) return { items: [], nextCursor: null, meta: 0 };
        const page = await api.history({
          unitId: scope.unitId,
          from: today,
          to: today,
          status: "valid",
          search,
          vaccineId,
          lot,
          origin,
          payment,
          professionalId,
          cursor: cursor ?? null,
        });
        return {
          items: page.items.map((i): AppliedItem => ({ ...i, id: i.applicationId })),
          nextCursor: page.nextCursor,
          meta: page.total,
        };
      },
      [allowed, api, scope.unitId, today, search, vaccineId, lot, origin, payment, professionalId],
    ),
    scope.unitId,
  );
  useLive(() => {
    if (!paused) list.refresh();
  });
  const { refresh } = list;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else refresh();
  }, [changes, refresh]);
  if (!allowed)
    return (
      <div className="p-4">
        <Note>Seu papel não permite ver as aplicações registradas. A contagem e a lista ficam com quem aplica.</Note>
      </div>
    );
  return (
    <>
      {!!list.error && list.items.length > 0 && !quiet && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b bg-warning-soft px-4 py-2 text-sm text-warning"
        >
          <span>Esta lista não foi atualizada agora: pode faltar uma dose registrada há pouco.</span>
          <Button size="sm" variant="outline" className="h-9 bg-card text-foreground" onClick={list.reload}>
            Tentar agora
          </Button>
        </div>
      )}
      {list.items.length > 0 && (
        <QueueTable caption="Doses aplicadas hoje" stage="applied">
          {list.items.map((r) => (
            <AppliedRow
              key={r.id}
              record={r}
              today={today}
              showUnit={scope.all}
              open={params.get("registro") === r.id}
              onOpen={() => update({ registro: r.id })}
            />
          ))}
        </QueueTable>
      )}
      <ListState
        list={list.items.length > 0 ? { ...list, error: undefined } : list}
        noun={["dose aplicada", "doses aplicadas"]}
        total={fresh}
        empty={
          onClear
            ? {
                title: "Nenhuma dose de hoje com esta busca",
                description: "Procure em outras datas, ou confira a escrita do nome.",
                action: (
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button onClick={onAllDates}>Procurar em todas as datas</Button>
                    <Button variant="outline" onClick={onClear}>
                      Limpar filtros
                    </Button>
                  </div>
                ),
              }
            : {
                title: STAGE_TEXT.applied.empty,
                description: "Cada dose confirmada aparece aqui, com o lote e o registro.",
              }
        }
      />
    </>
  );
}
