"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { RefreshCw, Settings2 } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AppliedFilters,
  Choice,
  DateBox,
  Drawer,
  MoreFilters,
  Panel,
  plural,
  Problem,
  RowsLoading,
  SearchBox,
  Toolbar,
} from "@/features/finance/workspace/ui";
import { useList } from "@/features/finance/workspace/use-list";
import { restoreFocus } from "@/features/purchases/shared";
import { useHydrated } from "@/hooks/use-hydrated";
import { problemMessage } from "@/lib/api/problem";
import { useSession } from "@/lib/session/session-provider";
import { useAct } from "../actions";
import { ExternalBatchDialog } from "../dialogs";
import { SendPanel } from "../panel";
import { rememberSends } from "../return";
import { useRefresh } from "../use-refresh";
import { canRetryTogether, SETTINGS_PATH } from "../view";
import { GroupCards } from "./cards";
import { matrixData } from "./data";
import { Diagnosis } from "./diagnosis";
import { clock } from "./model";
import { Explained, QueueTable } from "./queue";
import styles from "./queue.module.css";
import { appliedFilters, GROUP_PARAMS, PERIODS, useQueueFilters } from "./queue-filters";
import { useMatrixView } from "./rollout";
import { SituationBlock } from "./status";
import { useDiagnosis, useOverview } from "./use-overview";

const TITLE = "Envio ao DATASUS";
const Title = () => (
  <h1 className="text-2xl leading-8 font-bold tracking-tight sm:text-[28px] sm:leading-9">{TITLE}</h1>
);

/** (ADR-0075) O Envio ao DATASUS como operação da matriz. Só apresentação: cada dose continua da unidade que aplicou. */
export function MatrixWorkspace() {
  const s = useSession();
  const hydrated = useHydrated();
  if (!s.permissions.includes("applications.read"))
    return (
      <div className="space-y-6">
        <Title />
        <EmptyState
          title="Você não tem acesso a esta área"
          description="Seu papel não permite ver as aplicações. Procure o administrador da rede."
        />
      </div>
    );
  // Os filtros vêm do endereço, que só o navegador conhece: até lá, o lugar de cada parte, sem número nenhum.
  if (!hydrated)
    return (
      <div className="space-y-4">
        <Title />
        <div role="status" className="space-y-4">
          <span className="sr-only">Carregando…</span>
          <div className="h-28 animate-pulse rounded-xl bg-muted motion-reduce:animate-none" />
          <div className="h-40 animate-pulse rounded-xl bg-muted motion-reduce:animate-none" />
        </div>
      </div>
    );
  return (
    <div
      // Outra unidade, outra pessoa ou outra permissão: a tela recomeça, sem nada da anterior.
      key={[s.tenant.id, s.user.id, s.activeUnitId, s.permissions.join(), s.networkPermissions.join()].join(":")}
      className="@container min-w-0"
    >
      <Workspace />
    </div>
  );
}

function Workspace() {
  const session = useSession();
  const view = useMatrixView();
  const f = useQueueFilters();
  const { active, filter, all, state, group, due } = f;
  const { timezone } = active;
  const [data] = useState(() => matrixData(session));
  const manages = session.networkPermissions.includes("admin.units.manage");

  // ------------------------------------------------------------ leituras
  const reading = useOverview(data, filter, active.id, all);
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
  const overview = reading.data?.totals;
  const options = overview ?? reading.last?.totals;
  const status = (reading.data ?? reading.last)?.matrix;
  // A matriz é a unidade ativa, e nunca "a primeira da lista": sem ela na resposta, a situação não é presumida.
  const channel = status?.units.find((u) => u.id === active.id)?.channel;
  const settings = useDiagnosis(data, manages, channel);
  const mine = (settings.data ?? settings.last)?.units.find((u) => u.unit.id === active.id);
  const counts = overview?.counts;
  const failed = !!reading.error;
  const reloadTotals = reading.reload;
  const now = useRefresh(overview, { overview: reloadTotals, list: list.refresh });
  /** A releitura que a pessoa pediu: nem a atualização automática nem a troca de filtro acendem o botão. */
  const [asked, setAsked] = useState<{ filter: unknown; revision: number }>();
  const busy = reading.loading && asked?.filter === filter && asked.revision === reading.revision;
  const refresh = () => {
    setAsked({ filter, revision: reading.revision + 1 });
    reloadTotals();
    list.refresh();
    if (manages) settings.reload();
  };
  // O "Tentar novamente" some quando a leitura volta: o foco vai para o resultado, e não para o começo da página.
  const wasFailed = useRef(failed);
  useEffect(() => {
    if (wasFailed.current && !failed && document.activeElement === document.body) restoreFocus(null);
    wasFailed.current = failed;
  }, [failed]);

  // ------------------------------------------------------------ ações
  // Depois de uma ação basta reler os totais: a lista vem junto quando eles mudam (`useRefresh`).
  const act = useAct({ data, onChange: reloadTotals, onOpen: (id) => f.show({ dose: id }) });
  const [batch, setBatch] = useState<readonly string[] | null>(null);
  // Marcar em lote só vale para as anteriores ao início, da matriz, e para quem pode decidir.
  const decides = !all && session.permissions.includes("applications.reverse");
  const batchable = decides ? list.items.filter((i) => i.state === "before_start") : [];
  const selected = batchable.filter((i) => f.picked.includes(i.id)).map((i) => i.id);
  // Depois de uma queda da RNDS, várias param juntas. O retorno incerto nunca entra aqui.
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
      const result = await data.resumeBatch({ unitId: active.id, applicationIds: stuck.map((i) => i.applicationId) });
      setRetried(list.items);
      toast.success(
        `${plural(result.resumed, "dose voltou", "doses voltaram")} para a fila.${result.skipped ? ` ${plural(result.skipped, "mudou", "mudaram")} de situação antes disso.` : ""}`,
      );
    } catch (error) {
      toast.error(problemMessage(error));
    } finally {
      resuming.current = false;
      setRetrying(false);
      reloadTotals();
      list.refresh();
    }
  };

  // ------------------------------------------------------------ textos do recorte
  const applied = appliedFilters(f, options);
  const narrowed = applied.some((a) => a.key !== "origem");
  const scope = [
    all ? "Aplicações de todas as unidades" : "Aplicações da matriz",
    f.period ? `aplicadas ${f.custom ? f.periodLabel : f.periodLabel.toLowerCase()}` : "todas as datas",
    (f.query || f.vaccineId || f.vaccinatorId) && "com os filtros em uso",
  ]
    .filter(Boolean)
    .join(" · ");
  /** Quantas a consulta encontrou. A situação escolhida não tem total no resumo: aí vale o que já foi lido. */
  const found =
    !counts || state
      ? null
      : group
        ? counts[group]
        : due
          ? overview![due === "late" ? "late" : "dueSoon"]
          : counts.total;
  const n = list.items.length;
  const result =
    found !== null && found >= n
      ? plural(found, "registro", "registros")
      : `${plural(n, "registro", "registros")}${list.next ? " na tela, e há mais" : ""}`;
  const read = status && clock(status.refreshedAt, timezone);

  return (
    <div className="min-w-0 space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <Title />
          <p className="mt-0.5 text-sm">
            <span className="font-medium">{active.name}</span>
            <span className="text-muted-foreground"> · Matriz responsável pelo envio</span>
          </p>
          <p className="text-sm text-muted-foreground">CNPJ {C.formatCnpj(active.legalEntityCnpj)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            className="bg-card"
            loading={busy}
            onClick={refresh}
            aria-label={`Atualizar${read ? `. Última leitura às ${read}` : ""}`}
          >
            <RefreshCw aria-hidden="true" />
            Atualizar
            {read && <span className="font-normal text-muted-foreground tabular-nums">{read}</span>}
          </Button>
          {manages && (
            <Button variant="outline" className="bg-card" asChild>
              <Link href={SETTINGS_PATH} onClick={rememberSends}>
                <Settings2 aria-hidden="true" />
                Configuração da matriz
              </Link>
            </Button>
          )}
        </div>
      </header>

      <SituationBlock
        overview={channel && status}
        channel={channel ?? "unavailable"}
        settings={mine}
        timezone={timezone}
        failed={failed}
        busy={busy}
        onRetry={refresh}
        onPendings={manages ? () => f.show({ ver: "pendencias" }) : undefined}
      />

      <div className="space-y-2">
        <p className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
          {scope}
          {failed && overview && (
            <span className="font-medium text-danger">
              · Dados das {clock(overview.refreshedAt, timezone)}, desatualizados
            </span>
          )}
        </p>
        <GroupCards
          counts={counts}
          environment={options?.environment ?? null}
          selected={group}
          failed={failed}
          onSelect={(g) => f.look("grupo", g && GROUP_PARAMS[g])}
        />
      </div>

      <div className="space-y-3">
        <Toolbar>
          <SearchBox
            label="Buscar por paciente, vacina, lote ou profissional"
            placeholder="Paciente, vacina, lote ou profissional"
            value={f.search}
            onChange={f.type}
          />
          <Choice
            label="Período"
            value={f.period}
            options={PERIODS}
            onChange={(v) => f.change({ periodo: v || null, de: null, ate: null })}
          />
          {f.custom && (
            <>
              <DateBox
                label="De"
                value={f.from ?? ""}
                max={f.to ?? undefined}
                onChange={(v) => f.change({ de: v || null })}
              />
              <DateBox
                label="Até"
                value={f.to ?? ""}
                min={f.from ?? undefined}
                onChange={(v) => f.change({ ate: v || null })}
              />
            </>
          )}
          <MoreFilters count={[state, f.vaccineId, f.vaccinatorId, all].filter(Boolean).length}>
            <Choice
              label="Situação"
              value={state ?? ""}
              options={[
                ["", "Todas"],
                ...C.OFFICIAL_RECORD_STATES.map((k) => [k, C.OFFICIAL_RECORD_STATE_LABELS[k]] as const),
              ]}
              onChange={(v) => f.look("situacao", v || null)}
            />
            <Choice
              label="Vacina"
              value={f.vaccineId ?? ""}
              options={[["", "Todas"], ...(options?.vaccines ?? []).map((v) => [v.id, v.name] as const)]}
              onChange={(v) => f.change({ vacina: v || null })}
            />
            <Choice
              label="Profissional"
              value={f.vaccinatorId ?? ""}
              options={[["", "Todos"], ...(options?.vaccinators ?? []).map((v) => [v.id, v.name] as const)]}
              onChange={(v) => f.change({ profissional: v || null })}
            />
            {f.network && (
              <div className="space-y-1.5">
                <Choice
                  label="Origem da aplicação"
                  value={all ? "rede" : ""}
                  options={[
                    ["", "Só a matriz"],
                    ["rede", "Todas as unidades"],
                  ]}
                  onChange={(v) => f.change({ escopo: v || null })}
                />
                <p className="text-sm text-muted-foreground">
                  Só muda o que a lista mostra. A unidade ativa, a credencial e o destino do envio continuam os mesmos.
                </p>
              </div>
            )}
          </MoreFilters>
        </Toolbar>
        {f.badRange && (
          <p role="alert" className="text-sm text-danger">
            A data final deve ser igual ou posterior à inicial. A lista mostra todas as datas até lá.
          </p>
        )}
        {applied.length > 0 && (
          <div className={styles.tags}>
            <AppliedFilters items={applied} onClear={f.clear} />
          </div>
        )}
      </div>

      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-4 py-2.5 text-sm">
          {/* Quem perde a linha de onde partiu (a dose mudou de situação) recebe o foco aqui, ao lado da lista. */}
          <p role="status" data-supply-result className="font-medium outline-none">
            {list.busy && !n ? "Carregando a fila…" : result}
            {counts && counts.total > 0 && counts.action === 0 && !group && !state && (
              <span className="font-normal text-muted-foreground"> · Nenhuma dose exige ação</span>
            )}
            {!!list.error && n > 0 && <span className="font-normal text-danger"> · Lista desatualizada</span>}
          </p>
          <Deadlines overview={overview} due={due} onSelect={(v) => f.look("prazo", v)} />
        </div>
        {(stuck.length > 1 || batchable.length > 0) && (
          <div className="flex flex-wrap gap-x-8 gap-y-2 border-b px-4 py-2.5 text-sm">
            {stuck.length > 1 && (
              <div className="flex min-w-0 flex-1 basis-80 items-center justify-between gap-3">
                <span className="min-w-0">{stuck.length} doses pararam e podem voltar à fila</span>
                <Button
                  size="sm"
                  variant="outline"
                  className="text-sm"
                  loading={retrying || retried === list.items}
                  onClick={() => void retryAll()}
                >
                  Tentar todas de novo ({stuck.length})
                </Button>
              </div>
            )}
            {batchable.length > 0 && (
              <div className="flex min-w-0 flex-1 basis-80 items-center justify-between gap-3">
                <label className="flex min-h-8 min-w-0 items-center gap-3">
                  <Checkbox
                    className="size-5"
                    checked={selected.length > 0 && selected.length === Math.min(100, batchable.length)}
                    onCheckedChange={(v) => f.setPicked(v === true ? batchable.slice(0, 100).map((i) => i.id) : [])}
                  />
                  {plural(batchable.length, "dose anterior", "doses anteriores")} ao início do envio
                </label>
                <Button
                  size="sm"
                  variant="outline"
                  className="text-sm"
                  disabled={!selected.length}
                  onClick={() => setBatch(selected)}
                >
                  Já foram registradas ({selected.length})
                </Button>
              </div>
            )}
          </div>
        )}
        {n > 0 && (
          <QueueTable
            items={list.items}
            now={now}
            origin={all}
            opened={f.opened}
            selection={
              batchable.length > 0
                ? {
                    ids: selected,
                    full: selected.length >= 100,
                    toggle: (id, on) => f.setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id))),
                  }
                : null
            }
            act={act}
            onOpen={(id) => f.show({ dose: id })}
          />
        )}
        {list.busy && !n && <RowsLoading rows={4} />}
        {/* A falha geral já está no alto, com o botão. Aqui, só quando é a lista que não veio. */}
        {!!list.error && (
          <div className="p-4 text-sm">
            {failed ? (
              !n && <p className="text-muted-foreground">A fila não pôde ser lida agora. Nenhuma dose foi alterada.</p>
            ) : (
              <Problem state={{ error: list.error, reload: list.reload }} />
            )}
          </div>
        )}
        {!list.busy && !list.error && !n && (
          <Nothing
            clean={group === "action" && !!counts && counts.action === 0 && counts.total > 0}
            others={counts?.total ?? 0}
            narrowed={narrowed}
            onOthers={() => f.look("grupo", null)}
            onClear={f.clear}
          />
        )}
        {list.next && (
          <div className="flex justify-center border-t px-4 py-3">
            <Button variant="outline" loading={list.busy} onClick={list.more}>
              Mostrar mais
            </Button>
          </div>
        )}
      </Panel>

      {view.available && (
        <p className="pt-2 text-sm text-muted-foreground print:hidden">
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

      {f.opened && (
        <SendPanel
          id={f.opened}
          data={data}
          act={act}
          revision={overview?.revision}
          onClose={() => {
            act.reset();
            f.show({ dose: null });
          }}
          onChange={reloadTotals}
          onOpen={(id) => {
            act.reset();
            f.show({ dose: id });
          }}
          explain={(detail) => <Explained detail={detail} activeUnitId={active.id} />}
        />
      )}
      {f.pendings && manages && !f.opened && (
        <Drawer
          title="Pendências da matriz"
          description={`${active.name} · CNPJ ${C.formatCnpj(active.legalEntityCnpj)}`}
          onClose={() => f.show({ ver: null })}
          footer={
            <Button asChild>
              <Link href={SETTINGS_PATH} onClick={rememberSends}>
                Abrir a configuração da matriz
              </Link>
            </Button>
          }
        >
          <Problem state={settings} />
          {mine ? <Diagnosis value={mine} onLeave={rememberSends} /> : !settings.error && <RowsLoading rows={4} />}
        </Drawer>
      )}
      {batch && (
        <ExternalBatchDialog
          count={batch.length}
          onClose={() => setBatch(null)}
          onSave={async (reason) => {
            const done = await data.markExternal({
              unitId: active.id,
              applicationIds: [...batch],
              reason,
              confirm: true,
            });
            setBatch(null);
            f.setPicked([]);
            reloadTotals();
            toast.success(
              `${plural(done.marked, "dose marcada", "doses marcadas")} como já registrada${done.marked === 1 ? "" : "s"}.${done.skipped ? ` ${done.skipped} mudaram de situação e ficaram como estavam.` : ""}`,
            );
          }}
        />
      )}
    </div>
  );
}

/** Os prazos que o sistema calculou, ao lado do resultado. Só aparecem quando há dose neles. */
function Deadlines({
  overview,
  due,
  onSelect,
}: {
  overview: C.OfficialRecordOverview | undefined;
  due: "late" | "soon" | null;
  onSelect: (value: "atrasadas" | "perto" | null) => void;
}) {
  if (!overview || (!overview.late && !overview.dueSoon)) return null;
  const items = [
    ["late", "atrasadas", overview.late, overview.late === 1 ? "atrasada" : "atrasadas"],
    ["soon", "perto", overview.dueSoon, "perto do prazo"],
  ] as const;
  return (
    <div role="group" aria-label="Prazo oficial" className="flex flex-wrap items-center gap-2">
      {items.map(
        ([key, param, total, text]) =>
          total > 0 && (
            <button
              key={key}
              type="button"
              aria-pressed={due === key}
              onClick={() => onSelect(due === key ? null : param)}
              className={cn(
                "min-h-8 rounded-md px-2.5 font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring",
                key === "late" ? "bg-danger-soft text-danger" : "bg-warning-soft text-warning",
                due === key && "ring-2 ring-primary",
              )}
            >
              {total.toLocaleString("pt-BR")} {text}
            </button>
          ),
      )}
    </div>
  );
}

/** Três vazios que não se confundem: nada a resolver, nada com esses filtros e nada aplicado ainda. */
function Nothing({
  clean,
  others,
  narrowed,
  onOthers,
  onClear,
}: {
  clean: boolean;
  others: number;
  narrowed: boolean;
  onOthers: () => void;
  onClear: () => void;
}) {
  const [title, text, action] = clean
    ? ([
        "Nenhuma dose exige ação",
        "Não há dado para corrigir nem recusa para analisar.",
        <Button key="outras" variant="outline" onClick={onOthers}>
          {others === 1 ? "Ver o outro registro" : `Ver os outros ${others.toLocaleString("pt-BR")} registros`}
        </Button>,
      ] as const)
    : narrowed
      ? ([
          "Nenhum registro encontrado",
          "Nenhuma dose combina com a busca e os filtros em uso.",
          <Button key="limpar" variant="outline" onClick={onClear}>
            Limpar filtros
          </Button>,
        ] as const)
      : ([
          "Ainda não há doses registradas neste período",
          "Quando uma vacina for aplicada, a dose aparece aqui.",
          null,
        ] as const);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-5 text-sm">
      <div className="min-w-0">
        <p className="text-base font-semibold">{title}</p>
        <p className="text-muted-foreground">{text}</p>
      </div>
      {action}
    </div>
  );
}
