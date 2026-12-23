"use client";
import { useRef, type MouseEvent } from "react";
import Link from "next/link";
import { EllipsisVertical } from "lucide-react";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Cell, Chip, DataTable, Row } from "@/features/finance/workspace/ui";
import { formatDateTimeIn } from "@/lib/format";
import { useSession } from "@/lib/session/session-provider";
import type { Act } from "../actions";
import { rememberSends } from "../return";
import { ACTION_LABELS, deadline, fixHref, fixLabel, SETTINGS_PATH, STATE_TONES } from "../view";
import { clock, EXPLAINED, openLabel } from "./model";
import styles from "./queue.module.css";

type Item = C.OfficialRecordApplicationItem & { id: string };
const openerId = (id: string) => `envio-${id}`;
/** Quem abre o painel é sempre o botão da linha: ao fechar, o foco volta para ele e a rolagem fica onde estava. */
export function focusOpener(id: string) {
  document.getElementById(openerId(id))?.focus({ preventScroll: true });
}

export interface Selection {
  ids: readonly string[];
  full: boolean;
  toggle: (id: string, on: boolean) => void;
}

/** A fila na ordem do servidor: atrasadas, o que exige ação e os prazos mais próximos primeiro. */
export function QueueTable({
  items,
  now,
  origin,
  opened,
  selection,
  act,
  onOpen,
}: {
  items: readonly Item[];
  now: Date;
  /** Com todas as unidades juntas, cada linha diz onde a dose foi aplicada. */
  origin: boolean;
  opened: string | null;
  /** Só existe quando há dose anterior ao início do envio para marcar. */
  selection: Selection | null;
  act: Act;
  onOpen: (id: string) => void;
}) {
  const open = (id: string) => {
    focusOpener(id);
    onOpen(id);
  };
  /** O clique em qualquer ponto da linha abre o painel; os controles dela continuam com a própria função. */
  const openRow = (id: string) => (event: MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest("a, button, input, label, [role=menu]")) return;
    if (window.getSelection()?.toString()) return;
    open(id);
  };
  return (
    <div className={styles.queue}>
      <DataTable
        caption="Fila de aplicações do envio ao DATASUS"
        columns={[
          ...(selection ? [{ label: "Selecionar", kind: "check" as const }] : []),
          { label: origin ? "Aplicação e origem" : "Aplicação", kind: "date" },
          { label: "Paciente", kind: "main" },
          { label: "Vacina e dose", kind: "aux" },
          { label: "Situação", kind: "aux" },
          { label: "Prazo ou tentativa", kind: "aux" },
          { label: "Ação", kind: "action" },
        ]}
      >
        {items.map((i) => (
          <Row
            key={i.id}
            data-open={opened === i.id}
            data-selected={selection?.ids.includes(i.id) ?? false}
            className="cursor-pointer"
            onClick={openRow(i.id)}
          >
            {selection && (
              <Cell kind="check">
                {i.state === "before_start" && (
                  <Checkbox
                    className="size-5"
                    aria-label={`Selecionar a dose de ${i.patient.name}, ${formatDateTimeIn(i.appliedAt, i.timezone)}`}
                    checked={selection.ids.includes(i.id)}
                    disabled={!selection.ids.includes(i.id) && selection.full}
                    onCheckedChange={(v) => selection.toggle(i.id, v === true)}
                  />
                )}
              </Cell>
            )}
            <Cell kind="date" label="Aplicada em">
              <span className="whitespace-normal">{formatDateTimeIn(i.appliedAt, i.timezone)}</span>
              {origin && <span className="block whitespace-normal text-muted-foreground">{i.unit.name}</span>}
            </Cell>
            <Cell kind="main">
              <span className="font-medium">{i.patient.name}</span>
              <span className="block whitespace-nowrap text-muted-foreground">
                {i.patient.document ?? "Sem CPF e sem CNS"}
              </span>
            </Cell>
            <Cell kind="aux">
              {i.vaccine.name}
              <span className="block text-muted-foreground">{C.APPLICATION_DOSE_LABELS[i.dose]}</span>
            </Cell>
            <Cell kind="aux">
              <span className={styles.state}>
                <Chip tone={STATE_TONES[i.state]}>{C.OFFICIAL_RECORD_STATE_LABELS[i.state]}</Chip>
              </span>
              {(i.deadlineAt || i.nextAttemptAt) && (
                <span className={styles.stacked}>
                  <When item={i} now={now} />
                </span>
              )}
            </Cell>
            <Cell kind="aux">
              <When item={i} now={now} />
            </Cell>
            <Cell kind="action">
              <span className="inline-flex items-center justify-end gap-1">
                <Button
                  id={openerId(i.id)}
                  size="sm"
                  variant="outline"
                  className="text-sm"
                  aria-label={`${openLabel(i)}: ${i.patient.name}, ${i.vaccine.name}`}
                  onClick={() => onOpen(i.id)}
                >
                  {openLabel(i)}
                </Button>
                <RowMenu item={i} act={act} />
              </span>
            </Cell>
          </Row>
        ))}
      </DataTable>
    </div>
  );
}

/** O prazo que o sistema calculou e a próxima tentativa que ele marcou. Sem nenhum dos dois, um traço. */
function When({ item, now }: { item: Item; now: Date }) {
  const limit = deadline(item, now);
  const next = item.nextAttemptAt;
  if (!limit && !next)
    return (
      <span className="text-muted-foreground">
        <span aria-hidden="true">—</span>
        <span className="sr-only">Sem prazo correndo</span>
      </span>
    );
  return (
    <>
      {limit && (
        <span
          title={limit.at}
          className={cn(
            "block",
            limit.tone === "danger" && "font-semibold text-danger",
            limit.tone === "warning" && "font-semibold text-warning",
          )}
        >
          {limit.text}
        </span>
      )}
      {next && (
        <span className="block text-muted-foreground" title={formatDateTimeIn(next, item.timezone)}>
          Próxima tentativa: {clock(next, item.timezone)}
        </span>
      )}
    </>
  );
}

/**
 * As ações secundárias, as mesmas que o servidor já permite a esta pessoa nesta dose. As simples vão direto, uma vez só; as
 * que mudam o registro oficial abrem o painel, com motivo e confirmação.
 */
function RowMenu({ item, act }: { item: Item; act: Act }) {
  const session = useSession();
  const after = useRef<(() => void) | null>(null);
  const { action } = item;
  const href =
    action === "fix"
      ? fixHref(session, item, item.issue)
      : action === "open_settings" && item.unit.id === session.activeUnitId
        ? SETTINGS_PATH
        : null;
  const direct = action && action !== "fix" && action !== "open_settings" ? action : null;
  const record = session.permissions.includes("patients.read") || session.networkPermissions.includes("patients.read");
  if (!href && !direct && !record) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label={`Mais ações: ${item.patient.name}, ${item.vaccine.name}`}
          aria-busy={act.busy(item) || undefined}
        >
          <EllipsisVertical aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-60"
        onCloseAutoFocus={(event) => {
          const run = after.current;
          after.current = null;
          if (!run) return;
          event.preventDefault();
          focusOpener(item.id);
          run();
        }}
      >
        {href && (
          <DropdownMenuItem asChild className="min-h-9">
            <Link href={href} onClick={rememberSends}>
              {action === "fix" ? fixLabel(item.issue?.target) : "Abrir a configuração da matriz"}
            </Link>
          </DropdownMenuItem>
        )}
        {direct && (
          <DropdownMenuItem
            className="min-h-9"
            disabled={act.busy(item)}
            onSelect={() => {
              if (direct === "retry" || direct === "check") void act.start(item, direct);
              else after.current = () => void act.start(item, direct);
            }}
          >
            {ACTION_LABELS[direct]}
          </DropdownMenuItem>
        )}
        {record && (
          <DropdownMenuItem asChild className="min-h-9">
            <Link href={`/pacientes/${item.patient.personId}`} onClick={rememberSends}>
              Abrir a ficha do paciente
            </Link>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** O alto do painel: o que está acontecendo, o próximo passo e, só com aceite de produção, o identificador da RNDS. */
export function Explained({ detail, activeUnitId }: { detail: C.OfficialRecordDetail; activeUnitId: string }) {
  const { item, versions } = detail;
  const { what, next } = EXPLAINED[item.state];
  const official = versions.find((v) => v.environment === "production" && v.status === "current");
  return (
    <div className="space-y-2 text-sm">
      <p>{what}</p>
      <p>
        <strong className="font-semibold">Próximo passo:</strong> {next}
      </p>
      {official && (
        <p>
          <strong className="font-semibold">Identificador na RNDS:</strong>{" "}
          <span className="font-mono break-all">{official.externalId}</span>, aceito em{" "}
          {formatDateTimeIn(official.confirmedAt, item.timezone)}
        </p>
      )}
      {item.unit.id !== activeUnitId && (
        <p className="text-muted-foreground">
          Dose aplicada em {item.unit.name}. O registro segue com o CNES, o profissional e o lote de lá.
        </p>
      )}
    </div>
  );
}
