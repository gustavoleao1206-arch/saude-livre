import * as C from "@sl/contracts";
import type { Tone } from "@/features/finance/workspace/ui";
import { formatDateTimeIn } from "@/lib/format";
import { FROM_SENDS } from "./return";

/** A cor de cada situação. O texto vem do contrato: a cor nunca é a única pista. */
export const STATE_TONES: Record<C.OfficialRecordState, Tone> = {
  missing_data: "warning",
  rejected: "danger",
  exhausted: "danger",
  exclusion_decision: "warning",
  duplicate: "warning",
  uncertain: "info",
  previous_record: "warning",
  before_start: "warning",
  waiting_channel: "neutral",
  queued: "info",
  retrying: "info",
  sending: "info",
  replacing: "info",
  excluding: "info",
  confirmed: "success",
  // Aceito fora da produção não é verde: não tem valor oficial.
  homologated: "neutral",
  simulated: "neutral",
  external: "neutral",
  excluded: "neutral",
  kept: "neutral",
  corrected: "neutral",
  not_sent: "neutral",
};

type Item = C.OfficialRecordApplicationItem;

const MINUTE = 60_000;
function span(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 && hours < 10 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return `${Math.floor(hours / 24)} dias`;
}
/** O prazo em palavras. Sem prazo correndo (confirmada, encerrada ou anterior ao início), nada. */
export function deadline(item: Item, now: Date): { text: string; tone: Tone; at: string } | null {
  if (!item.deadlineAt) return null;
  const left = Date.parse(item.deadlineAt) - now.getTime();
  const at = formatDateTimeIn(item.deadlineAt, item.timezone);
  if (item.late || left <= 0) return { text: `Atrasada há ${span(-left)}`, tone: "danger", at };
  if (item.dueSoon) return { text: `Vence em ${span(left)}`, tone: "warning", at };
  return { text: `Até ${at}`, tone: "neutral", at };
}

/** Onde cada pendência se resolve, com o campo certo já aberto; `null` quando a pessoa não pode corrigir ali. */
export function fixHref(session: C.SessionContext, item: Item, issue: C.OfficialRecordIssue | null): string | null {
  if (!issue?.target || !issue.targetId) return null;
  const query = `voltar=${FROM_SENDS}`;
  const network = session.networkPermissions;
  const active = item.unit.id === session.activeUnitId ? session.permissions : [];
  const can = (code: C.PermissionCode) => network.includes(code) || active.includes(code);
  switch (issue.target) {
    case "patient":
      return can("patients.write") ? `/pacientes/${issue.targetId}/editar?${query}&abrir=cpf` : null;
    case "professional":
      return session.permissions.includes("admin.users.manage")
        ? `/usuarios/${issue.targetId}?${query}&abrir=cns`
        : null;
    case "unit":
      return network.includes("admin.units.manage") ? `/unidades?${query}&unidade=${issue.targetId}` : null;
    case "vaccine":
    case "product":
      return network.includes("stock.catalog.manage")
        ? `/catalogo?${query}&ficha=${item.vaccine.id}${issue.target === "product" ? `&item=${issue.targetId}` : ""}&secao=integracoes&abrir=datasus`
        : null;
    case "settings":
      return network.includes("admin.units.manage") ? SETTINGS_PATH : null;
    default:
      return null;
  }
}
export const SETTINGS_PATH = "/aplicacoes/envios/configuracao";

const FIX_LABELS: Partial<Record<C.OfficialRecordTarget, string>> = {
  patient: "Corrigir cadastro",
  professional: "Corrigir cadastro",
  unit: "Abrir a unidade",
  vaccine: "Abrir o catálogo",
  product: "Abrir o catálogo",
  settings: "Abrir configuração",
};
export const fixLabel = (target: C.OfficialRecordTarget | null | undefined) =>
  (target && FIX_LABELS[target]) ?? "Corrigir cadastro";

/** Quem resolve, quando não é quem está olhando. */
export const WHO_FIXES: Partial<Record<C.OfficialRecordTarget, string>> = {
  patient: "Peça a quem pode editar o cadastro do paciente.",
  professional: "Peça ao administrador para completar o cadastro do profissional.",
  unit: "Peça ao administrador para completar o cadastro da unidade.",
  vaccine: "Peça a quem cuida do catálogo.",
  product: "Peça a quem cuida do catálogo.",
  settings: "Peça ao administrador para conferir a configuração do envio.",
  context: "Só quem aplicou pode completar o atendimento.",
  responsible: "Fale com o responsável técnico da unidade.",
};

export const ACTION_LABELS: Record<Exclude<C.OfficialRecordAction, "fix">, string> = {
  complete_context: "Completar atendimento",
  retry: "Tentar de novo",
  check: "Consultar agora",
  decide_exclusion: "Decidir",
  keep_record: "Manter como está",
  mark_external: "Já foi registrada",
  release: "Liberar para envio",
  replace: "Retificar",
  open_settings: "Abrir configuração",
};

/** As ações que mudam o registro oficial ou a fila e pedem motivo. */
export type Decision = "exclusion" | "keep" | "external" | "release" | "replace";
/** O que parou e volta à fila sem corrigir nada antes: a tela oferece tentar todas de uma vez. */
export const canRetryTogether = (item: Item) =>
  item.action === "retry" && (item.state === "exhausted" || item.state === "rejected");

export const ENVIRONMENT_NAMES: Record<C.OfficialRecordEnvironment, string> = {
  production: "Produção",
  homologation: "Homologação",
  simulated: "Demonstração",
};

/** Uma situação só para várias unidades: conectadas de fato, ou a primeira que impede. */
export function connection(units: C.OfficialRecordOverview["units"]): { text: string; tone: Tone; message: string } {
  const on = units.filter((u) => u.channel === "ready" || u.channel === "simulated");
  const blocked = units.find((u) => !on.includes(u));
  const state = blocked?.channel ?? units[0]?.channel ?? "disabled";
  const { label, message } = C.OFFICIAL_RECORD_CHANNEL_MESSAGES[state];
  const tone: Tone =
    state === "ready"
      ? "success"
      : ["simulated", "disabled", "off", "not_configured"].includes(state)
        ? "neutral"
        : state === "unavailable"
          ? "warning"
          : "danger";
  if (units.length < 2) return { text: label, tone, message };
  if (!blocked) return { text: `${on.length} unidades conectadas`, tone: "success", message };
  return {
    text: on.length ? `${on.length} de ${units.length} conectadas` : label,
    tone,
    message: `${blocked.name}: ${message}`,
  };
}
