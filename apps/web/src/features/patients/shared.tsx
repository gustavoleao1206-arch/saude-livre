"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import type * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { createPatientsData } from "./data";
import { usePatientsHref } from "./directory/rollout";
import { ProblemError, problemMessage, problemRetryAt, problemFieldErrors } from "@/lib/api/problem";
import { EmptyState } from "@/components/ds/empty-state";
import { ErrorState } from "@/components/ds/error-state";
import { PageHeader } from "@/components/ds/page-header";
import { StatusBadge } from "@/components/ds/status-badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

export const selectClass =
  "h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60";
export const dateLabel = (date: string | null) =>
  date ? new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`)) : "Não informado";
export function ageLabel(person: Pick<C.PatientListItem, "age" | "birthDate">, today: string) {
  if (person.age === null) return "Idade não informada";
  if (person.age > 0 || !person.birthDate) return `${person.age} ${person.age === 1 ? "ano" : "anos"}`;
  const [year, month, day] = today.split("-").map(Number);
  const [birthYear, birthMonth, birthDay] = person.birthDate.split("-").map(Number);
  const months = Math.max(0, (year! - birthYear!) * 12 + month! - birthMonth! - Number(day! < birthDay!));
  return `${months} ${months === 1 ? "mês" : "meses"}`;
}
export function PendingIssues({ issues }: { issues: C.PatientPendingIssue[] }) {
  if (!issues.length) return null;
  return (
    <section aria-label="Pendências" className="rounded-xl border border-warning/40 bg-warning-soft p-4 text-warning">
      <h2 className="font-semibold">Pendências do cadastro</h2>
      <ul className="mt-2 list-inside list-disc text-sm">
        {issues.map((i) => (
          <li key={i.code}>{i.label}</li>
        ))}
      </ul>
    </section>
  );
}
export function unitToday(session: C.SessionContext) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: session.units.find((u) => u.id === session.activeUnitId)!.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
export function usePatients() {
  const session = useSession();
  return useMemo(() => createPatientsData(session), [session]);
}
export function NoAccess() {
  return (
    <EmptyState
      title="Você não tem acesso a esta área"
      description="Seu papel não permite acessar esta área. Procure o administrador da rede."
    />
  );
}
export function PatientPage({
  title,
  permission = "patients.read",
  children,
  actions,
}: {
  title: string;
  permission?: C.PermissionCode;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const session = useSession();
  const allowed = session.permissions.includes(permission);
  const list = usePatientsHref();
  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title={title}
        description="Cadastro único de pessoas da rede"
        breadcrumb={[{ label: "Pacientes", href: list }, { label: title }]}
        actions={allowed ? actions : undefined}
      />
      {allowed ? (
        <div key={`${session.user.id}:${session.activeUnitId}:${session.permissions.join()}`}>{children}</div>
      ) : (
        <NoAccess />
      )}
    </div>
  );
}
export function errorLabel(error: unknown) {
  if (error instanceof ProblemError && error.code === "patient.usage_limit_reached") {
    const at = problemRetryAt(error);
    return `${problemMessage(error)}${at ? ` Liberação em ${new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(Math.ceil(at.getTime() / 60000) * 60000))}.` : ""}`;
  }
  if (error instanceof ProblemError) {
    const root = error.problem.errors?.find((issue) => !issue.path);
    if (root) return root.message;
  }
  return problemMessage(error);
}
export function patientFieldErrors(error: unknown) {
  return problemFieldErrors(error)
    .filter(
      (issue) =>
        !(error instanceof ProblemError && error.code === "resource.version_conflict" && issue.path === "version"),
    )
    .map((issue) => ({ ...issue, path: issue.path || "root" }));
}
export function duplicateCheckInput(input: C.PatientDuplicateCheckRequest): C.PatientDuplicateCheckRequest {
  const { fullName, socialName, birthDate, motherName, cpf, cns, foreignDocument, excludeId } = input;
  return { fullName, socialName, birthDate, motherName, cpf, cns, foreignDocument, excludeId };
}
export function PatientError({
  error,
  reload,
  forbiddenMessage,
}: {
  error: unknown;
  reload?: () => void;
  forbiddenMessage?: string;
}) {
  if (!error) return null;
  if (error instanceof ProblemError && error.code === "access.forbidden")
    return forbiddenMessage ? (
      <p role="alert" className="text-sm text-danger">
        {forbiddenMessage}
      </p>
    ) : (
      <NoAccess />
    );
  return (
    <div role="alert" className="space-y-3 rounded-lg border border-danger/40 bg-danger-soft p-4 text-sm text-danger">
      <p>
        {error instanceof ProblemError && error.code === "resource.version_conflict"
          ? "Este cadastro foi alterado por outra pessoa"
          : errorLabel(error)}
      </p>
      {error instanceof ProblemError && error.problem.existingId && (
        <Link className="font-medium underline" href={`/pacientes/${error.problem.existingId}`}>
          Abrir o cadastro existente
        </Link>
      )}
      {reload && (
        <Button variant="outline" onClick={reload}>
          Recarregar
        </Button>
      )}
    </div>
  );
}
export function usePatient(id: string) {
  const api = usePatients();
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    data?: C.Patient;
    error?: unknown;
    api?: typeof api;
    id?: string;
    revision?: number;
  }>({});
  useEffect(() => {
    let live = true;
    api.get(id).then(
      (data) => {
        if (live) setResult({ data, api, id, revision });
      },
      (error) => {
        if (live) setResult({ error, api, id, revision });
      },
    );
    return () => {
      live = false;
    };
  }, [api, id, revision]);
  const loading = result.api !== api || result.id !== id || result.revision !== revision;
  return {
    data: loading ? undefined : result.data,
    error: loading ? undefined : result.error,
    loading,
    reload: useCallback(() => setRevision((r) => r + 1), []),
  };
}
export function LoadingPatient({ error, reload }: { error?: unknown; reload: () => void }) {
  if (error instanceof ProblemError && error.code === "access.forbidden") return <NoAccess />;
  return error ? (
    <ErrorState title={errorLabel(error)} onRetry={reload} />
  ) : (
    <p className="surface p-6" role="status">
      Carregando cadastro…
    </p>
  );
}
export function PersonList({
  items,
  onSelect,
  actions,
  distinguish = false,
  unavailable,
}: {
  items: C.PatientListItem[];
  onSelect?: (p: C.PatientListItem) => void;
  actions?: (p: C.PatientListItem) => ReactNode;
  /** (ADR-0065) Mostra o nascimento e a unidade do cadastro, para separar homônimos. */
  distinguish?: boolean;
  /** (ADR-0065) Por que esta pessoa não pode ser escolhida aqui. */
  unavailable?: (p: C.PatientListItem) => string | null;
}) {
  const session = useSession();
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {items.map((p) => (
        <li key={p.id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 p-4">
          <div className="min-w-0 space-y-1">
            {onSelect ? (
              <Button
                type="button"
                variant="link"
                className="h-auto max-w-full whitespace-normal px-0 text-left"
                disabled={!!unavailable?.(p)}
                aria-label={
                  distinguish
                    ? `Escolher ${p.displayName}, ${dateLabel(p.birthDate)}, ${p.cpfHint ?? "sem CPF"}`
                    : undefined
                }
                onClick={() => onSelect(p)}
              >
                {p.displayName}
              </Button>
            ) : (
              <Link
                className="break-words font-semibold text-link underline-offset-4 hover:underline"
                href={`/pacientes/${p.id}`}
              >
                {p.displayName}
              </Link>
            )}
            <p className="text-sm text-muted-foreground">
              {distinguish && `${p.birthDate ? `Nascimento ${dateLabel(p.birthDate)}` : "Sem nascimento"} · `}
              {ageLabel(p, unitToday(session))} · {p.cpfHint ?? "Sem CPF"}
              {distinguish && p.registeredUnitName && ` · Cadastro em ${p.registeredUnitName}`}
            </p>
            {unavailable?.(p) && <p className="text-sm text-warning">{unavailable(p)}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {p.isMinor && (
              <span className="inline-flex items-center rounded-full bg-info-soft px-2 py-1 text-xs font-medium text-info">
                Menor
              </span>
            )}
            <StatusBadge status={p.status === "active" ? "Ativo" : "Desativado"} />
            {p.hasPendingIssues && <StatusBadge status="Pendente" />}
            {actions?.(p)}
          </div>
        </li>
      ))}
    </ul>
  );
}
export function PatientDialog({
  title,
  description,
  onClose,
  children,
}: {
  title: string;
  description: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const focus = useRef<HTMLElement | null>(
    typeof document === "undefined" ? null : (document.activeElement as HTMLElement),
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          focus.current?.focus();
        }}
      >
        <DialogTitle className="pr-8">{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  );
}
// `existingId` pode chegar sem resumo: a escolha continua disponível sem abrir
// o cadastro (nem consumir o limite de aberturas) só para obter seu nome.
export type DuplicateChoice = Pick<C.PatientDuplicateCandidate, "id" | "displayName"> &
  Partial<C.PatientDuplicateCandidate>;
export function DuplicateDialog({
  candidates,
  exact,
  busy,
  onClose,
  onConfirm,
  onUse,
  onUsePerson,
}: {
  candidates: DuplicateChoice[];
  exact: boolean;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
  onUse?: (candidate: DuplicateChoice) => void;
  onUsePerson?: (candidate: DuplicateChoice) => void;
}) {
  return (
    <PatientDialog
      title={exact ? "Identificador já cadastrado" : "Provável duplicidade"}
      description={
        exact
          ? onUsePerson
            ? "Escolha o cadastro existente para continuar o agendamento."
            : "Abra o cadastro existente para continuar o atendimento."
          : "Confira os candidatos antes de criar outra pessoa."
      }
      onClose={onClose}
    >
      <ul className="space-y-3">
        {candidates.map((p, index) => (
          <li key={p.id} className="min-w-0 break-words rounded-lg border p-3 text-sm">
            <p className="font-semibold">{p.displayName}</p>
            {p.birthDate !== undefined && (
              <p>
                {dateLabel(p.birthDate)} · {p.cpfHint ?? "Sem CPF"}
              </p>
            )}
            {onUsePerson ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => onUsePerson(p)}
                aria-label={`Agendar para esta pessoa: ${p.displayName}${candidates.length > 1 ? ` · opção ${index + 1}` : ""}`}
                className="h-auto min-h-11 max-w-full whitespace-normal"
              >
                Agendar para esta pessoa
              </Button>
            ) : (
              <Link href={`/pacientes/${p.id}`} className="inline-block py-2 text-link underline">
                Abrir
              </Link>
            )}
            {onUse && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => onUse(p)}
                className="h-auto min-h-11 whitespace-normal"
              >
                Usar este cadastro como responsável
              </Button>
            )}
          </li>
        ))}
      </ul>
      <Button variant="outline" onClick={onClose} disabled={busy}>
        Voltar ao formulário
      </Button>
      {!exact && (
        <Button className="h-auto min-h-11 whitespace-normal" loading={busy} onClick={onConfirm}>
          É outra pessoa, cadastrar mesmo assim
        </Button>
      )}
    </PatientDialog>
  );
}
