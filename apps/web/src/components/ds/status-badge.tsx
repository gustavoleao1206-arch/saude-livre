import { Badge } from "@/components/ui/badge";
export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";
export const statusTones = {
  Disponível: "success",
  Reservado: "warning",
  Bloqueado: "danger",
  Vencido: "danger",
  Agendado: "info",
  Aplicado: "success",
  Cancelado: "neutral",
  Pendente: "warning",
  Ativo: "success",
  Desativado: "neutral",
  Sistema: "neutral",
  "Troca de senha pendente": "warning",
  "MFA ativo": "success",
  "MFA pendente": "warning",
  "MFA opcional": "neutral",
  "MFA obrigatório": "info",
} as const satisfies Record<string, StatusTone>;
export type DomainStatus = keyof typeof statusTones;
const tones: Record<StatusTone, string> = {
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
  neutral: "bg-muted text-muted-foreground",
};
export function StatusBadge({ status, tone }: { status: DomainStatus; tone?: StatusTone }) {
  const resolved = tone ?? statusTones[status];
  return (
    <Badge variant="secondary" data-tone={resolved} className={`${tones[resolved]} gap-1.5 border-transparent`}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {status}
    </Badge>
  );
}
