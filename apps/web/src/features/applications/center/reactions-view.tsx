"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import type { RecordAction } from "@/components/ds/record-actions";
import {
  type Applied,
  AppliedFilters,
  Chip,
  Choice,
  Drawer,
  Facts,
  Loading,
  MoreFilters,
  Panel,
  Problem,
  SearchBox,
  shortDate,
  Toolbar,
} from "@/features/finance/workspace/ui";
import { useList } from "@/features/finance/workspace/use-list";
import { useDebounced, useLoad } from "@/features/purchases/shared";
import { ProblemError } from "@/lib/api/problem";
import { LotBox, RangeBox } from "./filters";
import { CenterFrame } from "./frame";
import { ReactionDialog } from "./record-dialogs";
import { ageText, dayAndHour, Note, PersonLine, SEVERITY_TONES, useCenter } from "./shared";
import { CenterCell, CenterRow, CenterTable, CountTabs, ListState, RowMenu } from "./table";
import { oneOf, useCenterScope, useCenterUrl, useRemembered, validDate, validId, viewHref, zoneOf } from "./url";

const TABS = ["abertas", "contato", "encerradas", "todas"] as const;
type Tab = (typeof TABS)[number];
const QUERY: Record<Tab, { status: C.ReactionStatus | null; followUpDue: boolean }> = {
  abertas: { status: "open", followUpDue: false },
  contato: { status: "open", followUpDue: true },
  encerradas: { status: "closed", followUpDue: false },
  todas: { status: null, followUpDue: false },
};

/** Os casos de reação: a lista não mostra o relato, que é dado de saúde e abre só para quem pode ler. */
export function ReactionsView() {
  const { api, session, can } = useCenter();
  const scope = useCenterScope();
  const { params, update } = useCenterUrl();
  const [typed, setTyped] = useRemembered("central-reacoes");
  const search = useDebounced(typed.trim(), 350);
  const tab = oneOf(TABS, params.get("situacao")) ?? (search ? "todas" : "abertas");
  const severity = oneOf(C.REACTION_SEVERITIES, params.get("gravidade"));
  const lot = params.get("lote") ?? "";
  const from = validDate(params.get("de"));
  const to = validDate(params.get("ate"));
  const range = !!from && !!to && from <= to;
  const opened = validId(params.get("reacao"));
  const [meta, setMeta] = useState<Pick<C.ReactionPage, "today" | "counts">>();
  const loader = useCallback(
    async (cursor?: string) => {
      const page = await api.reactions({
        unitId: scope.unitId,
        ...QUERY[tab],
        severity,
        from: range ? from : null,
        to: range ? to : null,
        search,
        lot,
        cursor: cursor ?? null,
      });
      if (!cursor) setMeta({ today: page.today, counts: page.counts });
      return page;
    },
    [api, scope.unitId, tab, severity, range, from, to, search, lot],
  );
  const list = useList(loader);
  const today = meta?.today ?? C.localDateTimeOf(new Date(), scope.timezone).date;
  const c = meta?.counts;
  const clear = () => {
    setTyped("");
    update({ situacao: null, gravidade: null, lote: null, periodo: null, de: null, ate: null });
  };
  const applied: Applied[] = [
    ...(search ? [{ key: "busca", label: `Busca: ${search}`, onRemove: () => setTyped("") }] : []),
    ...(severity
      ? [
          {
            key: "gravidade",
            label: C.REACTION_SEVERITY_LABELS[severity],
            onRemove: () => update({ gravidade: null }),
          },
        ]
      : []),
    ...(lot ? [{ key: "lote", label: `Lote ${lot}`, onRemove: () => update({ lote: null }) }] : []),
    ...(range
      ? [
          {
            key: "periodo",
            label: `De ${shortDate(from)} a ${shortDate(to)}`,
            onRemove: () => update({ periodo: null, de: null, ate: null }),
          },
        ]
      : []),
  ];
  return (
    <CenterFrame
      view="reacoes"
      subtitle="acompanhamento depois da aplicação"
      action={
        can("applications.write") ? (
          <Button asChild>
            {/* A reação nasce do registro da dose: o lote e a pessoa vêm dele. */}
            <Link href={viewHref("historico", { periodo: "30" })}>Registrar reação</Link>
          </Button>
        ) : undefined
      }
    >
      <Panel>
        <div className="space-y-3 border-b p-3 sm:p-4">
          <Toolbar>
            <SearchBox
              label="Buscar nas reações"
              placeholder="Nome ou código da pessoa"
              value={typed}
              onChange={setTyped}
            />
            <MoreFilters count={[severity, lot, range].filter(Boolean).length}>
              <Choice
                label="Gravidade"
                value={severity ?? ""}
                options={[
                  ["", "Todas"],
                  ...C.REACTION_SEVERITIES.map((v) => [v, C.REACTION_SEVERITY_LABELS[v]] as const),
                ]}
                onChange={(v) => update({ gravidade: v || null })}
              />
              <LotBox label="Lote" value={lot} onChange={(v) => update({ lote: v || null })} />
              <RangeBox from={from} to={to} onChange={update} />
            </MoreFilters>
          </Toolbar>
          <CountTabs
            label="Situação dos casos"
            value={tab}
            options={[
              { id: "abertas", label: "Em acompanhamento", count: c?.open },
              { id: "contato", label: "Contato para hoje ou atrasado", count: c?.followUpDue },
              { id: "encerradas", label: "Encerradas", count: c?.closed },
              { id: "todas", label: "Todas" },
            ]}
            onChange={(v) => update({ situacao: v })}
          />
          <AppliedFilters items={applied} onClear={clear} />
        </div>
        {list.items.length > 0 && (
          <CenterTable
            caption="Reações e intercorrências"
            columns={[
              { label: "Começou em", kind: "when" },
              { label: "Paciente", kind: "main" },
              { label: "Vacina e lote", kind: "info" },
              { label: "Situação", kind: "info" },
              { label: "Próximo contato", kind: "extra" },
              { label: "Ação", kind: "action" },
            ]}
          >
            {list.items.map((r) => (
              <CenterRow
                key={r.id}
                open={opened === r.id}
                name={r.patient.name}
                when={<span className="font-semibold">{dayAndHour(r.onsetAt, zoneOf(session, r.unit.id))}</span>}
              >
                <CenterCell kind="main">
                  <span className="block font-semibold">{r.patient.name}</span>
                  <PersonLine person={r.patient} today={today} />
                  {scope.all && <span className="block text-xs font-medium">{r.unit.name}</span>}
                </CenterCell>
                <CenterCell kind="info">
                  <span className="block font-medium">{r.vaccineName}</span>
                  <span className="block text-xs text-muted-foreground">
                    Lote {r.lotNumber} · aplicada em {dayAndHour(r.appliedAt, zoneOf(session, r.unit.id))}
                  </span>
                </CenterCell>
                <CenterCell kind="info">
                  <span className="flex flex-wrap gap-1">
                    <Chip tone={SEVERITY_TONES[r.severity]}>{C.REACTION_SEVERITY_LABELS[r.severity]}</Chip>
                    <Chip>{C.REACTION_STATUS_LABELS[r.status]}</Chip>
                  </span>
                  {r.notification === "pending" && (
                    <span className="mt-1 block text-xs text-warning">{C.REACTION_NOTIFICATION_LABELS.pending}</span>
                  )}
                </CenterCell>
                <CenterCell kind="extra" label="Próximo contato:">
                  {r.followUpOn ? (
                    <span className={r.followUpLate ? "font-semibold text-danger" : ""}>
                      {shortDate(r.followUpOn)}
                      {r.followUpLate && " · atrasado"}
                    </span>
                  ) : (
                    "Não marcado"
                  )}
                </CenterCell>
                <CenterCell kind="action">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-9 px-3"
                    aria-label={`Abrir caso: ${r.vaccineName}, ${r.patient.name}`}
                    onClick={() => update({ reacao: r.id })}
                  >
                    Abrir caso
                  </Button>
                </CenterCell>
              </CenterRow>
            ))}
          </CenterTable>
        )}
        <ListState
          list={list}
          noun={["caso", "casos"]}
          empty={{
            title:
              applied.length || tab !== "abertas"
                ? "Nenhum caso encontrado para estes filtros"
                : "Nenhum caso em acompanhamento",
            description: "Para registrar uma reação, abra a dose no Histórico e escolha “Registrar reação”.",
            action: (
              <div className="flex flex-wrap justify-center gap-2">
                <Button asChild>
                  <Link href={viewHref("historico", { periodo: "30" })}>Abrir o histórico</Link>
                </Button>
                {(applied.length > 0 || tab !== "abertas") && (
                  <Button variant="outline" onClick={clear}>
                    Limpar filtros
                  </Button>
                )}
              </div>
            ),
          }}
        />
      </Panel>
      {opened && (
        <ReactionDrawer
          key={opened}
          id={opened}
          today={today}
          onClose={() => update({ reacao: null })}
          onChanged={list.reload}
        />
      )}
    </CenterFrame>
  );
}

type EntryKind = C.ReactionEntryRequest["kind"];
function ReactionDrawer({
  id,
  today,
  onClose,
  onChanged,
}: {
  id: string;
  today: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { api, session } = useCenter();
  const { go } = useCenterUrl();
  const state = useLoad(useCallback(() => api.reaction(id), [api, id]));
  const [writing, setWriting] = useState<EntryKind>();
  const [stale, setStale] = useState(false);
  const d = state.data;
  if (!d)
    return (
      <Drawer title="Reação" description="Caso de reação depois da aplicação" onClose={onClose}>
        {state.loading ? <Loading /> : <Problem state={state} />}
      </Drawer>
    );
  const zone = zoneOf(session, d.unit.id);
  const last = d.entries[0]!;
  const open = d.status === "open";
  const secondary: RecordAction[] = [
    ...(d.canWrite && open
      ? [
          { key: "correction", label: "Corrigir anotação", onSelect: () => setWriting("correction") },
          { key: "closing", label: "Encerrar caso", onSelect: () => setWriting("closing") },
        ]
      : []),
    {
      key: "record",
      label: "Ver registro da dose",
      onSelect: () => go("historico", { registro: d.applicationId, periodo: "tudo", situacao: "todas", reacao: null }),
    },
    {
      key: "card",
      label: "Ver carteira",
      onSelect: () => go("carteira", { pessoa: d.patient.personId, reacao: null }),
    },
  ];
  return (
    <Drawer
      title={d.patient.name}
      description={
        <>
          <span className="block">
            {d.patient.birthDate ? `Nascimento ${shortDate(d.patient.birthDate)} · ` : ""}
            {ageText(d.patient.birthDate, today)} · cód. {d.patient.code}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">
              {d.vaccineName} · lote {d.lotNumber}
            </span>
            <Chip tone={SEVERITY_TONES[d.severity]}>{C.REACTION_SEVERITY_LABELS[d.severity]}</Chip>
            <Chip>{C.REACTION_STATUS_LABELS[d.status]}</Chip>
          </span>
        </>
      }
      onClose={onClose}
      footer={
        <>
          {d.canWrite && (
            <Button onClick={() => setWriting(open ? "follow_up" : "reopening")}>
              {open ? "Registrar acompanhamento" : "Reabrir caso"}
            </Button>
          )}
          <RowMenu label={`reação de ${d.patient.name}`} actions={secondary} />
        </>
      }
    >
      {stale && (
        <Note tone="warning">Outra pessoa anotou neste caso. Leia a anotação nova antes de escrever a sua.</Note>
      )}
      <Facts
        items={[
          ["Começou em", dayAndHour(last.onsetAt, zone)],
          ["Aplicada em", `${dayAndHour(d.appliedAt, zone)} · ${d.unit.name}`],
          [
            "Próximo contato",
            d.followUpOn ? `${shortDate(d.followUpOn)}${d.followUpLate ? " · atrasado" : ""}` : "Não marcado",
          ],
          [
            "Notificação",
            `${C.REACTION_NOTIFICATION_LABELS[last.notification]}${last.notifiedOn ? ` em ${shortDate(last.notifiedOn)}` : ""}${last.notificationProtocol ? ` · protocolo ${last.notificationProtocol}` : ""}`,
          ],
        ]}
      />
      {last.notification === "pending" && (
        <Note>
          O sistema não envia notificações: registre no site do e-SUS Notifica e anote aqui o dia e o protocolo.
        </Note>
      )}
      {!d.canReadText && (
        <p className="text-sm text-muted-foreground">
          O relato aparece só para quem aplica ou corrige aplicações nesta unidade.
        </p>
      )}
      {!d.canWrite && d.unit.id !== session.activeUnitId && (
        <p className="text-sm text-muted-foreground">Para anotar neste caso, troque a unidade para {d.unit.name}.</p>
      )}
      <section aria-labelledby="anotacoes" className="space-y-2">
        <h3 id="anotacoes" className="text-sm font-semibold">
          Anotações, da mais nova à mais antiga
        </h3>
        <ol className="space-y-3">
          {d.entries.map((e) => (
            <li key={e.seq} className="rounded-lg border p-3 text-sm">
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{C.REACTION_ENTRY_KIND_LABELS[e.kind]}</span>
                <Chip tone={SEVERITY_TONES[e.severity]}>{C.REACTION_SEVERITY_LABELS[e.severity]}</Chip>
              </p>
              <p className="text-xs text-muted-foreground">
                {dayAndHour(e.recorded.at, zone)} · {e.recorded.name} · {e.registry.council} {e.registry.number}/
                {e.registry.uf}
              </p>
              {e.description && <p className="mt-2 break-words whitespace-pre-wrap">{e.description}</p>}
              {e.conduct && (
                <p className="mt-2 break-words whitespace-pre-wrap">
                  <span className="font-medium">Conduta:</span> {e.conduct}
                </p>
              )}
              <p className="mt-2 text-xs text-muted-foreground">
                {C.REACTION_NOTIFICATION_LABELS[e.notification]}
                {e.followUpOn ? ` · próximo contato ${shortDate(e.followUpOn)}` : ""}
              </p>
            </li>
          ))}
        </ol>
      </section>
      {writing && (
        <ReactionDialog
          application={{
            id: d.applicationId,
            appliedAt: d.appliedAt,
            unitId: d.unit.id,
            label: `${d.patient.name} · ${d.vaccineName}, lote ${d.lotNumber}`,
          }}
          reaction={d}
          kind={writing}
          onClose={() => setWriting(undefined)}
          onError={(error) => {
            if (error instanceof ProblemError && error.code === "reaction.changed") {
              setWriting(undefined);
              setStale(true);
              state.reload();
            }
          }}
          onDone={() => {
            setWriting(undefined);
            setStale(false);
            state.reload();
            onChanged();
          }}
        />
      )}
    </Drawer>
  );
}
