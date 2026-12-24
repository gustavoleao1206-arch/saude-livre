"use client";
import Link from "next/link";
import { type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { cn } from "cn";
import type { RecordAction } from "@/components/ds/record-actions";
import { Button } from "@/components/ui/button";
import { Chip, shortDate, type Tone } from "@/features/finance/workspace/ui";
import { useDoseActions } from "../center/dose-queue";
import { APPOINTMENT_TEXT, doseNumber, hour, originText, PaymentChip, relativeDay, useCenter } from "../center/shared";
import { RowMenu } from "../center/table";
import { zoneOf } from "../center/url";
import { OriginChip, personText } from "./parts";
import styles from "./pending.module.css";

type Dose = C.VaccinationDose;
const quiet = "block text-xs leading-4 text-muted-foreground";

// ---------------------------------------------------------------- os grupos

/** Na ordem em que a fila responde: quem espera, depois as datas, e no fim o que não tem data. */
const GROUPS = {
  waiting: ["Aguardando agora", "warning", "chegaram, ou compraram para aplicar na hora"],
  previous: ["Dias anteriores", "danger", "a data já passou"],
  today: ["Hoje", "warning", null],
  next: ["Próximos dias", "info", null],
  undated: ["Sem data", "neutral", "falta marcar ou definir o dia"],
} as const satisfies Record<string, readonly [string, Tone, string | null]>;
type Group = keyof typeof GROUPS;
const groupOf = (d: Dose, today: string): Group =>
  d.waiting ? "waiting" : !d.day ? "undated" : d.day < today ? "previous" : d.day === today ? "today" : "next";

/**
 * A lista de doses, com um título por grupo. O grupo muda quando a ordem da fila muda: a tela não reordena nada. Num recorte
 * de um dia só, o título repetiria o recorte e não aparece.
 */
export function PendingTable<T extends Dose>({
  doses,
  today,
  grouped,
  origin,
  children,
}: {
  doses: readonly T[];
  today: string;
  /** A consulta junta várias datas. */
  grouped: boolean;
  /** O nome da coluna de origem: quem não vende não vê pagamento. */
  origin: string;
  children: (dose: T) => ReactNode;
}) {
  const groups: { key: Group; items: T[] }[] = [];
  for (const d of doses) {
    const key = groupOf(d, today);
    const last = groups.at(-1);
    if (last?.key === key) last.items.push(d);
    else groups.push({ key, items: [d] });
  }
  const titled = grouped || groups.length > 1;
  return (
    <table role="table" className={styles.list} data-stage="pending">
      <caption className="sr-only">Fila de doses</caption>
      <thead role="rowgroup">
        <tr role="row">
          {(
            [
              ["when", "Quando"],
              ["main", "Paciente"],
              ["vaccine", "Vacina e dose"],
              ["origin", origin],
              ["state", "Situação"],
              ["action", "Próxima ação"],
            ] as const
          ).map(([kind, label]) => (
            <th key={kind} role="columnheader" scope="col" data-cell={kind}>
              {kind === "action" ? <span className="sr-only">{label}</span> : label}
            </th>
          ))}
        </tr>
      </thead>
      {groups.map(({ key, items }, i) => {
        const [title, tone, hint] = GROUPS[key];
        return (
          <tbody key={`${key}-${i}`} role="rowgroup">
            {titled && (
              <tr role="row" className={styles.group}>
                <th role="rowheader" scope="rowgroup">
                  <span aria-hidden="true" className={styles.dot} data-tone={tone} />
                  {title}
                  {hint && <span className="font-normal text-muted-foreground">{hint}</span>}
                </th>
              </tr>
            )}
            {items.map((d) => children(d))}
          </tbody>
        );
      })}
    </table>
  );
}

// ---------------------------------------------------------------- as células

function When({ dose, today }: { dose: Dose; today: string }) {
  const { session } = useCenter();
  if (!dose.day) return <span className="font-medium text-muted-foreground">Sem data</span>;
  const relative = dose.day === today ? null : relativeDay(dose.day, today);
  return (
    <>
      <span className="block font-semibold">
        {dose.day === today ? "Hoje" : shortDate(dose.day)}
        {dose.appointment && `, ${hour(dose.appointment.startsAt, zoneOf(session, dose.unit.id))}`}
      </span>
      {relative && (
        <span
          className={cn(
            "block text-xs leading-4 font-medium",
            dose.day < today && !dose.waiting ? "text-danger" : "text-muted-foreground",
          )}
        >
          {relative}
        </span>
      )}
      {dose.dayBasis && <span className={quiet}>{C.VACCINATION_DAY_BASIS_LABELS[dose.dayBasis]}</span>}
    </>
  );
}

const UNDATED_TONES: Record<C.VaccinationUndatedReason, Tone> = {
  ready: "info",
  after_previous: "neutral",
  review: "warning",
};
/** O que falta, ou em que pé está. O pagamento só entra aqui quando pede atenção; em dia, vai com a venda. */
function State({ dose }: { dose: Dose }) {
  const { appointment, undatedReason } = dose;
  return (
    <span className="flex flex-wrap gap-1">
      {appointment ? (
        <Chip tone={["arrived", "in_service"].includes(appointment.status) ? "warning" : "info"}>
          {APPOINTMENT_TEXT[appointment.status]}
        </Chip>
      ) : dose.waiting ? (
        <Chip tone="warning">Aguardando na sala</Chip>
      ) : dose.overdue ? (
        <Chip tone="danger">Atrasada</Chip>
      ) : undatedReason ? (
        <Chip tone={UNDATED_TONES[undatedReason]}>
          <span className="whitespace-normal">{C.VACCINATION_UNDATED_REASON_LABELS[undatedReason]}</span>
        </Chip>
      ) : (
        <span className="text-xs leading-5 text-muted-foreground">Sem horário</span>
      )}
      {dose.reservedLot && (
        <Chip tone="success">
          <span className="wrap-anywhere whitespace-normal">Lote {dose.reservedLot} reservado</span>
        </Chip>
      )}
      {/* A data prevista já existe por outro motivo, e a do profissional ainda espera a validação dele. */}
      {dose.forecast?.status === "review" && undatedReason !== "review" && (
        <Chip tone="warning">Data esperando validação</Chip>
      )}
      {dose.payment && !SETTLED[dose.payment] && <PaymentChip status={dose.payment} />}
    </span>
  );
}
const SETTLED: Partial<Record<C.SalePaymentStatus, string>> = {
  paid: "Paga",
  partially_refunded: "Paga, com devolução de outra dose",
};
function Origin({ dose }: { dose: Dose }) {
  const balance = dose.packageBalance;
  const sale = [
    `Venda nº ${dose.saleNumber}`,
    dose.payment && SETTLED[dose.payment],
    dose.usableUntil && `usar até ${shortDate(dose.usableUntil)}`,
  ].filter(Boolean);
  return (
    <>
      {dose.origin.kind === "package" && (
        <span className="block text-xs leading-4 wrap-anywhere">
          {originText(dose.origin)}
          {balance && (
            <span className="text-muted-foreground">
              : {balance.applied} de {balance.total} aplicadas
              {balance.cancelled > 0 && `, ${balance.open} em aberto`}
            </span>
          )}
        </span>
      )}
      <span className={quiet}>{sale.join(" · ")}</span>
    </>
  );
}

// ---------------------------------------------------------------- a linha

/** O próximo passo desta dose, entre o que a pessoa já podia fazer. Cheio quando é para agora; só contorno quando não é. */
interface Step {
  label: string;
  now: boolean;
  /** O item do menu que ele substitui. */
  key: string;
  href?: string;
  run?: () => void;
}
export function PendingRow({
  dose,
  today,
  showUnit,
  open,
  onOpen,
  onForecast,
  onChanged,
}: {
  dose: Dose;
  today: string;
  showUnit: boolean;
  open: boolean;
  onOpen: () => void;
  onForecast: () => void;
  onChanged: () => void;
}) {
  const { can } = useCenter();
  const { name, booking, actions, links } = useDoseActions(dose, { onForecast, onChanged });
  const canApply = can("applications.write");
  const link = (key: string) => links.find((l) => l.key === key);
  const due = !dose.block && (dose.waiting || (!!dose.day && dose.day <= today) || dose.undatedReason === "ready");
  const step = ((): Step | null => {
    if (canApply && (dose.waiting || booking))
      return {
        key: "dose",
        label: booking?.status === "in_service" ? "Continuar" : "Conferir dose",
        now: due,
        run: onOpen,
      };
    if (dose.undatedReason === "review" && actions.some((a) => a.key === "forecast"))
      return { key: "forecast", label: "Definir data", now: !dose.block, run: onForecast };
    const schedule = link("agendar");
    if (schedule) return { ...schedule, now: due };
    if (canApply) return { key: "dose", label: "Conferir dose", now: false, run: onOpen };
    const booked = link("agenda");
    return booked ? { ...booked, label: "Ver horário", now: false } : null;
  })();
  const menu: RecordAction[] = [
    ...(canApply ? [{ key: "dose", label: "Conferir dose", onSelect: onOpen }] : []),
    ...actions,
  ].filter((a) => a.key !== step?.key);
  const record = link("cadastro");
  const what = `${dose.vaccine.name}, ${name}`;
  const button = {
    size: "sm",
    variant: step?.now ? "default" : "outline",
    className: cn("h-9 px-3", !step?.now && "bg-card"),
    "aria-label": `${step?.label}: ${what}`,
  } as const;
  return (
    <tr role="row" data-dose data-open={open || undefined}>
      <td role="cell" data-cell="when">
        <When dose={dose} today={today} />
      </td>
      <td role="cell" data-cell="main">
        <span className="block text-[0.9375rem] font-semibold">
          {record ? (
            <Link href={record.href} prefetch={false} className={styles.open}>
              {name}
            </Link>
          ) : (
            name
          )}
        </span>
        {dose.patient && <span className={cn(quiet, "mt-0.5")}>{personText(dose.patient, today)}</span>}
        {showUnit && <span className={cn(quiet, "font-medium text-foreground")}>{dose.unit.name}</span>}
      </td>
      <td role="cell" data-cell="vaccine">
        <span className="block font-medium">
          {canApply ? (
            <button type="button" onClick={onOpen} aria-label={`Abrir a dose: ${what}`} className={styles.open}>
              {dose.vaccine.name}
            </button>
          ) : (
            dose.vaccine.name
          )}
        </span>
        <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          {doseNumber(dose.number, dose.count)}
          <OriginChip origin={dose.originKind ?? (dose.origin.kind === "package" ? "package" : "private")} />
        </span>
      </td>
      <td role="cell" data-cell="origin">
        <Origin dose={dose} />
      </td>
      <td role="cell" data-cell="state">
        <State dose={dose} />
      </td>
      <td role="cell" data-cell="action">
        <div className={styles.actions}>
          {step?.href ? (
            <Button asChild {...button}>
              <Link href={step.href}>{step.label}</Link>
            </Button>
          ) : step ? (
            <Button {...button} onClick={step.run}>
              {step.label}
            </Button>
          ) : null}
          <RowMenu compact label={what} actions={menu} links={links.filter((l) => l.key !== step?.key)} />
        </div>
      </td>
      {dose.block && (
        <td role="cell" data-cell="note">
          <p className="mt-1.5 flex gap-2 rounded-lg bg-danger-soft px-3 py-2 text-xs leading-4">
            <TriangleAlert className="size-4 shrink-0 text-danger" aria-hidden="true" />
            <span>
              <span className="font-semibold text-danger">{C.VACCINATION_BLOCKS[dose.block].title}.</span>{" "}
              {C.VACCINATION_BLOCKS[dose.block].how}
            </span>
          </p>
        </td>
      )}
    </tr>
  );
}

/** O esqueleto tem a forma da lista: nada pula quando as doses chegam. */
export function PendingLoading() {
  const bar = "block rounded-md bg-muted animate-pulse motion-reduce:animate-none";
  return (
    <div role="status">
      <span className="sr-only">Carregando…</span>
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} aria-hidden="true" className="flex items-center gap-4 border-b px-4 py-4 last:border-b-0">
          <span className={cn(bar, "h-4 w-20 shrink-0")} />
          <span className="flex-1 space-y-2">
            <span className={cn(bar, "h-4 w-3/5")} />
            <span className={cn(bar, "h-3 w-2/5")} />
          </span>
          <span className="hidden flex-1 space-y-2 @2xl:block">
            <span className={cn(bar, "h-4 w-1/2")} />
            <span className={cn(bar, "h-3 w-4/5")} />
          </span>
          <span className={cn(bar, "h-9 w-24 shrink-0")} />
        </div>
      ))}
    </div>
  );
}
