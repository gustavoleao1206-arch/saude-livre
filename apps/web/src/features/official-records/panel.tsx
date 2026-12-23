"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Chip, Details, Drawer, Facts, Problem, RowsLoading, shortDate } from "@/features/finance/workspace/ui";
import { useLoad } from "@/features/purchases/shared";
import { formatDateTimeIn } from "@/lib/format";
import { useSession } from "@/lib/session/session-provider";
import type { Act } from "./actions";
import type { OfficialRecordsData } from "./data";
import { ContextDialog, DecisionDialog } from "./dialogs";
import { rememberSends } from "./return";
import {
  ACTION_LABELS,
  deadline,
  ENVIRONMENT_NAMES,
  fixHref,
  fixLabel,
  SETTINGS_PATH,
  STATE_TONES,
  WHO_FIXES,
  type Decision,
} from "./view";

type Open = Decision | "context" | null;
const OPENS: Partial<Record<C.OfficialRecordAction, Exclude<Open, null>>> = {
  complete_context: "context",
  decide_exclusion: "exclusion",
  keep_record: "keep",
  mark_external: "external",
  release: "release",
  replace: "replace",
};
const DONE: Record<Exclude<Open, null>, string> = {
  context: "Atendimento completado. O envio continua sozinho.",
  exclusion: "Decisão registrada.",
  keep: "Registro mantido como está na RNDS.",
  external: "Dose marcada como já registrada.",
  release: "Dose liberada para envio.",
  replace: "Retificação na fila de envio.",
};

/** Tudo sobre o envio de uma dose, ao lado da lista: o que fazer em cima, a sequência e os identificadores embaixo. */
export function SendPanel({
  id,
  data,
  act,
  revision,
  onClose,
  onChange,
  onOpen,
  explain,
}: {
  id: string;
  data: OfficialRecordsData;
  act: Act;
  /** Muda quando algum envio da lista mudou: o painel aberto acompanha. */
  revision?: string | null;
  onClose: () => void;
  onChange: () => void;
  /** Abre outra dose no mesmo painel. */
  onOpen: (id: string) => void;
  /** (ADR-0075) O texto que a tela da matriz põe logo abaixo da situação. As outras telas não passam nada. */
  explain?: (detail: C.OfficialRecordDetail) => ReactNode;
}) {
  const state = useLoad(useCallback(() => data.detail(id), [data, id]));
  const { reload } = state;
  const seen = useRef(revision);
  useEffect(() => {
    if (seen.current && revision && seen.current !== revision) reload();
    seen.current = revision;
  }, [revision, reload]);
  const detail = state.data;
  return (
    <Drawer
      title={detail ? detail.item.patient.name : "Envio da dose"}
      description={
        detail
          ? `${detail.item.vaccine.name} · ${C.APPLICATION_DOSE_LABELS[detail.item.dose]} · lote ${detail.item.lotNumber}`
          : "Carregando o envio…"
      }
      onClose={onClose}
    >
      <Problem state={state} />
      {!detail && !state.error && <RowsLoading rows={3} />}
      {detail && (
        <Content
          detail={detail}
          data={data}
          act={act}
          onChange={() => {
            reload();
            onChange();
          }}
          onOpen={onOpen}
          explain={explain}
        />
      )}
    </Drawer>
  );
}

function Content({
  detail,
  data,
  act,
  onChange,
  onOpen,
  explain,
}: {
  detail: C.OfficialRecordDetail;
  data: OfficialRecordsData;
  act: Act;
  onChange: () => void;
  onOpen: (id: string) => void;
  explain?: (detail: C.OfficialRecordDetail) => ReactNode;
}) {
  const session = useSession();
  const { item, actions, issues, previousApplicationId: previous, correctedById: corrected } = detail;
  const wanted = act.wanted?.id === item.applicationId ? act.wanted.action : null;
  const [open, setOpen] = useState<Open>(wanted && actions.includes(wanted) ? (OPENS[wanted] ?? null) : null);
  const limit = deadline(item, new Date());
  const close = () => {
    act.reset();
    setOpen(null);
  };
  const done = (what: Exclude<Open, null>) => {
    close();
    toast.success(DONE[what]);
    onChange();
  };
  const fixed = new Set<string>();
  const buttons = actions.filter((a) => a !== "fix" && a !== "open_settings");
  const when = (iso: string) => formatDateTimeIn(iso, item.timezone);
  return (
    <>
      <div className="space-y-3 rounded-xl border bg-muted/40 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Chip tone={STATE_TONES[item.state]}>{C.OFFICIAL_RECORD_STATE_LABELS[item.state]}</Chip>
          {limit && (
            <p
              className={cn(
                "text-sm",
                limit.tone === "danger" && "font-semibold text-danger",
                limit.tone === "warning" && "font-semibold text-warning",
              )}
            >
              {limit.text}
              {limit.tone !== "neutral" && <span className="font-normal text-muted-foreground"> · até {limit.at}</span>}
            </p>
          )}
        </div>
        {explain?.(detail)}
        {issues.length > 0 && (
          <ul className="space-y-3 text-sm">
            {issues.map((issue) => {
              const href = fixHref(session, item, issue);
              // Dois motivos podem levar ao mesmo cadastro: um botão só.
              const first = !!href && !fixed.has(href);
              if (href) fixed.add(href);
              const context = issue.target === "context" && detail.canCompleteContext;
              return (
                <li key={issue.code} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <span className="min-w-0 flex-1 basis-60">
                    {issue.message}
                    {!href && !context && issue.target && (
                      <span className="block text-muted-foreground">{WHO_FIXES[issue.target]}</span>
                    )}
                  </span>
                  {first && (
                    <Button size="sm" asChild>
                      <Link href={href} onClick={rememberSends}>
                        {fixLabel(issue.target)}
                      </Link>
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {item.state === "waiting_channel" && (
          <p className="text-sm">
            {C.OFFICIAL_RECORD_CHANNEL_MESSAGES[detail.channel].message}{" "}
            {actions.includes("open_settings") && (
              <Link href={SETTINGS_PATH} onClick={rememberSends} className="font-medium text-link underline">
                Abrir configuração
              </Link>
            )}
          </p>
        )}
        {item.nextAttemptAt && (
          <p className="text-sm">
            Próxima tentativa automática: <strong className="font-semibold">{when(item.nextAttemptAt)}</strong>
          </p>
        )}
        {(buttons.length > 0 || previous || corrected) && (
          <div className="flex flex-wrap gap-2">
            {previous && (
              <Button size="sm" onClick={() => onOpen(previous)}>
                Abrir o registro anterior
              </Button>
            )}
            {corrected && (
              <Button size="sm" variant="outline" onClick={() => onOpen(corrected)}>
                Abrir o registro corrigido
              </Button>
            )}
            {buttons.map((action, i) => {
              const dialog = OPENS[action];
              return (
                <Button
                  key={action}
                  size="sm"
                  // A principal é a que resolve a pendência; retificar e "já foi registrada" são exceções.
                  variant={i === 0 && action === item.action ? "default" : "outline"}
                  loading={!dialog && act.busy(item)}
                  onClick={() =>
                    dialog ? setOpen(dialog) : void act.start(item, action).then((changed) => changed && onChange())
                  }
                >
                  {ACTION_LABELS[action as Exclude<C.OfficialRecordAction, "fix">]}
                </Button>
              );
            })}
          </div>
        )}
      </div>

      <section aria-labelledby="sequencia" className="space-y-3">
        <h3 id="sequencia" className="text-sm font-semibold">
          O que aconteceu
        </h3>
        <ol className="space-y-0">
          {detail.events.map((e, i) => (
            <li key={`${e.at}-${i}`} className="relative flex gap-3 pb-4 text-sm last:pb-0">
              {i < detail.events.length - 1 && (
                <span aria-hidden="true" className="absolute top-4 bottom-0 left-[5px] w-px bg-border" />
              )}
              <span
                aria-hidden="true"
                className={cn(
                  "mt-1.5 size-[11px] shrink-0 rounded-full border-2 border-card",
                  DOTS[e.kind] ?? "bg-border",
                )}
              />
              <div className="min-w-0">
                <p className="font-medium">{e.title}</p>
                {e.detail && <p className="break-words text-muted-foreground">{e.detail}</p>}
                <p className="text-xs text-muted-foreground">
                  {when(e.at)}
                  {e.actor && ` · ${e.actor}`}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <Facts
        items={[
          ["Paciente", item.patient.document ?? "Sem CPF e sem CNS"],
          ["Unidade da aplicação", item.unit.name],
          ["Aplicada em", when(item.appliedAt)],
          ["Registrada no CRM em", when(detail.recordedAt)],
          ["Quem aplicou", item.vaccinator.name],
          ["Via e local", `${C.VACCINE_ROUTE_LABELS[detail.route]} · ${C.APPLICATION_SITE_LABELS[detail.site]}`],
          ["Lote e validade", `${item.lotNumber} · ${shortDate(detail.lotExpiresOn)}`],
          ["Fabricante", detail.manufacturer],
        ]}
      />
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <Link
          className="font-medium text-link underline"
          href={`/pacientes/${item.patient.personId}`}
          onClick={rememberSends}
        >
          Abrir a ficha do paciente
        </Link>
      </p>

      <Details
        title="Identificadores e versões"
        aside={detail.versions.length > 1 ? `${detail.versions.length} versões` : undefined}
      >
        <Facts
          items={[
            ["No CRM", <Code key="l">{detail.localId}</Code>],
            ["Na RNDS", detail.externalId ? <Code key="e">{detail.externalId}</Code> : "Ainda não há"],
            ["Ambiente", detail.environment ? ENVIRONMENT_NAMES[detail.environment] : "Não liberado"],
            [
              "Tentativas",
              detail.lastAttemptAt
                ? `${detail.attempts}, a última em ${when(detail.lastAttemptAt)}`
                : `${detail.attempts}`,
            ],
          ]}
        />
        {detail.versions.length > 0 && (
          <ul className="divide-y rounded-lg border text-sm">
            {detail.versions.map((v) => (
              <li key={v.number} className="space-y-0.5 px-3 py-2">
                <p className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">Versão {v.number}</span>
                  <Chip tone={v.status === "current" ? "success" : "neutral"}>{VERSION[v.status]}</Chip>
                </p>
                <p className="text-xs text-muted-foreground">
                  {when(v.confirmedAt)} · {ENVIRONMENT_NAMES[v.environment]}
                </p>
                <Code>{v.externalId}</Code>
                {v.reason && <p>Motivo: {v.reason}</p>}
              </li>
            ))}
          </ul>
        )}
      </Details>

      {open === "context" && <ContextDialog detail={detail} onClose={close} onDone={() => done("context")} />}
      {open && open !== "context" && (
        <DecisionDialog decision={open} detail={detail} data={data} onClose={close} onDone={() => done(open)} />
      )}
    </>
  );
}
const Code = ({ children }: { children: string }) => <span className="font-mono text-xs break-all">{children}</span>;
const VERSION: Record<C.OfficialRecordVersion["status"], string> = {
  current: "Vale hoje",
  replaced: "Substituída",
  excluded: "Excluída",
};
const DOTS: Partial<Record<C.OfficialRecordEvent["kind"], string>> = {
  applied: "bg-primary",
  confirmed: "bg-success",
  rejected: "bg-danger",
  blocked: "bg-danger",
  postponed: "bg-warning",
  uncertain: "bg-warning",
  reversed: "bg-warning",
  decision: "bg-info",
  resumed: "bg-info",
  unchanged: "bg-info",
};
