import * as C from "@sl/contracts";
import type { Tone } from "@/features/finance/workspace/ui";
import { formatDateTimeIn } from "@/lib/format";

/** As decisões da tela da matriz (ADR-0075), sem componente nenhum: o que dizer em cada estado e o que é de quem. */
type Overview = C.OfficialRecordOverview;
type UnitSettings = C.OfficialRecordUnitSettings;
type Channel = C.OfficialRecordChannelState;
type Environment = C.OfficialRecordEnvironment | null;

/** Homologação e demonstração: o que foi aceito não tem valor oficial. */
export const isTrial = (environment: Environment) => environment === "homologation" || environment === "simulated";

/** Fora da produção, o aceite não é confirmação oficial, e o nome do grupo diz isso. */
export const groupLabel = (group: C.OfficialRecordGroup, environment: Environment) =>
  group !== "confirmed" || !isTrial(environment)
    ? C.OFFICIAL_RECORD_GROUP_LABELS[group]
    : environment === "simulated"
      ? "Aceites simulados"
      : "Aceites de teste";

/** A hora como a equipe fala: 17h10. */
export const clock = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone })
    .format(new Date(iso))
    .replace(":", "h");

// ---------------------------------------------------------------- "Posso enviar agora?"

export interface Situation {
  tone: Tone;
  title: string;
  text: string;
  /** Há algo no diagnóstico para resolver ou acompanhar. */
  pending: boolean;
}
const TEAM: readonly C.OfficialRecordCheck["key"][] = ["cnes", "credential", "certificate", "vaccines"];
const RELEASE: readonly C.OfficialRecordCheck["key"][] = ["environment", "connection"];

/**
 * A resposta à pergunta da equipe, só com o que o servidor informou. "Envio ativo" pede produção, canal pronto e uma
 * confirmação oficial de verdade; sem ela, o envio está ligado, mas ainda não provou que funciona.
 */
export function situation(
  { environment, lastConfirmedAt }: Pick<Overview, "environment" | "lastConfirmedAt">,
  channel: Channel,
  settings: UnitSettings | null | undefined,
): Situation {
  const said = C.OFFICIAL_RECORD_CHANNEL_MESSAGES[channel].message;
  const ready = channel === "ready";
  if (channel === "simulated" || environment === "simulated")
    return {
      tone: "info",
      title: "Ambiente de demonstração",
      text: "Nenhum registro sai para a RNDS. Nada aqui vale como confirmação oficial.",
      pending: false,
    };
  if (channel === "disabled" || !environment) {
    const team = settings?.checks.some((c) => TEAM.includes(c.key) && c.status !== "ok");
    return {
      tone: "warning",
      title: "Envio oficial ainda não liberado",
      text:
        settings && !team
          ? "A matriz aguarda a liberação do servidor. O cadastro e as credenciais não têm pendência."
          : settings
            ? "A matriz aguarda a liberação do servidor. Enquanto isso, revise o cadastro e as credenciais."
            : "A matriz aguarda a liberação do servidor. As doses aplicadas ficam guardadas na fila.",
      pending: true,
    };
  }
  if (environment === "homologation")
    return {
      tone: "info",
      title: "Ambiente de testes",
      text: `Os resultados são de teste e não valem como confirmação oficial.${ready ? "" : ` ${said}`}`,
      pending: !ready,
    };
  if (ready)
    return lastConfirmedAt
      ? {
          tone: "success",
          title: "Envio ativo",
          text: "As doses seguem sozinhas para a RNDS.",
          pending: false,
        }
      : {
          tone: "info",
          title: "Envio ligado, ainda sem confirmação oficial",
          text: "As doses entram na fila sozinhas. Acompanhe a primeira resposta da RNDS.",
          pending: false,
        };
  switch (channel) {
    case "off":
      return {
        tone: "warning",
        title: "Envio pausado",
        text: "O envio da matriz está pausado na configuração. As doses ficam guardadas na fila.",
        pending: true,
      };
    case "unavailable":
      return { tone: "warning", title: "Falha na comunicação com a RNDS", text: said, pending: true };
    case "access_denied":
      return { tone: "danger", title: "A RNDS recusou o acesso da matriz", text: said, pending: true };
    default:
      return { tone: "warning", title: "A matriz ainda não pode enviar", text: said, pending: true };
  }
}

/** A conexão, sem confundir "nunca testada" com "falhou". Quem não administra vê só o que a consulta já informa. */
export function connectionText(
  channel: Channel,
  settings: UnitSettings | null | undefined,
  timeZone: string,
): { text: string; tone: Tone } {
  if (channel === "simulated") return { text: "Demonstração", tone: "neutral" };
  if (settings) {
    const { connection } = settings;
    if (!connection) return { text: "Ainda não testada", tone: "neutral" };
    const at = formatDateTimeIn(connection.at, timeZone);
    return connection.ok
      ? { text: `Confirmada em ${at}`, tone: "success" }
      : { text: `Falha em ${at}`, tone: "danger" };
  }
  if (channel === "ready") return { text: "Sem falha registrada", tone: "neutral" };
  if (channel === "unavailable") return { text: "Sem resposta da RNDS", tone: "warning" };
  if (channel === "access_denied") return { text: "Recusada pela RNDS", tone: "danger" };
  if (channel === "disabled") return { text: "Aguarda a liberação", tone: "neutral" };
  return { text: "Aguarda a configuração", tone: "neutral" };
}

/**
 * A última confirmação com o nome certo. Só a produção dá confirmação oficial; sem ambiente liberado, a consulta não diz de
 * onde veio o aceite guardado, e a tela também não afirma.
 */
export function lastAcceptance(
  { environment, lastConfirmedAt }: Pick<Overview, "environment" | "lastConfirmedAt">,
  timeZone: string,
): { label: string; value: string | null } {
  const value = lastConfirmedAt && formatDateTimeIn(lastConfirmedAt, timeZone);
  if (isTrial(environment)) return { label: "Último aceite de teste", value };
  if (!environment && value) return { label: "Último aceite guardado, sem ambiente informado", value };
  return { label: "Última confirmação oficial", value };
}

// ---------------------------------------------------------------- diagnóstico

export interface Diagnosis {
  /** O que a equipe resolve no cadastro e na credencial. */
  team: C.OfficialRecordCheck[];
  /** O que depende do servidor ou de uma etapa anterior. */
  release: C.OfficialRecordCheck[];
  done: C.OfficialRecordCheck[];
  /** CNS de quem aplica e estado da fila: acompanham a operação, não impedem ligar. */
  more: C.OfficialRecordCheck[];
}
export function diagnose(checks: readonly C.OfficialRecordCheck[]): Diagnosis {
  const main = checks.filter((c) => TEAM.includes(c.key) || RELEASE.includes(c.key));
  return {
    team: main.filter((c) => TEAM.includes(c.key) && c.status !== "ok"),
    release: main.filter((c) => RELEASE.includes(c.key) && c.status !== "ok"),
    done: main.filter((c) => c.status === "ok"),
    more: checks.filter((c) => !main.includes(c)),
  };
}

const STEPS: Partial<Record<C.OfficialRecordCheck["key"], string>> = {
  environment: "liberar o envio no servidor",
  cnes: "preencher o CNES da matriz",
  credential: "resolver a credencial da RNDS",
  certificate: "resolver o certificado A1",
};
/** O que falta antes do teste de conexão. É a mesma exigência do servidor, que recusa o teste nesses casos. */
export const beforeTest = (checks: readonly C.OfficialRecordCheck[]): string[] =>
  checks.filter((c) => c.status === "pending" && STEPS[c.key]).map((c) => STEPS[c.key]!);

/** O que falta antes de ligar o envio: o mesmo do teste, e o teste. */
export const beforeEnabling = (settings: UnitSettings): string[] => [
  ...beforeTest(settings.checks),
  ...(settings.connection?.ok ? [] : ["testar a conexão com sucesso"]),
];

export const joined = (items: readonly string[]) => new Intl.ListFormat("pt-BR", { type: "conjunction" }).format(items);

// ---------------------------------------------------------------- fila

type Item = C.OfficialRecordApplicationItem;
/** O botão da linha diz o que a pessoa vai encontrar. "Confirmação" é só a oficial. */
export function openLabel(item: Pick<Item, "state" | "group">): string {
  if (item.state === "confirmed") return "Ver confirmação";
  if (item.state === "uncertain") return "Ver histórico";
  return item.group === "action" || item.group === "review" ? "Ver pendência" : "Ver histórico";
}

/** A situação em linguagem simples e o próximo passo. O nome curto da situação vem do contrato. */
export const EXPLAINED: Record<C.OfficialRecordState, { what: string; next: string }> = {
  missing_data: {
    what: "Falta um dado obrigatório. A dose não sai enquanto ele não for preenchido.",
    next: "Corrija o cadastro indicado. Depois disso, a dose volta para a fila sozinha.",
  },
  rejected: {
    what: "A RNDS analisou o registro e não aceitou.",
    next: "Veja o motivo, corrija o cadastro e só então tente de novo.",
  },
  exhausted: {
    what: "As tentativas automáticas terminaram sem resposta da RNDS.",
    next: "Confira o histórico abaixo antes de tentar de novo.",
  },
  exclusion_decision: {
    what: "A aplicação foi estornada, mas o registro dela continua na RNDS.",
    next: "Uma pessoa autorizada decide se o registro é excluído ou mantido.",
  },
  duplicate: {
    what: "A RNDS já tem um registro igual a este.",
    next: "Confira se a dose foi enviada por outro sistema antes de decidir.",
  },
  uncertain: {
    what: "Não se sabe ainda se a RNDS aceitou. A dose pode já estar registrada.",
    next: "Acompanhe o histórico. O sistema consulta a RNDS antes de qualquer novo envio.",
  },
  previous_record: {
    what: "Esta dose espera o registro anterior, que ainda pode estar na RNDS.",
    next: "Resolva primeiro o registro anterior.",
  },
  before_start: {
    what: "A dose foi aplicada antes do início do envio por aqui.",
    next: "Confira se ela já foi registrada por outra via antes de liberar.",
  },
  waiting_channel: {
    what: "A dose está guardada. A unidade que aplicou ainda não pode enviar.",
    next: "Nada a fazer nesta dose. Ela sai quando o envio da unidade estiver pronto.",
  },
  queued: { what: "A dose está na fila.", next: "Nada a fazer. O envio é automático." },
  retrying: {
    what: "A última tentativa não deu certo e outra já está programada.",
    next: "Nada a fazer agora. Acompanhe a próxima tentativa.",
  },
  sending: { what: "A dose está sendo enviada.", next: "Aguarde a resposta da RNDS." },
  replacing: { what: "A retificação está a caminho da RNDS.", next: "Aguarde a resposta da RNDS." },
  excluding: { what: "O pedido de exclusão está a caminho da RNDS.", next: "Aguarde a resposta da RNDS." },
  confirmed: { what: "A RNDS aceitou o registro em produção.", next: "Nada a fazer." },
  homologated: {
    what: "Aceito no ambiente de testes. Não vale como confirmação oficial.",
    next: "Nada a fazer. Este registro serve só para conferir o envio.",
  },
  simulated: {
    what: "Registro de demonstração. Nada saiu para a RNDS.",
    next: "Nada a fazer. Não vale como confirmação oficial.",
  },
  external: {
    what: "Uma pessoa informou que a dose já foi registrada por outra via.",
    next: "Nada a fazer. Ela não será enviada por aqui.",
  },
  excluded: { what: "O registro foi excluído da RNDS.", next: "Nada a fazer." },
  kept: { what: "O registro foi mantido na RNDS, por decisão registrada.", next: "Nada a fazer." },
  corrected: {
    what: "Outro registro corrigiu este.",
    next: "Acompanhe o registro corrigido, que segue como retificação.",
  },
  not_sent: { what: "A aplicação foi estornada antes de sair.", next: "Nada a fazer. Ela não será enviada." },
};
