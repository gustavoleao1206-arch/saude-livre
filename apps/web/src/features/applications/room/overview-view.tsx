"use client";
import Link from "next/link";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  type Applied,
  AppliedFilters,
  Choice,
  DateBox,
  Details,
  Drawer,
  Loading,
  Money,
  Panel,
  plural,
  Problem,
  shortDate,
} from "@/features/finance/workspace/ui";
import { useLoad } from "@/features/purchases/shared";
import { CenterFrame } from "../center/frame";
import { useSummary } from "../center/indicators";
import { useCountedList } from "../center/lists";
import { OFFICIAL_HREF } from "../center/official";
import { OverviewView, Pending, Related } from "../center/overview-view";
import { addDays, dayAndHour, Note, useCenter, useVaccineOptions } from "../center/shared";
import { ListState } from "../center/table";
import { type CenterView, oneOf, useCenterScope, useCenterUrl, validDate, validId, viewHref } from "../center/url";
import { useLive } from "./live";
import { minutesText, OriginChip } from "./parts";
import { stageParam } from "./room-view";
import styles from "./room.module.css";

type Numbers = C.VaccinationOverviewNumbers;
type Metric = C.VaccinationOverviewMetric;
const METRICS = C.VACCINATION_OVERVIEW_METRICS;
const FILTER_LABELS: Record<C.VaccinationOverviewFilter, string> = {
  period: "período",
  unit: "unidade",
  vaccine: "vacina",
  professional: "profissional",
};
const PERIODS = [
  ["hoje", "Hoje"],
  ["7", "Últimos 7 dias"],
  ["30", "Últimos 30 dias"],
  ["mes", "Este mês"],
  ["range", "Escolher"],
] as const;
type Period = (typeof PERIODS)[number][0];

/** Sem `dashboard.management.read`, a Visão geral é a do dia, sem faturamento nem comparação. A API confere de novo. */
export function ManagementView() {
  const { can } = useCenter();
  return can("dashboard.management.read") ? <Management /> : <OverviewView />;
}

function usePeriod(today: string) {
  const { params } = useCenterUrl();
  const de = validDate(params.get("de"));
  const ate = validDate(params.get("ate"));
  const asked =
    oneOf(
      PERIODS.map(([id]) => id),
      params.get("periodo"),
    ) ?? "7";
  const custom = asked === "range";
  const valid =
    !!de && !!ate && de <= ate && Date.parse(ate) - Date.parse(de) < C.VACCINATION_OVERVIEW_MAX_DAYS * 86_400_000;
  const from =
    custom && valid
      ? de
      : asked === "hoje"
        ? today
        : asked === "30"
          ? addDays(today, -29)
          : asked === "mes"
            ? `${today.slice(0, 8)}01`
            : addDays(today, -6);
  return { period: asked, from, to: custom && valid ? ate : today, waiting: custom && !valid, de, ate };
}

/**
 * Os números da gestão. Cada um diz o que conta, o período e os filtros que o mudam, e abre os registros que o justificam, na
 * mesma unidade e com o mesmo critério. Nada é estimado: sem dado, a tela escreve que não há.
 */
function Management() {
  const { api, session, can } = useCenter();
  const scope = useCenterScope();
  const { params, update, go } = useCenterUrl();
  const day = C.localDateTimeOf(new Date(), scope.timezone).date;
  const { period, from, to, waiting, de, ate } = usePeriod(day);
  const vaccineId = validId(params.get("vacina"));
  const professionalId = validId(params.get("profissional"));
  const { unitId } = scope;
  const state = useLoad(
    useCallback(
      () => api.overview({ unitId, from, to, vaccineId, professionalId }),
      [api, unitId, from, to, vaccineId, professionalId],
    ),
  );
  const summary = useSummary();
  // De minuto em minuto: são somas do período, e não a fila.
  useLive(() => {
    state.reload();
    summary.reload();
  }, 60);
  const vaccines = useVaccineOptions(NONE);
  const people = useLoad(useCallback(() => api.professionals(), [api]));
  const d = state.data;
  const range = from === to ? shortDate(from) : `${shortDate(from)} a ${shortDate(to)}`;
  const own = { vacina: vaccineId, profissional: professionalId };

  /** A lista que justifica o número, na unidade dele. */
  const evidence = (metric: Metric, unit: string | null): (() => void) | undefined => {
    const escopo = unit === null ? "rede" : unit === session.activeUnitId ? null : unit;
    const open = (view: CenterView, values: Record<string, string | null>) => () => go(view, { ...values, escopo });
    const clinical = can("applications.read");
    switch (metric) {
      case "waiting":
        return open("sala", { etapa: stageParam("waiting"), vacina: vaccineId });
      case "appliedToday":
        return clinical ? open("historico", { periodo: "hoje", ...own }) : undefined;
      case "paidNotApplied":
        return can("sales.read") ? open("sala", { periodo: "all", pagamento: "paid", vacina: vaccineId }) : undefined;
      case "overdue":
        return open("retornos", { ver: "overdue", vacina: vaccineId });
      case "open":
        return open("sala", { periodo: "all", situacao: "open", vacina: vaccineId });
      case "applied":
        return clinical ? open("historico", { periodo: "range", de: from, ate: to, ...own }) : undefined;
      case "wait":
        return open("sala", { etapa: stageParam("started"), de: from, ate: to, ...own });
      case "revenue":
        return () => update({ faturamento: unit ?? "rede" });
      default:
        return undefined;
    }
  };
  const chips: Applied[] = [
    ...(vaccineId
      ? [
          {
            key: "vacina",
            label: vaccines.find((v) => v.id === vaccineId)?.name ?? "Vacina escolhida",
            onRemove: () => update({ vacina: null }),
          },
        ]
      : []),
    ...(professionalId
      ? [
          {
            key: "profissional",
            label: people.data?.items.find((p) => p.id === professionalId)?.name ?? "Um profissional",
            onRemove: () => update({ profissional: null }),
          },
        ]
      : []),
  ];
  const active = (["vaccine", "professional"] as const).filter((f) =>
    f === "vaccine" ? !!vaccineId : !!professionalId,
  );
  /** O filtro em uso que não muda este número: a tela diz, em vez de deixar parecer que mudou. */
  const untouched = (metric: Metric) => {
    const out = active.filter((f) => !(METRICS[metric].filters as readonly string[]).includes(f));
    return out.length ? `Não muda com o filtro de ${out.map((f) => FILTER_LABELS[f]).join(" e ")}` : null;
  };
  const listed = params.get("faturamento");
  const revenueUnit = listed === "rede" ? null : validId(listed);
  const officialUnits = d?.units.filter((u) => u.official) ?? [];

  return (
    <CenterFrame
      view="visao"
      action={
        <Button asChild>
          <Link
            href={viewHref("sala")}
            onClick={(e) => {
              e.preventDefault();
              go("sala");
            }}
          >
            Abrir a sala
          </Link>
        </Button>
      }
    >
      <Panel>
        <div className="space-y-3 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Choice<Period>
              label="Período"
              value={period}
              options={PERIODS}
              onChange={(v) => update({ periodo: v, de: v === "range" ? from : null, ate: v === "range" ? to : null })}
            />
            {period === "range" && (
              <>
                <DateBox label="De" value={de ?? ""} max={ate ?? undefined} onChange={(v) => update({ de: v })} />
                <DateBox label="Até" value={ate ?? ""} min={de ?? undefined} onChange={(v) => update({ ate: v })} />
              </>
            )}
            <Choice
              label="Vacina"
              value={vaccineId ?? ""}
              options={[["", "Todas"], ...vaccines.map((v) => [v.id, v.name] as const)]}
              onChange={(v) => update({ vacina: v || null })}
            />
            <Choice
              label="Profissional"
              value={professionalId ?? ""}
              options={[["", "Todos"], ...(people.data?.items ?? []).map((p) => [p.id, p.name] as const)]}
              onChange={(v) => update({ profissional: v || null })}
            />
          </div>
          {waiting && (
            <p role="alert" className="text-sm text-danger">
              Escolha um período de até um ano, com o fim depois do começo. Por enquanto, os números são dos últimos 7
              dias.
            </p>
          )}
          <AppliedFilters items={chips} onClear={() => update({ vacina: null, profissional: null })} />
          <p className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>
              {scope.label} · {d ? `atualizado em ${dayAndHour(d.asOf, scope.timezone)}` : "carregando"}
            </span>
            <button
              type="button"
              onClick={() => {
                state.reload();
                summary.reload();
              }}
              className="min-h-6 font-semibold text-link underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              Atualizar
            </button>
          </p>
        </div>
      </Panel>
      {!d && (state.loading ? <Loading /> : <Problem state={state} />)}
      {d && (
        <>
          {!!state.error && (
            <Note tone="warning">Os números não foram atualizados agora: valem os do horário acima.</Note>
          )}
          <Tiles
            title="Agora"
            hint="A situação deste momento. O período escolhido não muda estes números."
            items={(["waiting", "appliedToday", "paidNotApplied", "overdue", "open"] as const).map((m) => ({
              metric: m,
              ...totalOf(m, d, WHEN[m]),
              note: untouched(m),
              onOpen: d.total[m] === null ? undefined : evidence(m, unitId),
            }))}
            extra={officialUnits.length > 0 && <OfficialTile units={officialUnits} note={untouched("official")} />}
          />
          <Tiles
            title="No período"
            hint={range}
            items={(["applied", "wait", "revenue"] as const).map((m) => ({
              metric: m,
              ...totalOf(m, d, detailOf(m, d.total) ?? range),
              note: untouched(m),
              onOpen: d.total[m] === null ? undefined : evidence(m, unitId),
            }))}
          />
          {scope.many &&
            (scope.network ? (
              <Compare data={d} range={range} evidence={evidence} />
            ) : (
              <Button variant="outline" className="bg-card" onClick={() => scope.setScope("rede")}>
                Comparar as unidades lado a lado
              </Button>
            ))}
          <Team
            data={d}
            range={range}
            onOpen={(id) =>
              go("historico", {
                periodo: "range",
                de: from,
                ate: to,
                vacina: vaccineId,
                profissional: id,
                escopo: params.get("escopo"),
              })
            }
          />
        </>
      )}
      {summary.data ? (
        <div className="space-y-2">
          {!!summary.error && (
            <Note tone="warning">O que pede atenção não foi atualizado agora e pode ter mudado.</Note>
          )}
          <Pending summary={summary.data} />
          {(active.length > 0 || period !== "hoje") && (
            <p className="text-xs text-muted-foreground">
              O que pede atenção é a situação de agora: não muda com o período, a vacina nem o profissional.
            </p>
          )}
        </div>
      ) : (
        !!summary.error && (
          <Panel title="Pede atenção">
            <div className="p-4">
              <Problem state={summary} />
            </div>
          </Panel>
        )
      )}
      <Details title="O que cada número conta">
        <dl className="space-y-3 text-sm">
          {(Object.keys(METRICS) as Metric[]).map((m) => (
            <div key={m}>
              <dt className="font-semibold">{METRICS[m].label}</dt>
              <dd className="text-muted-foreground">
                {METRICS[m].help} Muda com: {METRICS[m].filters.map((f) => FILTER_LABELS[f]).join(", ")}.
              </dd>
            </div>
          ))}
        </dl>
      </Details>
      <Related />
      {d && listed && (revenueUnit || listed === "rede") && (
        <Revenue
          key={`${listed}:${from}:${to}:${vaccineId}:${professionalId}`}
          filters={{ unitId: revenueUnit, from, to, vaccineId, professionalId }}
          title={
            revenueUnit
              ? (d.units.find((u) => u.unit.id === revenueUnit)?.unit.name ?? scope.label)
              : "Todas as unidades"
          }
          range={range}
          onClose={() => update({ faturamento: null })}
        />
      )}
    </CenterFrame>
  );
}
const NONE: readonly { id: string; name: string }[] = [];
const WHEN: Partial<Record<Metric, string>> = {
  waiting: "Atendimentos, agora",
  appliedToday: "Doses, hoje",
  paidNotApplied: "Doses, todas as datas",
  overdue: "Doses vencidas até ontem",
  open: "Doses, todas as datas",
};
const TONES: Partial<Record<Metric, string>> = {
  waiting: "var(--warning)",
  appliedToday: "var(--success)",
  paidNotApplied: "var(--info)",
  overdue: "var(--danger)",
  open: "var(--plan)",
  applied: "var(--success)",
  wait: "var(--warning)",
  revenue: "var(--primary)",
};
const EMPTY = "text-[0.8em] font-semibold text-muted-foreground";
const NO_ACCESS = <span className={EMPTY}>Sem acesso</span>;
function valueOf(metric: Metric, n: Numbers): React.ReactNode {
  switch (metric) {
    case "wait":
      return n.wait.averageMinutes === null ? (
        <span className={EMPTY}>Sem registro</span>
      ) : (
        minutesText(n.wait.averageMinutes)
      );
    case "revenue":
      return n.revenue ? <Money value={n.revenue.amount} /> : NO_ACCESS;
    case "official":
      return null;
    default:
      return n[metric] === null ? NO_ACCESS : n[metric].toLocaleString("pt-BR");
  }
}
/** Um total de parte das unidades passaria por total de todas: sem acesso a uma delas, a tela manda ver por unidade. */
const totalOf = (metric: Exclude<Metric, "official">, d: C.VaccinationOverview, when: string | undefined) =>
  d.total[metric] === null && d.units.some((u) => u[metric] !== null)
    ? {
        value: <span className={EMPTY}>Só por unidade</span>,
        when: "Você não tem acesso a este número em todas as unidades",
      }
    : { value: valueOf(metric, d.total), when };
/** O tamanho da amostra ao lado da média, e as doses ao lado do valor. */
function detailOf(metric: Metric, n: Numbers): string | null {
  if (metric === "revenue") return n.revenue && plural(n.revenue.doses, "dose", "doses");
  if (metric !== "wait") return null;
  const out = n.wait.withoutArrival ? `, ${n.wait.withoutArrival.toLocaleString("pt-BR")} sem a hora da chegada` : "";
  return `${plural(n.wait.measured, "atendimento", "atendimentos")}${out}`;
}

interface Tile {
  metric: Metric;
  value: React.ReactNode;
  when?: string;
  note: string | null;
  onOpen?: () => void;
}
function Tiles({
  title,
  hint,
  items,
  extra,
}: {
  title: string;
  hint: string;
  items: readonly Tile[];
  extra?: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="space-y-2">
      <h2 className="flex flex-wrap items-baseline gap-x-2 text-base font-semibold">
        {title} <span className="text-xs font-normal text-muted-foreground">{hint}</span>
      </h2>
      <div className={styles.tiles}>
        {items.map((t) => {
          const content = <TileContent label={METRICS[t.metric].label} {...t} />;
          const style = { "--tone": TONES[t.metric] } as React.CSSProperties;
          return t.onOpen ? (
            <button key={t.metric} type="button" onClick={t.onOpen} style={style} className={styles.tile}>
              {content}
            </button>
          ) : (
            <div key={t.metric} style={style} className={styles.tile}>
              {content}
            </div>
          );
        })}
        {extra}
      </div>
    </section>
  );
}
function TileContent({
  label,
  value,
  when,
  note,
}: {
  label: string;
  value: React.ReactNode;
  when?: string;
  note: string | null;
}) {
  return (
    <>
      <span className="block text-[13px] leading-snug font-medium text-muted-foreground">{label}</span>
      <strong className="mt-0.5 block text-xl leading-7 tracking-tight tabular-nums">{value}</strong>
      <span className="block text-xs text-muted-foreground">{when}</span>
      {note && <span className="mt-0.5 block text-xs text-warning">{note}</span>}
    </>
  );
}
const officialText = (o: C.VaccinationOfficialState) =>
  [
    plural(o.pending, "registro guardado", "registros guardados"),
    o.errors && `${o.errors.toLocaleString("pt-BR")} com erro`,
    o.review && `${o.review.toLocaleString("pt-BR")} para conferir`,
    o.late && `${o.late.toLocaleString("pt-BR")} fora do prazo`,
  ]
    .filter(Boolean)
    .join(" · ");
/** A fila do DATASUS como ela está. Desligado, nada é enviado, e a tela diz isso com todas as letras. */
function OfficialTile({ units, note }: { units: C.VaccinationOverview["units"]; note: string | null }) {
  const { session } = useCenter();
  const all = units.map((u) => u.official!);
  const sum = (key: "pending" | "errors" | "review" | "late") => all.reduce((n, o) => n + o[key], 0);
  const total = { pending: sum("pending"), errors: sum("errors"), review: sum("review"), late: sum("late") };
  const on = all.filter((o) => o.enabled).length;
  const content = (
    <TileContent
      label={METRICS.official.label}
      value={on ? (total.pending + total.errors).toLocaleString("pt-BR") : "Envio desligado"}
      when={
        officialText({ enabled: on > 0, ...total }) +
        (on && on < all.length ? ` · ligado em ${on} de ${all.length} unidades` : "")
      }
      note={note}
    />
  );
  const style = { "--tone": total.errors ? "var(--danger)" : "var(--border)" } as React.CSSProperties;
  // A tela dos envios é a da unidade ativa: a de outra unidade só abre depois da troca, no alto do menu.
  return units.some((u) => u.unit.id === session.activeUnitId) ? (
    <Link href={OFFICIAL_HREF} style={style} className={styles.tile}>
      {content}
    </Link>
  ) : (
    <div style={style} className={styles.tile}>
      {content}
    </div>
  );
}

/** As unidades lado a lado e o consolidado, com o mesmo período e os mesmos filtros. Cada número abre a lista dele. */
function Compare({
  data: d,
  range,
  evidence,
}: {
  data: C.VaccinationOverview;
  range: string;
  evidence: (metric: Metric, unit: string | null) => (() => void) | undefined;
}) {
  const rows: readonly Exclude<Metric, "official">[] = [
    "waiting",
    "appliedToday",
    "paidNotApplied",
    "overdue",
    "open",
    "applied",
    "wait",
    "revenue",
  ];
  const columns = [
    ...d.units.map((u) => ({ id: u.unit.id as string | null, name: u.unit.name, numbers: u as Numbers })),
    { id: null, name: "Todas", numbers: d.total },
  ];
  return (
    <Panel title="Comparação entre as unidades">
      <div className={styles.compare} tabIndex={0} role="region" aria-label="Comparação entre as unidades, com rolagem">
        <table>
          <thead>
            <tr>
              <th scope="col">Número</th>
              {columns.map((c) => (
                <th key={c.name} scope="col">
                  {c.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m}>
                <th scope="row">
                  {METRICS[m].label}
                  <span className="block text-xs font-normal text-muted-foreground">{WHEN[m] ?? range}</span>
                </th>
                {columns.map((c) => {
                  const open = c.numbers[m] === null ? undefined : evidence(m, c.id);
                  const value = c.id === null ? totalOf(m, d, undefined).value : valueOf(m, c.numbers);
                  return (
                    <td key={c.name}>
                      {open ? (
                        <button
                          type="button"
                          onClick={open}
                          aria-label={`Abrir ${METRICS[m].label}, ${c.name}`}
                          className="min-h-7 rounded font-semibold text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {value}
                        </button>
                      ) : (
                        <span className="font-semibold">{value}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
            {d.units.some((u) => u.official) && (
              <tr>
                <th scope="row">
                  {METRICS.official.label}
                  <span className="block text-xs font-normal text-muted-foreground">Agora</span>
                </th>
                {d.units.map((u) => (
                  <td key={u.unit.id}>
                    <span className="font-semibold">
                      {!u.official ? "Sem acesso" : u.official.enabled ? "Ligado" : "Desligado"}
                    </span>
                    {u.official && (
                      <span className="block text-xs text-muted-foreground">{officialText(u.official)}</span>
                    )}
                  </td>
                ))}
                <td>–</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="border-t px-4 py-2 text-xs text-muted-foreground">
        A dose vendida em uma unidade e aplicada em outra conta uma vez: a aplicação é da unidade que aplicou, e o
        faturamento, da que vendeu.
      </p>
    </Panel>
  );
}

/** Quem aplicou no período. A média é do tempo em sala, nos atendimentos já encerrados. */
function Team({
  data: d,
  range,
  onOpen,
}: {
  data: C.VaccinationOverview;
  range: string;
  onOpen: (professionalId: string) => void;
}) {
  const { can } = useCenter();
  if (!d.professionals) return null;
  return (
    <Panel title="Produtividade" aside={<span className="text-xs text-muted-foreground">{range}</span>}>
      {d.professionals.length ? (
        <div className={styles.compare} tabIndex={0} role="region" aria-label="Produtividade, com rolagem">
          <table>
            <thead>
              <tr>
                <th scope="col">Profissional</th>
                <th scope="col">Doses</th>
                <th scope="col">Pessoas</th>
                <th scope="col">Tempo médio em sala</th>
              </tr>
            </thead>
            <tbody>
              {d.professionals.map((p) => (
                <tr key={p.professional.id}>
                  <th scope="row" className="font-medium">
                    {p.professional.name}
                  </th>
                  <td>
                    {can("applications.read") ? (
                      <button
                        type="button"
                        onClick={() => onOpen(p.professional.id)}
                        aria-label={`Abrir as doses de ${p.professional.name}`}
                        className="min-h-7 rounded font-semibold text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {p.applied.toLocaleString("pt-BR")}
                      </button>
                    ) : (
                      p.applied.toLocaleString("pt-BR")
                    )}
                  </td>
                  <td>{p.people.toLocaleString("pt-BR")}</td>
                  <td>{p.averageServiceMinutes === null ? "Sem registro" : minutesText(p.averageServiceMinutes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="p-4 text-sm text-muted-foreground">Nenhuma dose foi aplicada neste período.</p>
      )}
    </Panel>
  );
}

type Entry = C.VaccinationRevenuePage["items"][number];
/** Os lançamentos que formam o faturamento: a soma deles é o número do cartão. */
function Revenue({
  filters: { unitId, from, to, vaccineId, professionalId },
  title,
  range,
  onClose,
}: {
  filters: { unitId: string | null; from: string; to: string; vaccineId: string | null; professionalId: string | null };
  title: string;
  range: string;
  onClose: () => void;
}) {
  const { api } = useCenter();
  const { go, params } = useCenterUrl();
  const { list, fresh } = useCountedList(
    useCallback(
      async (cursor?: string) => {
        const page = await api.revenue({ unitId, from, to, vaccineId, professionalId, cursor: cursor ?? null });
        return { items: page.items as (Entry & { id: string })[], nextCursor: page.nextCursor, meta: page.total };
      },
      [api, unitId, from, to, vaccineId, professionalId],
    ),
    unitId,
  );
  return (
    <Drawer title="Faturamento das doses aplicadas" description={`${title} · ${range}`} onClose={onClose}>
      <p className="text-sm text-muted-foreground">{METRICS.revenue.help}</p>
      {fresh && (
        <p className="flex items-baseline justify-between gap-4 rounded-lg bg-secondary px-3 py-2 text-sm font-semibold">
          <span>{plural(fresh.entries, "lançamento", "lançamentos")}</span>
          <Money value={fresh.amount} />
        </p>
      )}
      {list.items.length > 0 && (
        <ul aria-label="Lançamentos" className="divide-y rounded-lg border text-sm">
          {list.items.map((e) => (
            <li key={e.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 p-3">
              <div className="min-w-0 flex-1 basis-52">
                <p className="font-semibold">{e.vaccineName}</p>
                <p className="text-xs text-muted-foreground">
                  {C.VACCINATION_REVENUE_KIND_LABELS[e.kind]} · {shortDate(e.on)} · Venda nº {e.saleNumber}
                </p>
                <p className="text-xs text-muted-foreground">
                  {e.soldUnit.id === e.appliedUnit.id
                    ? e.soldUnit.name
                    : `Vendida em ${e.soldUnit.name}, aplicada em ${e.appliedUnit.name}`}
                </p>
                <p className="mt-1">
                  <OriginChip origin={e.origin} title={e.packageName} />
                </p>
              </div>
              <div className="text-right">
                <p className="font-semibold">
                  <Money value={e.amount} />
                </p>
                {e.applicationId && (
                  <button
                    type="button"
                    className="min-h-6 text-xs font-semibold text-link underline-offset-2 hover:underline"
                    onClick={() =>
                      go("historico", {
                        registro: e.applicationId,
                        periodo: "range",
                        de: from,
                        ate: to,
                        escopo: params.get("escopo"),
                      })
                    }
                  >
                    Ver registro
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <ListState
        list={list}
        noun={["lançamento", "lançamentos"]}
        total={fresh?.entries}
        empty={{
          title: "Nenhum lançamento neste período",
          description:
            "A receita entra quando a dose é aplicada. O que foi vendido e não aplicado fica em Adiantamentos.",
        }}
      />
    </Drawer>
  );
}
