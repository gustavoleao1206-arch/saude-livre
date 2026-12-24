"use client";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { CalendarPlus, CalendarX2, CircleCheck, type LucideIcon, SearchX, ShoppingBag, Syringe } from "lucide-react";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { AppliedFilters, Panel, SearchBox } from "@/features/finance/workspace/ui";
import { problemMessage } from "@/lib/api/problem";
import { DoseFilters, type DoseQueue, Elsewhere, useDoseQueue } from "../center/dose-queue";
import { ForecastDialog, type ForecastTarget } from "../center/forecast-dialog";
import { CenterFrame } from "../center/frame";
import { isUncertain, Note, useCenter } from "../center/shared";
import { SwitchUnit } from "../center/switch-unit";
import { ListState } from "../center/table";
import { useCenterScope, useCenterUrl } from "../center/url";
import { LiveStatus, useLive } from "./live";
import { RoomPanels } from "./panels";
import { PendingLoading, PendingRow, PendingTable } from "./pending-row";
import styles from "./pending.module.css";

type Status = C.VaccinationQueueStatus;
const isCpf = (text: string) => text.replace(/\D/g, "").length === 11;

/**
 * (T-0113) As Doses pendentes na Central nova: as mesmas doses, filtros, endereços e permissões da lista anterior, que
 * continua em `../center/room.tsx`. O recorte de data são os números do alto; a situação, o trilho; e a lista vem agrupada
 * por quando, com o próximo passo de cada dose.
 */
export function PendingView() {
  const { session, can } = useCenter();
  const scope = useCenterScope();
  const { update } = useCenterUrl();
  const queue = useDoseQueue(true);
  const { list, meta, fresh, today, typed, setTyped, search, linked, period, applied, clear } = queue;
  const canApply = can("applications.write");
  // Cada consulta pelo CPF conta no limite da hora: com ele na busca, a tela não se repete sozinha.
  const byCpf = isCpf(search);
  useLive(() => {
    if (!byCpf) list.refresh();
  });
  const [moving, setMoving] = useState<{ entitlementId: string; unit: { id: string; name: string } }>();
  const [forecasting, setForecasting] = useState<ForecastTarget>();
  const open = (dose: C.VaccinationDose) => {
    if (dose.unit.id === session.activeUnitId) update({ entitlementId: dose.entitlementId });
    else setMoving({ entitlementId: dose.entitlementId, unit: dose.unit });
  };
  const n = list.items.length;
  // Com a última resposta válida na tela, a falha da atualização vira um aviso: a lista não some.
  const kept = !!list.error && !!fresh;
  const failed = !!list.error && !fresh;

  return (
    <CenterFrame
      view="pendentes"
      action={
        can("appointments.manage") ? (
          <Button asChild>
            <Link href="/agendamentos/novo">
              <CalendarPlus aria-hidden="true" />
              Novo agendamento
            </Link>
          </Button>
        ) : undefined
      }
    >
      <Days
        period={period}
        status={queue.status}
        counts={meta?.counts?.period}
        failed={failed}
        onSelect={(p) => update({ periodo: p, de: null, ate: null })}
      />
      <Panel>
        <div className="space-y-3 border-b p-3">
          <div role="search" className="flex flex-wrap items-center gap-2">
            <SearchBox
              label="Buscar na fila"
              placeholder={
                can("patients.read") ? "Nome, código, CPF completo ou nº da venda" : "Nome, código ou nº da venda"
              }
              value={typed}
              onChange={setTyped}
            />
            <DoseFilters queue={queue} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <Situation
              status={queue.status}
              counts={meta?.counts?.status}
              onChange={(situacao) => update({ situacao })}
            />
            <LiveStatus
              asOf={fresh?.receivedAt}
              timezone={scope.timezone}
              failed={
                kept ? (isUncertain(list.error) ? "Sem conexão com o sistema." : problemMessage(list.error)) : null
              }
              busy={list.busy}
              onRetry={list.reload}
            />
          </div>
          {byCpf && <p className="text-xs text-muted-foreground">Na busca por CPF, a lista não se atualiza sozinha.</p>}
          <AppliedFilters items={applied} onClear={clear} />
        </div>
        {n > 0 && (
          <PendingTable
            doses={list.items}
            today={today}
            grouped={period === "all" || period === "range"}
            origin={can("sales.read") ? "Origem e pagamento" : "Origem"}
          >
            {(dose) => (
              <PendingRow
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
                onChanged={list.reload}
              />
            )}
          </PendingTable>
        )}
        {list.busy && !n ? (
          <PendingLoading />
        ) : !n && !failed ? (
          <Nothing queue={queue} />
        ) : (
          <ListState
            list={kept ? { ...list, error: undefined } : list}
            noun={["dose", "doses"]}
            total={period === "range" ? null : meta?.counts?.status[queue.status]}
            empty={{ title: "", description: "" }}
          />
        )}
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
      <RoomPanels rows={[]} onChanged={list.refresh} />
      {moving && <SwitchUnit {...moving} onClose={() => setMoving(undefined)} />}
      {forecasting && (
        <ForecastDialog
          target={forecasting}
          onClose={() => setForecasting(undefined)}
          onDone={() => {
            setForecasting(undefined);
            list.reload();
          }}
        />
      )}
    </CenterFrame>
  );
}

// ---------------------------------------------------------------- os recortes

/** O que os números contam: eles acompanham a situação escolhida logo abaixo. */
const COUNTED: Record<Status, string> = {
  unscheduled: "doses sem horário",
  scheduled: "doses agendadas",
  reserved: "com lote reservado",
  open: "doses em aberto",
};
/** O total e as quatro partes dele, nesta ordem: o que passou vem antes do que ainda vai chegar. */
const DAYS = [
  ["all", "primary", null],
  ["previous", "danger", "a data já passou"],
  ["today", "warning", "para hoje"],
  ["next", "info", "depois de hoje"],
  ["undated", "neutral", "falta definir o dia"],
] as const satisfies readonly (readonly [keyof C.VaccinationPeriodCounts, string, string | null])[];
function Days({
  period,
  status,
  counts,
  failed,
  onSelect,
}: {
  period: C.VaccinationQueuePeriod;
  status: Status;
  counts: C.VaccinationPeriodCounts | undefined;
  failed: boolean;
  onSelect: (period: keyof C.VaccinationPeriodCounts) => void;
}) {
  return (
    <div role="group" aria-label="Período" className={styles.days}>
      {DAYS.map(([key, tone, hint]) => {
        const value = failed ? undefined : counts?.[key];
        return (
          <button
            key={key}
            type="button"
            aria-pressed={period === key}
            data-tone={tone}
            data-empty={!value || undefined}
            onClick={() => onSelect(key)}
            className={styles.day}
          >
            <strong className={styles.number}>{value === undefined ? "–" : value.toLocaleString("pt-BR")}</strong>
            <span className="min-w-0">
              <span className="block text-sm leading-5 font-semibold">{C.VACCINATION_QUEUE_PERIOD_LABELS[key]}</span>
              <span className="block text-xs leading-4 text-muted-foreground">
                {failed ? "indisponível" : value === undefined ? "carregando" : (hint ?? COUNTED[status])}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Sem horário mais agendadas dão todas em aberto: são as três partes do trilho. "Com lote reservado" é um pedaço das
 * agendadas, e por isso é uma marca ao lado, que leva para elas.
 */
function Situation({
  status,
  counts,
  onChange,
}: {
  status: Status;
  counts: C.VaccinationStatusCounts | undefined;
  onChange: (status: Status) => void;
}) {
  const count = (key: Status) => (counts ? counts[key].toLocaleString("pt-BR") : "–");
  const shown = status === "reserved" ? "scheduled" : status;
  return (
    <div className="flex max-w-full flex-wrap items-center gap-x-4 gap-y-1 max-sm:contents">
      <div role="group" aria-label="Situação" className={cn(styles.situation, "max-sm:w-full")}>
        {(
          [
            ["unscheduled", "Sem horário"],
            ["scheduled", C.VACCINATION_QUEUE_STATUS_LABELS.scheduled],
            ["open", "Todas"],
          ] as const
        ).map(([key, label]) => (
          <button key={key} type="button" aria-pressed={shown === key} onClick={() => onChange(key)}>
            <span>
              {label}
              {key === "open" && <span className="max-sm:sr-only"> em aberto</span>}
            </span>
            <span className={styles.count}>{count(key)}</span>
          </button>
        ))}
      </div>
      <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={status === "reserved"}
          onChange={(e) => onChange(e.target.checked ? "reserved" : "scheduled")}
          className="size-4 accent-primary"
        />
        Só com lote reservado
        <span className={cn(styles.count, "text-muted-foreground")}>{count("reserved")}</span>
      </label>
    </div>
  );
}

// ---------------------------------------------------------------- sem doses na lista

const WHICH: Record<Status, string> = {
  unscheduled: "sem horário",
  scheduled: "agendada",
  reserved: "com lote reservado",
  open: "em aberto",
};
const WHEN: Record<C.VaccinationQueuePeriod, string> = {
  today: "para hoje",
  previous: "de dias anteriores",
  undated: "sem data",
  next: "para os próximos dias",
  all: "",
  range: "neste intervalo",
};
/** Não haver dose, estar tudo agendado e o filtro não achar nada são respostas diferentes, com saídas diferentes. */
function Nothing({ queue: { meta, fresh, status, period, search, applied, clear } }: { queue: DoseQueue }) {
  const { can } = useCenter();
  const scope = useCenterScope();
  const { update } = useCenterUrl();
  const counts = meta?.counts;
  const narrowed = applied.length > 0;
  // Cada contagem ignora só o seu próprio recorte: "nenhuma" só é certo quando o outro também não corta nada.
  const none = (period === "all" && counts?.status.open === 0) || (status === "open" && counts?.period.all === 0);
  if (!narrowed && none)
    return (
      <>
        <Message
          icon={CircleCheck}
          title="Nenhuma dose em aberto"
          description={`Não há dose vendida esperando aplicação ${scope.network ? "nas suas unidades" : `em ${scope.label}`}.`}
        >
          {can("sales.read") && (
            <Button asChild variant="outline" className="bg-card">
              <Link href="/vendas">
                <ShoppingBag aria-hidden="true" />
                Ir para Vendas
              </Link>
            </Button>
          )}
        </Message>
        <Sources />
      </>
    );
  // O caminho mais curto até as doses que existem, com a mesma busca e os mesmos filtros: outra data, depois outra situação.
  const ways: Way[] = [];
  const way = (n: number | undefined, label: string, go: () => void) => {
    if (n) ways.push({ label: `${label} (${n.toLocaleString("pt-BR")})`, go });
  };
  if (period !== "all")
    way(counts?.period.all, "Ver todas as datas", () => update({ periodo: "all", de: null, ate: null }));
  if (status === "unscheduled")
    way(counts?.status.scheduled, "Ver as agendadas", () => update({ situacao: "scheduled" }));
  else if (status !== "open")
    way(counts?.status.unscheduled, "Ver as sem horário", () => update({ situacao: "unscheduled" }));
  if (!narrowed && status === "unscheduled" && period === "all" && ways.length)
    return (
      <Message
        icon={CircleCheck}
        tone="success"
        title="Tudo com horário marcado"
        description="Nenhuma dose em aberto espera agendamento."
      >
        <Ways ways={ways} />
      </Message>
    );
  return (
    <Message
      icon={SearchX}
      title={["Nenhuma dose", WHICH[status], WHEN[period]].filter(Boolean).join(" ")}
      description={
        search && fresh?.elsewhere.length
          ? "Há doses desta busca em outra unidade, logo abaixo."
          : search
            ? "Confira a escrita do nome, ou procure pelo código da pessoa ou pelo número da venda."
            : narrowed
              ? "Os filtros escolhidos deixaram a lista vazia."
              : ways.length
                ? "Há doses em aberto em outra data ou situação."
                : "Veja as outras datas e situações na lista inicial."
      }
    >
      <Ways ways={ways} />
      {(narrowed || !ways.length) && (
        <Button variant={ways.length ? "outline" : "default"} className={cn(ways.length && "bg-card")} onClick={clear}>
          {narrowed ? "Limpar filtros" : "Voltar à lista inicial"}
        </Button>
      )}
    </Message>
  );
}
interface Way {
  label: string;
  go: () => void;
}
function Ways({ ways }: { ways: readonly Way[] }) {
  return ways.map((w, i) => (
    <Button key={w.label} variant={i ? "outline" : "default"} className={cn(i && "bg-card")} onClick={w.go}>
      {w.label}
    </Button>
  ));
}
function Message({
  icon: Icon,
  tone,
  title,
  description,
  children,
}: {
  icon: LucideIcon;
  tone?: "success";
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className={styles.empty}>
      <span className={styles.mark} data-tone={tone}>
        <Icon className="size-6" aria-hidden="true" />
      </span>
      <div role="status" className="max-w-md space-y-1 text-balance">
        <p className="text-lg leading-6 font-semibold">{title}</p>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">{children}</div>
    </div>
  );
}
/** Como uma dose chega a esta lista: a resposta para quem a vê vazia pela primeira vez. */
function Sources() {
  return (
    <section aria-label="Como uma dose entra nesta lista" className={styles.sources}>
      {(
        [
          [ShoppingBag, "Vacina ou pacote vendido", "Cada dose vendida fica aqui até ser aplicada."],
          [Syringe, "A dose seguinte do pacote", "Depois de uma aplicação, a próxima ganha a data do intervalo."],
          [CalendarX2, "Falta no horário", "Quem não veio volta para cá, com o dia da falta, para marcar de novo."],
        ] as const
      ).map(([Icon, title, text]) => (
        <div key={title} className="flex gap-3">
          <Icon className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold">{title}</h2>
            <p className="text-sm text-muted-foreground">{text}</p>
          </div>
        </div>
      ))}
    </section>
  );
}
