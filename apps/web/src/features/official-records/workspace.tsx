"use client";
import { useCallback, useRef, useState, type MouseEvent } from "react";
import Link from "next/link";
import { Building2, Network, RefreshCw, Settings2 } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ds/empty-state";
import {
  AppliedFilters,
  Cell,
  Chip,
  Choice,
  DataTable,
  DateBox,
  ListFooter,
  Loading,
  Metrics,
  MoreFilters,
  Panel,
  plural,
  Problem,
  Row,
  SearchBox,
  shortDate,
  Toolbar,
  type Applied,
  type Tone,
} from "@/features/finance/workspace/ui";
import { oneOf, useFinanceUrl as useUrl, useRemembered, validDate, validId } from "@/features/finance/workspace/url";
import { useList } from "@/features/finance/workspace/use-list";
import { useDebounced, useLoad } from "@/features/purchases/shared";
import { useHydrated } from "@/hooks/use-hydrated";
import { problemMessage } from "@/lib/api/problem";
import { formatDateTimeIn } from "@/lib/format";
import { useSession } from "@/lib/session/session-provider";
import { createOfficialRecordsData } from "./data";
import { ExternalBatchDialog } from "./dialogs";
import { ItemAction, useAct } from "./actions";
import { SendPanel } from "./panel";
import { rememberSends } from "./return";
import { useOfficialRecordsView } from "./rollout";
import { canRetryTogether, connection, deadline, ENVIRONMENT_NAMES, SETTINGS_PATH, STATE_TONES } from "./view";
import { useRefresh } from "./use-refresh";

const TITLE = "Envio ao DATASUS";
const GROUPS = {
  action: "acao",
  processing: "processamento",
  review: "conferencia",
  confirmed: "confirmados",
} as const satisfies Record<C.OfficialRecordGroup, string>;
const GROUP_HINTS: Record<C.OfficialRecordGroup, string> = {
  action: "Corrigir ou decidir",
  processing: "Seguem sozinhas",
  review: "Sem prova do registro",
  confirmed: "Aceitas pela RNDS",
};
const PERIODS = [
  ["", "Todas as datas"],
  ["hoje", "Hoje"],
  ["7", "Últimos 7 dias"],
  ["30", "Últimos 30 dias"],
  ["datas", "Escolher datas"],
] as const;

export function OfficialRecordsWorkspace() {
  const s = useSession();
  const hydrated = useHydrated();
  if (!s.activeUnitId || !s.permissions.includes("applications.read"))
    return (
      <div className="space-y-6">
        <h1 className="text-xl font-bold tracking-tight sm:text-[28px]">{TITLE}</h1>
        <EmptyState
          title="Você não tem acesso a esta área"
          description="Seu papel não permite ver as aplicações. Procure o administrador da rede."
        />
      </div>
    );
  // Os filtros vêm do endereço, que só o navegador conhece: até lá, o esqueleto da tela.
  if (!hydrated)
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-bold tracking-tight sm:text-[28px]">{TITLE}</h1>
        <Loading />
      </div>
    );
  return (
    <div
      key={[s.tenant.id, s.user.id, s.activeUnitId, s.permissions.join(), s.networkPermissions.join()].join(":")}
      className="@container min-w-0"
    >
      <Workspace />
    </div>
  );
}

/** O dia no fuso da unidade, `back` dias atrás. */
const day = (timeZone: string, back = 0) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone }).format(new Date(Date.now() - back * 86_400_000));

function Workspace() {
  const session = useSession();
  const view = useOfficialRecordsView();
  const { params, update } = useUrl();
  const [data] = useState(() => createOfficialRecordsData(session));
  const [search, setSearch] = useRemembered("envio-datasus");
  const settled = useDebounced(search).trim();
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [batch, setBatch] = useState<readonly string[] | null>(null);

  const active = session.units.find((u) => u.id === session.activeUnitId);
  const timezone = active?.timezone ?? "America/Maceio";
  const network = session.networkPermissions.includes("applications.read") && session.units.length > 1;
  const all = network && params.get("escopo") === "rede";
  // Indicador, situação e prazo são três jeitos de olhar as mesmas doses: vale um por vez, e o número é o de linhas.
  const state = oneOf(C.OFFICIAL_RECORD_STATES, params.get("situacao"));
  const group =
    (!state && (Object.keys(GROUPS) as C.OfficialRecordGroup[]).find((g) => GROUPS[g] === params.get("grupo"))) || null;
  const due =
    state || group
      ? null
      : params.get("prazo") === "atrasadas"
        ? "late"
        : params.get("prazo") === "perto"
          ? "soon"
          : null;
  const period = oneOf(["hoje", "7", "30", "datas"] as const, params.get("periodo")) ?? "";
  const custom = period === "datas";
  const from = custom
    ? validDate(params.get("de"))
    : period && day(timezone, period === "hoje" ? 0 : Number(period) - 1);
  const to = custom ? validDate(params.get("ate")) : null;
  const badRange = !!from && !!to && from > to;
  const vaccineId = validId(params.get("vacina"));
  const vaccinatorId = validId(params.get("profissional"));
  const opened = validId(params.get("dose"));
  const unitId = all ? undefined : session.activeUnitId!;
  const query = settled.length >= 2 ? settled : undefined;

  /** O mesmo recorte para os totais e para a lista: os números sempre batem com as linhas. */
  const filter = useCallback(
    (): C.OfficialRecordOverviewRequest => ({
      ...(unitId ? { unitId } : {}),
      ...(query ? { search: query } : {}),
      ...(vaccineId ? { vaccineId } : {}),
      ...(vaccinatorId ? { vaccinatorId } : {}),
      ...(from && !badRange ? { from } : {}),
      ...(to && !badRange ? { to } : {}),
    }),
    [unitId, query, vaccineId, vaccinatorId, from, to, badRange],
  );
  const overview = useLoad(useCallback(() => data.overview(filter()), [data, filter]));
  const list = useList(
    useCallback(
      async (cursor?: string) => {
        const page = await data.search({
          ...filter(),
          ...(state ? { state } : group ? { group } : {}),
          ...(due ? { deadline: due } : {}),
          ...(cursor ? { cursor } : {}),
          limit: 30,
        });
        return { ...page, items: page.items.map((i) => ({ ...i, id: i.applicationId })) };
      },
      [data, filter, state, group, due],
    ),
  );
  const shown = overview.data;
  const now = useRefresh(shown, { overview: overview.reload, list: list.refresh });

  const change = (values: Record<string, string | null>) => {
    setPicked([]);
    update(values);
  };
  const look = (by: "grupo" | "situacao" | "prazo", value: string | null) =>
    change({ grupo: null, situacao: null, prazo: null, [by]: value });
  /** A leitura que a pessoa pediu para renovar: a atualização automática não acende o botão. */
  const [stale, setStale] = useState<string>();
  const refresh = () => {
    setStale(shown?.refreshedAt);
    overview.reload();
    list.refresh();
  };
  // Depois de uma ação basta reler os totais: a lista vem junto quando eles mudam (`useRefresh`).
  const act = useAct({ data, onChange: overview.reload, onOpen: (id) => update({ dose: id }) });
  const clear = () => {
    setSearch("");
    change({
      grupo: null,
      situacao: null,
      prazo: null,
      periodo: null,
      de: null,
      ate: null,
      vacina: null,
      profissional: null,
    });
  };
  const applied: Applied[] = [
    group && {
      key: "grupo",
      label: C.OFFICIAL_RECORD_GROUP_LABELS[group],
      onRemove: () => change({ grupo: null }),
    },
    state && {
      key: "situacao",
      label: C.OFFICIAL_RECORD_STATE_LABELS[state],
      onRemove: () => change({ situacao: null }),
    },
    due && {
      key: "prazo",
      label: due === "late" ? "Atrasadas" : "Perto do prazo",
      onRemove: () => change({ prazo: null }),
    },
    period && {
      key: "periodo",
      label: custom
        ? `Aplicação ${from ? `de ${shortDate(from)}` : ""}${from && to ? " " : ""}${to ? `até ${shortDate(to)}` : from ? "" : "em datas a escolher"}`
        : PERIODS.find(([k]) => k === period)![1],
      onRemove: () => change({ periodo: null, de: null, ate: null }),
    },
    vaccineId && {
      key: "vacina",
      label: shown?.vaccines.find((v) => v.id === vaccineId)?.name ?? "Uma vacina",
      onRemove: () => change({ vacina: null }),
    },
    vaccinatorId && {
      key: "profissional",
      label: shown?.vaccinators.find((v) => v.id === vaccinatorId)?.name ?? "Um profissional",
      onRemove: () => change({ profissional: null }),
    },
  ].filter((f): f is Applied => !!f);
  const filtered = applied.length > 0 || !!query;
  const counts = shown?.counts;
  const quiet = !!counts && counts.action + counts.processing + counts.review === 0 && counts.confirmed > 0;

  // Marcar em lote só vale para as anteriores ao início, da unidade ativa, e para quem pode decidir.
  const decides = !all && session.permissions.includes("applications.reverse");
  const batchable = decides ? list.items.filter((i) => i.state === "before_start") : [];
  const selected = batchable.filter((i) => picked.includes(i.id)).map((i) => i.id);
  const check = batchable.length > 0;
  // Depois de uma queda da RNDS, várias param juntas: tentam de novo de uma vez, sem clicar uma a uma.
  const stuck =
    !all && session.permissions.includes("applications.write") ? list.items.filter(canRetryTogether).slice(0, 100) : [];
  const resuming = useRef(false);
  const [retrying, setRetrying] = useState(false);
  /** A lista como estava quando o pedido deu certo: o botão só volta com a leitura nova. */
  const [retried, setRetried] = useState<unknown>();
  const retryAll = async () => {
    if (resuming.current || retried === list.items) return;
    resuming.current = true;
    setRetrying(true);
    try {
      const result = await data.resumeBatch({
        unitId: session.activeUnitId!,
        applicationIds: stuck.map((i) => i.applicationId),
      });
      setRetried(list.items);
      toast.success(
        `${plural(result.resumed, "dose voltou", "doses voltaram")} para a fila.${result.skipped ? ` ${plural(result.skipped, "mudou", "mudaram")} de situação antes disso.` : ""}`,
      );
    } catch (error) {
      toast.error(problemMessage(error));
    } finally {
      resuming.current = false;
      setRetrying(false);
      refresh();
    }
  };
  const toggle = (id: string, on: boolean) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)));

  const open = (id: string) => update({ dose: id });
  /** O clique em qualquer ponto da linha abre o painel; os botões e links dela continuam com a própria função. */
  const openRow = (id: string) => (event: MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest("a, button, input, label")) return;
    if (window.getSelection()?.toString()) return;
    open(id);
  };

  return (
    <div className="min-w-0 space-y-4 sm:space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight sm:text-[28px] sm:leading-9">{TITLE}</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            <span className="font-medium text-foreground">{all ? "Todas as unidades" : active?.name}</span> · cada dose
            aplicada vira um registro oficial, sem digitar de novo
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {network && (
            <Scope
              all={all}
              active={active?.name ?? "Unidade ativa"}
              onChange={(v) => change({ escopo: v ? "rede" : null })}
            />
          )}
          {shown?.canConfigure && (
            <Button variant="outline" className="rounded-lg bg-card" asChild>
              <Link href={SETTINGS_PATH} onClick={rememberSends}>
                <Settings2 aria-hidden="true" />
                Configuração
              </Link>
            </Button>
          )}
        </div>
      </header>

      <Problem state={overview} />
      {!shown && !overview.error && <Loading rows={2} />}
      {shown && counts && (
        <>
          <Channel
            overview={shown}
            timezone={timezone}
            busy={overview.loading && stale === shown.refreshedAt}
            onRefresh={refresh}
          />
          <Metrics
            label="Aplicações por situação do envio"
            items={C.OFFICIAL_RECORD_GROUPS.map((g) => ({
              key: g,
              label: C.OFFICIAL_RECORD_GROUP_LABELS[g],
              value: counts[g].toLocaleString("pt-BR"),
              hint: g === "confirmed" && isTrial(shown.environment) ? "Sem valor oficial" : GROUP_HINTS[g],
              tone: tone(g, counts[g], shown.environment),
              active: group === g,
              onSelect: () => look("grupo", group === g ? null : GROUPS[g]),
            }))}
          />
          {(shown.late > 0 || shown.dueSoon > 0) && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <span className="text-muted-foreground">Prazo oficial:</span>
              {(
                [
                  ["late", "atrasadas", shown.late, shown.late === 1 ? "atrasada" : "atrasadas"],
                  ["soon", "perto", shown.dueSoon, "perto do prazo"],
                ] as const
              ).map(
                ([key, param, total, text]) =>
                  total > 0 && (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={due === key}
                      onClick={() => look("prazo", due === key ? null : param)}
                      className={cn(
                        "min-h-8 rounded-md border bg-card px-2.5 font-medium outline-none hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring",
                        key === "late" && "border-danger/50 text-danger",
                        due === key && "border-primary ring-1 ring-primary",
                      )}
                    >
                      {total.toLocaleString("pt-BR")} {text}
                    </button>
                  ),
              )}
            </div>
          )}
          {quiet && !filtered && (
            <p className="rounded-lg bg-success-soft px-4 py-2.5 text-sm text-success">
              <strong className="font-semibold">Fila em dia.</strong> Nenhuma dose espera correção, envio ou resposta.
            </p>
          )}
        </>
      )}

      <div className="space-y-3">
        <Toolbar>
          <SearchBox
            label="Buscar por paciente, vacina, lote ou profissional"
            placeholder="Paciente, vacina, lote ou profissional"
            value={search}
            onChange={(v) => {
              setPicked([]);
              setSearch(v);
            }}
          />
          <Choice
            label="Período"
            value={period}
            options={PERIODS}
            onChange={(v) => change({ periodo: v || null, de: null, ate: null })}
          />
          {custom && (
            <>
              <DateBox
                label="De"
                value={from ?? ""}
                max={to ?? undefined}
                onChange={(v) => change({ de: v || null })}
              />
              <DateBox
                label="Até"
                value={to ?? ""}
                min={from ?? undefined}
                onChange={(v) => change({ ate: v || null })}
              />
            </>
          )}
          <MoreFilters count={[state, vaccineId, vaccinatorId].filter(Boolean).length}>
            <Choice
              label="Situação"
              value={state ?? ""}
              options={[
                ["", "Todas"],
                ...C.OFFICIAL_RECORD_STATES.map((k) => [k, C.OFFICIAL_RECORD_STATE_LABELS[k]] as const),
              ]}
              onChange={(v) => look("situacao", v || null)}
            />
            <Choice
              label="Vacina"
              value={vaccineId ?? ""}
              options={[["", "Todas"], ...(shown?.vaccines ?? []).map((v) => [v.id, v.name] as const)]}
              onChange={(v) => change({ vacina: v || null })}
            />
            <Choice
              label="Profissional"
              value={vaccinatorId ?? ""}
              options={[["", "Todos"], ...(shown?.vaccinators ?? []).map((v) => [v.id, v.name] as const)]}
              onChange={(v) => change({ profissional: v || null })}
            />
          </MoreFilters>
        </Toolbar>
        {badRange && (
          <p role="alert" className="text-sm text-danger">
            A data final deve ser igual ou posterior à inicial. A lista mostra todas as datas até lá.
          </p>
        )}
        <AppliedFilters items={applied} onClear={clear} />
      </div>

      {stuck.length > 1 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 py-2.5 text-sm">
          <span>{stuck.length} doses pararam nesta lista e podem ser enviadas de novo.</span>
          <Button
            size="sm"
            variant="outline"
            loading={retrying || retried === list.items}
            onClick={() => void retryAll()}
          >
            Tentar todas de novo ({stuck.length})
          </Button>
        </div>
      )}
      {check && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 py-2.5 text-sm">
          <label className="flex min-h-8 items-center gap-3">
            <Checkbox
              className="size-5"
              checked={selected.length > 0 && selected.length === Math.min(100, batchable.length)}
              onCheckedChange={(v) => setPicked(v === true ? batchable.slice(0, 100).map((i) => i.id) : [])}
            />
            {plural(batchable.length, "dose anterior", "doses anteriores")} ao início do envio nesta lista
          </label>
          <Button size="sm" variant="outline" disabled={!selected.length} onClick={() => setBatch(selected)}>
            Já foram registradas ({selected.length})
          </Button>
        </div>
      )}

      <Panel>
        {list.items.length > 0 && (
          <DataTable
            caption="Doses aplicadas e a situação do envio"
            columns={[
              ...(check ? [{ label: "Selecionar", kind: "check" as const }] : []),
              { label: "Aplicação", kind: "date" },
              { label: "Paciente", kind: "main" },
              { label: "Vacina e dose", kind: "aux" },
              { label: "Situação e prazo", kind: "aux" },
              { label: "Ação", kind: "action" },
            ]}
          >
            {list.items.map((i) => {
              const limit = deadline(i, now);
              return (
                <Row
                  key={i.id}
                  data-open={opened === i.id}
                  data-selected={selected.includes(i.id)}
                  className="cursor-pointer"
                  onClick={openRow(i.id)}
                >
                  {check && (
                    <Cell kind="check">
                      {i.state === "before_start" && (
                        <Checkbox
                          className="size-5"
                          aria-label={`Selecionar a dose de ${i.patient.name}, ${formatDateTimeIn(i.appliedAt, i.timezone)}`}
                          checked={selected.includes(i.id)}
                          disabled={!selected.includes(i.id) && selected.length >= 100}
                          onCheckedChange={(v) => toggle(i.id, v === true)}
                        />
                      )}
                    </Cell>
                  )}
                  <Cell kind="date" label="Aplicada em">
                    {/* No tablet, a data quebra antes de a lista passar da tela. */}
                    <span className="whitespace-normal">{formatDateTimeIn(i.appliedAt, i.timezone)}</span>
                    {all && (
                      <span className="block text-xs whitespace-normal text-muted-foreground">{i.unit.name}</span>
                    )}
                  </Cell>
                  <Cell kind="main">
                    <button
                      type="button"
                      onClick={() => open(i.id)}
                      aria-label={`Abrir o envio de ${i.patient.name}, ${i.vaccine.name}`}
                      className="min-h-6 text-left font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {i.patient.name}
                    </button>
                    <span className="block text-xs whitespace-nowrap text-muted-foreground">
                      {i.patient.document ?? "Sem CPF e sem CNS"}
                    </span>
                  </Cell>
                  <Cell kind="aux">
                    {i.vaccine.name} · {C.APPLICATION_DOSE_LABELS[i.dose]}
                    <span className="block text-xs text-muted-foreground">Lote {i.lotNumber}</span>
                  </Cell>
                  <Cell kind="aux">
                    <Chip tone={STATE_TONES[i.state]}>{C.OFFICIAL_RECORD_STATE_LABELS[i.state]}</Chip>
                    {limit && (
                      <span
                        title={limit.at}
                        className={cn(
                          "mt-1 block text-xs text-muted-foreground",
                          limit.tone === "danger" && "font-semibold text-danger",
                          limit.tone === "warning" && "font-semibold text-warning",
                        )}
                      >
                        {limit.text}
                      </span>
                    )}
                  </Cell>
                  <Cell kind="action">
                    <ItemAction item={i} act={act} />
                  </Cell>
                </Row>
              );
            })}
          </DataTable>
        )}
        <ListFooter
          list={list}
          noun={["dose", "doses"]}
          filtered={filtered}
          onClear={clear}
          empty={{
            title: "Nenhuma dose aplicada ainda",
            description: "Quando uma vacina for aplicada, o envio aparece aqui sozinho.",
          }}
        />
      </Panel>

      {view.available && (
        <p className="pt-2 text-xs text-muted-foreground print:hidden">
          <button
            type="button"
            onClick={view.toggle}
            className="min-h-6 underline underline-offset-2 hover:text-foreground"
          >
            Usar a tela anterior dos envios
          </button>{" "}
          · os envios são os mesmos
        </p>
      )}

      {opened && (
        <SendPanel
          key={opened}
          id={opened}
          data={data}
          act={act}
          revision={shown?.revision}
          onClose={() => {
            act.reset();
            update({ dose: null });
          }}
          onChange={overview.reload}
          onOpen={open}
        />
      )}
      {batch && (
        <ExternalBatchDialog
          count={batch.length}
          onClose={() => setBatch(null)}
          onSave={async (reason) => {
            const result = await data.markExternal({
              unitId: session.activeUnitId!,
              applicationIds: [...batch],
              reason,
              confirm: true,
            });
            setBatch(null);
            setPicked([]);
            overview.reload();
            toast.success(
              `${plural(result.marked, "dose marcada", "doses marcadas")} como já registrada${result.marked === 1 ? "" : "s"}.${result.skipped ? ` ${result.skipped} mudaram de situação e ficaram como estavam.` : ""}`,
            );
          }}
        />
      )}
    </div>
  );
}

/** Homologação e demonstração: o que foi aceito não tem valor oficial. Sem ambiente liberado, nada disso se aplica. */
const isTrial = (environment: C.OfficialRecordEnvironment | null) =>
  environment === "homologation" || environment === "simulated";
function tone(group: C.OfficialRecordGroup, total: number, environment: C.OfficialRecordEnvironment | null): Tone {
  if (!total) return "neutral";
  if (group === "action") return "danger";
  if (group === "review") return "warning";
  if (group === "processing") return "info";
  return isTrial(environment) ? "neutral" : "success";
}

/** Ambiente, conexão e a última confirmação, numa faixa só. A homologação e a simulação ficam em destaque. */
function Channel({
  overview,
  timezone,
  busy,
  onRefresh,
}: {
  overview: C.OfficialRecordOverview;
  timezone: string;
  busy: boolean;
  onRefresh: () => void;
}) {
  const link = connection(overview.units);
  const { environment } = overview;
  const time = new Intl.DateTimeFormat("pt-BR", { timeStyle: "short", timeZone: timezone }).format(
    new Date(overview.refreshedAt),
  );
  return (
    <section aria-label="Conexão com a RNDS" className="overflow-hidden rounded-xl border bg-card">
      {environment && isTrial(environment) && (
        <p className="border-b border-warning/40 bg-warning-soft px-4 py-2 text-sm text-warning">
          <strong className="font-semibold">{ENVIRONMENT_NAMES[environment]}.</strong>{" "}
          {environment === "homologation"
            ? "Os registros são de teste e não valem como registro oficial."
            : "Nenhum registro sai para a RNDS e nada aqui vale como registro oficial."}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 text-sm">
        <dl className="flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-2">
          <div className="flex items-center gap-2">
            <dt className="text-muted-foreground">Ambiente</dt>
            <dd className="font-medium">{environment ? ENVIRONMENT_NAMES[environment] : "Não liberado"}</dd>
          </div>
          <div className="flex items-center gap-2">
            <dt className="text-muted-foreground">Conexão</dt>
            <dd>
              <Chip tone={link.tone}>{link.text}</Chip>
            </dd>
          </div>
          <div className="flex items-center gap-2">
            <dt className="text-muted-foreground">Última confirmação</dt>
            <dd className="font-medium whitespace-nowrap">
              {overview.lastConfirmedAt ? formatDateTimeIn(overview.lastConfirmedAt, timezone) : "Nenhuma ainda"}
            </dd>
          </div>
        </dl>
        <Button
          variant="ghost"
          size="sm"
          loading={busy}
          onClick={onRefresh}
          aria-label={`Atualizar agora. Última leitura às ${time}`}
        >
          <RefreshCw aria-hidden="true" />
          <span className="tabular-nums">{time}</span>
        </Button>
      </div>
      {link.tone !== "success" && environment !== "simulated" && (
        <p className="border-t px-4 py-2 text-sm text-muted-foreground">{link.message}</p>
      )}
    </section>
  );
}

function Scope({ all, active, onChange }: { all: boolean; active: string; onChange: (all: boolean) => void }) {
  return (
    <div
      role="group"
      aria-label="Unidades da consulta"
      className="inline-flex max-w-full rounded-lg border bg-card p-0.5"
    >
      {(
        [
          [false, active, Building2],
          [true, "Todas as unidades", Network],
        ] as const
      ).map(([value, label, Icon]) => (
        <button
          key={String(value)}
          type="button"
          aria-pressed={all === value}
          onClick={() => onChange(value)}
          className={cn(
            "inline-flex h-9 min-w-0 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
            all === value ? "bg-secondary text-secondary-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Icon className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{label}</span>
        </button>
      ))}
    </div>
  );
}
