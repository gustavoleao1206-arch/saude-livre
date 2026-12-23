"use client";
import { Building2, Package, User } from "lucide-react";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { shortDate } from "@/features/finance/workspace/ui";
import { ageText, doseNumber } from "../center/shared";
import styles from "./room.module.css";

export const STAGES = ["waiting", "in_service", "expected", "applied", "purchase", "started"] as const;
export type Stage = (typeof STAGES)[number];

/** "19 min" e "1 h 05 min". O número vem do servidor; a tela só escreve. */
export const minutesText = (n: number) =>
  (n < 60 ? `${n} min` : `${Math.floor(n / 60)} h ${String(n % 60).padStart(2, "0")} min`).replaceAll(" ", "\u00a0");

const ORIGIN = { package: Package, company: Building2, private: User } as const;
/** De onde vem a dose: pacote em roxo, sempre com o nome escrito. */
export function OriginChip({ origin, title }: { origin: C.VaccinationOrigin | null; title?: string | null }) {
  if (!origin) return null;
  const Icon = ORIGIN[origin];
  return (
    <span
      data-origin={origin}
      title={title ?? undefined}
      className={cn(
        "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-semibold whitespace-nowrap",
        origin === "package"
          ? styles.plan
          : origin === "company"
            ? "bg-info-soft text-info"
            : "bg-muted text-muted-foreground",
      )}
    >
      <Icon className="size-3" aria-hidden="true" />
      {C.VACCINATION_ORIGIN_LABELS[origin]}
    </span>
  );
}
export const doseText = (d: C.VaccinationAttendanceDose) =>
  [d.vaccine.name, doseNumber(d.number, d.count)].filter(Boolean).join(" · ");
/** O que a identificação mostra sempre: nascimento, idade e código. Homônimos se separam aqui, sem CPF. */
export const personText = (p: C.VaccinationPerson, today: string) =>
  [p.birthDate && shortDate(p.birthDate), ageText(p.birthDate, today), `cód.\u00a0${p.code}`]
    .filter(Boolean)
    .join(" · ");

export const DOSE_STATUS: Record<
  C.VaccinationAttendanceDose["status"],
  readonly [string, "success" | "warning" | "neutral"]
> = {
  open: ["A aplicar", "warning"],
  applied: ["Aplicação registrada", "success"],
  released: ["Não aplicada nesta visita", "neutral"],
  reversed: ["Registro estornado", "neutral"],
};
export const STEPS = ["Identidade", "Conferir dose", "Registrar", "Concluir"] as const;
export function Steps({ at }: { at: 0 | 1 | 2 | 3 }) {
  return (
    <ol aria-label="Etapas do atendimento" className={styles.steps}>
      {STEPS.map((label, i) => (
        <li key={label} aria-current={i === at ? "step" : undefined} data-state={i < at ? "done" : undefined}>
          {i < at && <span className="sr-only">Feita: </span>}
          {i + 1}. {label}
        </li>
      ))}
    </ol>
  );
}
