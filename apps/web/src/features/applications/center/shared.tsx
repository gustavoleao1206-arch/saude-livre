"use client";
import { useCallback, useMemo, useRef, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { AlertTriangle } from "lucide-react";
import { cn } from "cn";
import { useLoad } from "@/features/purchases/shared";
import { Chip, shortDate, type Tone } from "@/features/finance/workspace/ui";
import { idempotencyKey } from "@/lib/api/idempotency";
import { ProblemError } from "@/lib/api/problem";
import { useSession } from "@/lib/session/session-provider";
import { createCatalogData } from "@/features/catalog/data";
import { createVaccinationCenterData } from "./data";

export function useCenter() {
  const session = useSession();
  // Ao revalidar a página, a mesma sessão chega como outro objeto: o que está aberto e preenchido não recarrega por isso.
  const content = useMemo(() => JSON.stringify(session), [session]);
  const api = useMemo(() => createVaccinationCenterData(JSON.parse(content) as C.SessionContext), [content]);
  const can = useCallback((code: C.PermissionCode) => session.permissions.includes(code), [session]);
  return { session, api, can };
}

/** A resposta se perdeu: o servidor pode ter gravado. Uma recusa da API é resposta, não dúvida. */
export const isUncertain = (error: unknown) =>
  !(error instanceof ProblemError) || error.status >= 500 || error.status === 408;
/**
 * Uma chave por conteúdo: reenviar o mesmo pedido usa a mesma chave, e o servidor devolve o que já gravou em vez de
 * gravar outra vez. Mudou o conteúdo, muda a chave.
 */
export function useAttempt() {
  const attempt = useRef<{ body: string; key: string }>(undefined);
  return useCallback((input: unknown) => {
    const body = JSON.stringify(input);
    if (attempt.current?.body !== body) attempt.current = { body, key: idempotencyKey() };
    return attempt.current!.key;
  }, []);
}

// ---------------------------------------------------------------- datas

const format = (options: Intl.DateTimeFormatOptions) => (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("pt-BR", { ...options, timeZone }).format(new Date(iso));
export const hour = format({ hour: "2-digit", minute: "2-digit" });
export const dayAndHour = format({ dateStyle: "short", timeStyle: "short" });
export const dayOf = (iso: string, timeZone: string) => C.localDateTimeOf(new Date(iso), timeZone).date;
/** "terça-feira, 23 de dezembro", do dia da unidade. */
export const longDay = (day: string) =>
  new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(
    new Date(`${day}T12:00:00Z`),
  );
const DAY = 86_400_000;
const noon = (day: string) => Date.parse(`${day}T12:00:00Z`);
export const daysBetween = (from: string, to: string) => Math.round((noon(to) - noon(from)) / DAY);
export const addDays = (day: string, n: number) => new Date(noon(day) + n * DAY).toISOString().slice(0, 10);
/** "Hoje", "Amanhã", "há 3 dias": sempre ao lado da data escrita. */
export function relativeDay(day: string, today: string) {
  const n = daysBetween(today, day);
  if (n === 0) return "Hoje";
  if (n === 1) return "Amanhã";
  if (n === -1) return "Ontem";
  return n > 0 ? `em ${n} dias` : `há ${-n} dias`;
}
export function ageText(birthDate: string | null, today: string) {
  if (!birthDate) return "nascimento não informado";
  const [by, bm, bd] = birthDate.split("-").map(Number) as [number, number, number];
  const [ty, tm, td] = today.split("-").map(Number) as [number, number, number];
  const months = (ty - by) * 12 + (tm - bm) - (td < bd ? 1 : 0);
  if (months < 1) {
    const days = Math.max(0, daysBetween(birthDate, today));
    return `${days} ${days === 1 ? "dia" : "dias"}`;
  }
  if (months < 24) return `${months} ${months === 1 ? "mês" : "meses"}`;
  return `${Math.floor(months / 12)} anos`;
}

// ---------------------------------------------------------------- pessoa e situação

/** Homônimos se distinguem pelo nascimento e pelo código, sem mostrar CPF. */
export function PersonLine({ person, today }: { person: C.VaccinationPerson; today: string }) {
  return (
    <span className="block text-xs text-muted-foreground">
      {person.birthDate ? `${shortDate(person.birthDate)} · ` : ""}
      {ageText(person.birthDate, today)} · <span className="whitespace-nowrap">cód. {person.code}</span>
    </span>
  );
}
/** O nome do pacote quase sempre já começa com "Pacote". */
export const originText = (origin: C.ApplicationOrigin) =>
  origin.kind !== "package"
    ? "Avulsa"
    : /^pacote\b/i.test(origin.packageName ?? "")
      ? origin.packageName!
      : `Pacote ${origin.packageName ?? ""}`.trim();
export const doseNumber = (number: number | null, count: number | null) =>
  number && count ? (count > 1 ? `Dose ${number} de ${count}` : "Dose única da compra") : null;

export const APPOINTMENT_TEXT: Record<NonNullable<C.VaccinationDose["appointment"]>["status"], string> = {
  scheduled: "Agendada",
  confirmed: "Confirmada",
  arrived: "Chegou",
  in_service: "Em atendimento",
};
const appointmentTones: Record<NonNullable<C.VaccinationDose["appointment"]>["status"], Tone> = {
  scheduled: "info",
  confirmed: "info",
  arrived: "warning",
  in_service: "warning",
};
/** A situação da agenda e a da reserva, lado a lado: a mesma dose pode ter as duas. */
export function DoseSituation({
  dose,
}: {
  dose: Pick<C.VaccinationDose, "appointment" | "reservedLot" | "waiting" | "overdue">;
}) {
  return (
    <span className="flex flex-wrap gap-1">
      {dose.appointment ? (
        <Chip tone={appointmentTones[dose.appointment.status]}>{APPOINTMENT_TEXT[dose.appointment.status]}</Chip>
      ) : dose.waiting ? (
        <Chip tone="warning">Aguardando na sala</Chip>
      ) : (
        <Chip>Sem horário</Chip>
      )}
      {dose.reservedLot && (
        <Chip tone="success">
          {/* O número do lote pode ser comprido: a etiqueta quebra, para não empurrar o botão para fora do quadro. */}
          <span className="wrap-anywhere whitespace-normal">Lote {dose.reservedLot} reservado</span>
        </Chip>
      )}
      {dose.overdue && <Chip tone="danger">Atrasada</Chip>}
    </span>
  );
}
const PAYMENT: Record<C.SalePaymentStatus, readonly [string, Tone]> = {
  paid: ["Paga", "success"],
  partial: ["Paga em parte", "warning"],
  unpaid: ["Pagamento em aberto", "danger"],
  partially_refunded: ["Paga, com devolução de outra dose", "success"],
  refunded: ["Devolvida", "neutral"],
};
export function PaymentChip({ status }: { status: C.SalePaymentStatus }) {
  const [text, tone] = PAYMENT[status];
  return <Chip tone={tone}>{text}</Chip>;
}
export const RECORD_TONES: Record<C.VaccinationRecordStatus, Tone> = {
  valid: "success",
  corrected: "neutral",
  reversed: "danger",
};
export const SEVERITY_TONES: Record<C.ReactionSeverity, Tone> = {
  unclassified: "warning",
  not_serious: "info",
  serious: "danger",
};

/** O que impede, e como resolver, sempre com o texto do contrato. */
export function Blocks({ codes }: { codes: readonly C.VaccinationBlockCode[] }) {
  if (!codes.length) return null;
  return (
    <ul aria-label="O que impede a aplicação" className="space-y-2">
      {codes.map((code) => (
        <li key={code} className="flex gap-3 rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-semibold text-danger">{C.VACCINATION_BLOCKS[code].title}</p>
            <p className="text-foreground">{C.VACCINATION_BLOCKS[code].how}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}
export function Note({
  tone = "info",
  children,
  className,
}: {
  tone?: "info" | "warning";
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-lg p-3 text-sm",
        tone === "warning" ? "bg-warning-soft text-warning" : "bg-info-soft text-info",
        className,
      )}
    >
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- vacinas para o filtro

type Option = { id: string; name: string };
/** As vacinas do filtro: o catálogo, para quem o lê; senão, as que aparecem na lista. */
export function useVaccineOptions(seen: readonly Option[]): readonly Option[] {
  const { session, can } = useCenter();
  const allowed = can("stock.read");
  const catalog = useMemo(() => createCatalogData(session), [session]);
  const list = useLoad(
    useCallback(async () => {
      if (!allowed) return [];
      const found: Option[] = [];
      let cursor: string | undefined;
      do {
        const page = await catalog.listVaccines({ cursor, limit: 100 });
        found.push(...page.items.map((v) => ({ id: v.id, name: v.name })));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return found;
    }, [allowed, catalog]),
  );
  return useMemo(() => {
    const all = new Map<string, string>();
    for (const v of [...(list.data ?? []), ...seen]) all.set(v.id, v.name);
    return [...all].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }, [list.data, seen]);
}
