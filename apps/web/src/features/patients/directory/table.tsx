"use client";
import { useId, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, MoreHorizontal } from "lucide-react";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { StatusBadge } from "@/components/ds/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatDate } from "@/lib/format";
import { useSession } from "@/lib/session/session-provider";
import { ageLabel, unitToday } from "../shared";
import styles from "./table.module.css";

/** Uma linha da lista. Nos últimos abertos não vêm o texto das pendências nem o responsável. */
export type Row = Omit<C.PatientDirectoryItem, "pendingIssues" | "guardianMatch"> & {
  pendingIssues?: C.PatientPendingIssue[];
  guardianMatch?: C.PatientGuardianMatch | null;
};

/** As pendências do cadastro em poucas palavras, para caber na linha. O texto completo é o da ficha. */
const SHORT_ISSUE: Record<C.PatientPendingIssueCode, string> = {
  cpf_missing: "Sem CPF nem documento",
  cpf_pending_minor: "Menor ainda sem CPF",
  phone_missing: "Sem telefone",
  birth_date_missing: "Sem data de nascimento",
  sex_missing: "Sexo não informado",
  legal_guardian_missing: "Sem responsável legal",
};

const COLUMNS = ["Paciente", "Nascimento", "CPF", "Situação", "Pendências"] as const;
const BIRTH_COLUMN = "pacientes-nascimento";

export function PatientTable({
  rows,
  caption,
  showUnit,
  waiting,
  onOpen,
  onInactivate,
}: {
  rows: readonly Row[];
  caption: string;
  /** A unidade do cadastro só aparece quando a lista mistura unidades. */
  showUnit: boolean;
  /** Linhas da busca anterior, enquanto a nova não chega: apagadas e sem ação. */
  waiting: boolean;
  /** A pessoa saiu da lista por esta linha. */
  onOpen: (id: string) => void;
  onInactivate: (row: Row) => void;
}) {
  const session = useSession();
  const today = unitToday(session);
  return (
    <table
      role="table"
      className={styles.table}
      aria-busy={waiting}
      data-waiting={waiting || undefined}
      inert={waiting}
    >
      <caption className="sr-only">{caption}</caption>
      <thead role="rowgroup">
        <tr role="row">
          {COLUMNS.map((label) => (
            <th
              role="columnheader"
              scope="col"
              key={label}
              data-cell={label}
              id={label === "Nascimento" ? BIRTH_COLUMN : undefined}
            >
              {label}
            </th>
          ))}
          <th role="columnheader" scope="col" data-cell="menu">
            <span className="sr-only">Mais ações</span>
          </th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map((row) => (
          <PatientRow
            key={row.id}
            row={row}
            today={today}
            showUnit={showUnit}
            onOpen={() => onOpen(row.id)}
            onInactivate={() => onInactivate(row)}
          />
        ))}
      </tbody>
    </table>
  );
}

function PatientRow({
  row,
  today,
  showUnit,
  onOpen,
  onInactivate,
}: {
  row: Row;
  today: string;
  showUnit: boolean;
  onOpen: () => void;
  onInactivate: () => void;
}) {
  const id = useId();
  const cpf = row.cpfHint ? `CPF ${row.cpfHint}` : "Sem CPF";
  const birth = row.birthDate ? formatDate(row.birthDate) : "Não informado";
  return (
    <tr role="row" data-patient={row.id}>
      <td role="cell" data-cell="Paciente">
        <Link
          href={`/pacientes/${row.id}`}
          // Homônimos: quem ouve a tela sabe pelo nascimento qual dos dois é.
          aria-describedby={`${BIRTH_COLUMN} ${id}`}
          className={styles.name}
          onClick={onOpen}
        >
          {row.displayName}
        </Link>
        <p className={styles.secondary}>
          <span className={styles.cpfLine}>
            {cpf}
            {(showUnit && row.registeredUnitName) || !row.isPatient ? " · " : ""}
          </span>
          {[showUnit && row.registeredUnitName, !row.isPatient && "Responsável / pagador"].filter(Boolean).join(" · ")}
        </p>
        {row.guardianMatch && (
          <p className={cn(styles.secondary, "text-foreground")}>
            {row.guardianMatch.source === "guardian" ? (
              <>
                Encontrado pelo responsável: <strong className="font-medium">{row.guardianMatch.displayName}</strong> (
                {C.GUARDIAN_RELATIONSHIP_LABELS[row.guardianMatch.relationship].toLowerCase()})
              </>
            ) : (
              <>
                Mãe escrita na ficha: <strong className="font-medium">{row.guardianMatch.displayName}</strong>
              </>
            )}
          </p>
        )}
      </td>
      <td role="cell" data-cell="Nascimento" id={id}>
        <span className="tabular-nums">{birth}</span>
        {row.age !== null && <span className={styles.age}>{ageLabel(row, today)}</span>}
      </td>
      <td role="cell" data-cell="CPF" className="tabular-nums">
        {row.cpfHint ?? <span className="text-muted-foreground">Sem CPF</span>}
      </td>
      <td role="cell" data-cell="Situação">
        {row.status === "active" ? (
          <StatusBadge status="Ativo" />
        ) : (
          <Badge variant="secondary" className="bg-muted text-muted-foreground">
            Inativo
          </Badge>
        )}
      </td>
      <td role="cell" data-cell="Pendências">
        <PendingSummary row={row} />
      </td>
      <td role="cell" data-cell="menu">
        <RowMenu row={row} birth={birth} onOpen={onOpen} onInactivate={onInactivate} />
      </td>
    </tr>
  );
}

/** Só o que o cadastro já sabe. "Não informado" é quando a conferência não foi feita, e não quando está tudo certo. */
function PendingSummary({ row }: { row: Row }) {
  const issues = row.pendingIssues;
  if (!row.hasPendingIssues)
    return (
      <span className="text-[13px] text-muted-foreground">
        {row.pendingIssuesChecked ? "Sem pendências" : "Não informado"}
      </span>
    );
  if (!issues?.length || issues.length === 1)
    return <span className={styles.issue}>{issues?.length ? SHORT_ISSUE[issues[0]!.code] : "Com pendências"}</span>;
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`${issues.length} pendências de ${row.displayName}: ver quais`}
        className={cn(styles.issue, styles.issueButton)}
      >
        {issues.length} pendências
        <ChevronDown aria-hidden="true" className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Pendências do cadastro" className="w-72 motion-reduce:animate-none">
        <p className="font-semibold">Pendências do cadastro</p>
        <ul className="list-disc space-y-1 pl-4">
          {issues.map((issue) => (
            <li key={issue.code}>{issue.label}</li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function RowMenu({
  row,
  birth,
  onOpen,
  onInactivate,
}: {
  row: Row;
  birth: string;
  onOpen: () => void;
  onInactivate: () => void;
}) {
  const router = useRouter();
  const { permissions } = useSession();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const next = useRef<(() => void) | null>(null);
  const go = (href: string) => () => {
    onOpen();
    router.push(href);
  };
  const reason = !permissions.includes("patients.write")
    ? "Sem permissão para alterar cadastros."
    : row.status !== "active"
      ? "Este cadastro está inativo. Reative na ficha antes de alterar."
      : null;
  const items = [
    { label: "Abrir ficha", run: go(`/pacientes/${row.id}`) },
    { label: "Alterar cadastro", run: go(`/pacientes/${row.id}/editar`), reason },
    { label: "Inativar cadastro", run: onInactivate, reason, danger: true },
  ];
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          variant="ghost"
          size="icon"
          aria-label={`Mais ações: ${row.displayName}, nascimento ${birth}`}
          className="text-muted-foreground"
        >
          <MoreHorizontal aria-hidden="true" className="size-5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-64 max-w-[calc(100vw-2rem)] motion-reduce:animate-none"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
          const run = next.current;
          next.current = null;
          run?.();
        }}
      >
        {items.map((item) => (
          <DropdownMenuItem
            key={item.label}
            variant={item.danger ? "destructive" : "default"}
            aria-disabled={!!item.reason}
            aria-describedby={item.reason ? id : undefined}
            className="min-h-11 px-3 aria-disabled:text-muted-foreground"
            onSelect={(event) => {
              if (item.reason) event.preventDefault();
              else next.current = item.run;
            }}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
        {reason && (
          <p id={id} className="px-3 py-2 text-[13px] text-muted-foreground">
            {reason}
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
