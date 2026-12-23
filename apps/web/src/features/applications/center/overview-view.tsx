"use client";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Chip, Panel, type Tone } from "@/features/finance/workspace/ui";
import { useActiveUnit } from "@/lib/session/session-provider";
import { CenterFrame } from "./frame";
import { Indicators, useSummary } from "./indicators";
import { OFFICIAL_HREF } from "./official";
import { dayAndHour, longDay, useCenter } from "./shared";
import { CenterCell, CenterRow, CenterTable } from "./table";
import { type CenterView, useCenterScope, useCenterUrl, viewHref } from "./url";

/** O dia da unidade (ou de todas): cada número leva à lista que ele conta. */
export function OverviewView() {
  const { session, can } = useCenter();
  const scope = useCenterScope();
  const summary = useSummary();
  const { activeUnit, setActiveUnit, pending } = useActiveUnit();
  const { go } = useCenterUrl();
  const d = summary.data;
  const today = d?.today ?? C.localDateTimeOf(new Date(), scope.timezone).date;
  const clinical = can("applications.read") || can("applications.write");
  const attention: {
    key: string;
    /** Nulo: quem está vendo não tem acesso a este número, e a linha não aparece. */
    n: number | null;
    text: string;
    tone: Tone;
    view: CenterView;
    values: Record<string, string>;
  }[] = d
    ? [
        {
          key: "previous",
          n: d.period.previous,
          text: d.period.previous === 1 ? "dose com data em dia anterior" : "doses com data em dias anteriores",
          tone: "danger",
          view: "sala",
          values: { periodo: "previous" },
        },
        {
          key: "undated",
          n: d.period.undated,
          text: d.period.undated === 1 ? "dose contratada sem data" : "doses contratadas sem data",
          tone: "warning",
          view: "sala",
          values: { periodo: "undated" },
        },
        {
          key: "review",
          n: d.forecastsToReview,
          text:
            d.forecastsToReview === 1 ? "data de retorno esperando validação" : "datas de retorno esperando validação",
          tone: "warning",
          view: "retornos",
          values: { ver: "review" },
        },
        {
          key: "followup",
          n: d.reactionsToFollowUp,
          text:
            d.reactionsToFollowUp === 1
              ? "reação com contato para hoje ou atrasado"
              : "reações com contato para hoje ou atrasado",
          tone: "danger",
          view: "reacoes",
          values: { situacao: "contato" },
        },
      ]
    : [];
  const shown = attention.flatMap(({ n, ...a }) => (n === null ? [] : [{ ...a, n }]));
  return (
    <CenterFrame
      view="visao"
      subtitle={longDay(today)}
      action={
        <Button asChild>
          <Link
            href={viewHref("sala")}
            onClick={(e) => {
              e.preventDefault();
              go("sala");
            }}
          >
            Abrir a sala de vacinação
          </Link>
        </Button>
      }
    >
      <Indicators state={summary} />
      {d && (
        <>
          <p className="text-xs text-muted-foreground">
            Atualizado em {dayAndHour(d.asOf, scope.timezone)}. Uma dose pode estar em mais de um número (paga, com
            horário e atrasada): os números não se somam.
          </p>
          <div className="grid items-start gap-4 @4xl:grid-cols-2">
            <Panel title="Pede atenção">
              <ul className="divide-y">
                {shown.map((a) => (
                  <li key={a.key} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm">
                    <span className="flex min-w-0 items-center gap-3">
                      <Chip tone={a.n ? a.tone : "neutral"}>{a.n.toLocaleString("pt-BR")}</Chip>
                      <span>{a.text}</span>
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-9"
                      disabled={!a.n || (a.view === "reacoes" && !can("applications.read"))}
                      aria-label={`Ver ${a.text}`}
                      onClick={() => go(a.view, a.values)}
                    >
                      Ver
                    </Button>
                  </li>
                ))}
              </ul>
            </Panel>
            <Panel title="Doses contratadas em aberto">
              <ul className="divide-y">
                {C.VACCINATION_QUEUE_STATUSES.map((s) => (
                  <li key={s} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm">
                    <span>
                      <span className="font-medium">{C.VACCINATION_QUEUE_STATUS_LABELS[s]}</span>
                      <span className="block text-xs text-muted-foreground">{STATUS_HINTS[s]}</span>
                    </span>
                    <span className="flex items-center gap-3">
                      <strong className="tabular-nums">{d.status[s].toLocaleString("pt-BR")}</strong>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-9"
                        disabled={!d.status[s]}
                        aria-label={`Ver ${C.VACCINATION_QUEUE_STATUS_LABELS[s].toLowerCase()}`}
                        onClick={() => go("sala", { situacao: s, periodo: "all" })}
                      >
                        Ver
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          </div>
          {scope.all && (
            <Panel title="Por unidade">
              <CenterTable
                caption="Totais por unidade"
                columns={[
                  { label: "Unidade", kind: "when" },
                  { label: "Em aberto", kind: "info" },
                  { label: "Aguardando agora", kind: "info" },
                  { label: "Retornos em atraso", kind: "info" },
                  { label: "Aplicadas hoje", kind: "info" },
                  { label: "Ação", kind: "action" },
                ]}
              >
                {d.units.map((u) => (
                  <CenterRow
                    key={u.unit.id}
                    name={u.unit.name}
                    compact
                    when={<span className="font-semibold">{u.unit.name}</span>}
                  >
                    <CenterCell kind="info" label="Em aberto:">
                      {u.status.open.toLocaleString("pt-BR")}
                    </CenterCell>
                    <CenterCell kind="info" label="Aguardando agora:">
                      {u.waiting.toLocaleString("pt-BR")}
                    </CenterCell>
                    <CenterCell kind="info" label="Retornos em atraso:">
                      {u.overdue.toLocaleString("pt-BR")}
                    </CenterCell>
                    <CenterCell kind="info" label="Aplicadas hoje:">
                      {u.appliedToday === null ? "Sem acesso" : u.appliedToday.toLocaleString("pt-BR")}
                    </CenterCell>
                    <CenterCell kind="action">
                      {u.unit.id === activeUnit.id ? (
                        <Button size="sm" variant="outline" className="h-9" onClick={() => scope.setAll(false)}>
                          Ver só esta
                        </Button>
                      ) : (
                        session.units.some((x) => x.id === u.unit.id) && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-9"
                            loading={pending}
                            aria-label={`Trocar para ${u.unit.name}`}
                            onClick={() => void setActiveUnit(u.unit.id)}
                          >
                            Trocar para esta
                          </Button>
                        )
                      )}
                    </CenterCell>
                  </CenterRow>
                ))}
              </CenterTable>
            </Panel>
          )}
        </>
      )}
      <nav aria-label="Outras áreas ligadas à vacinação" className="flex flex-wrap gap-2 text-sm">
        {RELATED.filter((l) => can(l.needs)).map((l) => (
          <Button key={l.href} asChild variant="outline" size="sm" className="h-9 bg-card">
            <Link href={l.href}>{l.label}</Link>
          </Button>
        ))}
      </nav>
      {!clinical && (
        <p className="text-xs text-muted-foreground">
          Carteira, reações e histórico têm dados de saúde e aparecem só para quem aplica ou lê aplicações.
        </p>
      )}
    </CenterFrame>
  );
}
const STATUS_HINTS: Record<C.VaccinationQueueStatus, string> = {
  open: "Cada dose conta uma vez",
  reserved: "Das agendadas, as que já têm lote separado",
  scheduled: "Com horário na agenda",
  unscheduled: "Sem horário na agenda",
};
const RELATED: readonly { needs: C.PermissionCode; href: string; label: string }[] = [
  { needs: "appointments.read", href: "/agendamentos", label: "Agenda" },
  { needs: "stock.read", href: "/estoque", label: "Estoque" },
  { needs: "sales.read", href: "/pacotes", label: "Pacotes" },
  { needs: "applications.read", href: OFFICIAL_HREF, label: "Envios ao DataSUS" },
];
