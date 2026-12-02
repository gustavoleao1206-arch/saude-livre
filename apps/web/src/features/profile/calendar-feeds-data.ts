// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M07, decisões CE1 a CE5). O Codex pode IMPORTAR, não editar.
//
// Fachada dos LINKS DE ASSINATURA DA AGENDA (.ics), para o Google Agenda e o Calendário da Apple:
// - quem vê a agenda da unidade (`appointments.read`) gera, renova e revoga os PRÓPRIOS links, um por unidade (CE3,
//   CE4). O endereço aparece UMA ÚNICA VEZ, na resposta de gerar ou renovar: a API guarda só o hash. Depois, só revogar
//   ou renovar (que gera outro);
// - o link vale 90 dias (CE5): a tela avisa antes do fim (`feedState`);
// - o administrador (`admin.users.manage`) vê os links em vigor das unidades que ele cuida e revoga qualquer um.
// LGPD (CE2): o evento no calendário pessoal leva só "Agendamento · Unidade", o horário e o link do detalhe no sistema
// (que exige login): nenhum nome, CPF, telefone, vacina ou dose. O endereço do link é um segredo (quem o tem vê os
// horários): nunca em `localStorage`, `console` ou URL da tela.
//
// Pela API real, com o cliente do navegador (cookies first-party, anti-CSRF, erros como `ProblemError`), o `X-Unit-Id`
// da unidade ativa e `Idempotency-Key` em gerar, renovar e revogar. Nos testes de componente, troque esta fachada no
// próprio arquivo: `vi.mock("@/features/profile/calendar-feeds-data", …)`.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { idempotencyKey } from "@/lib/api/idempotency";
import { pathId, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

/** Antes de vencer, a tela avisa para renovar (dias). */
export const CALENDAR_FEED_RENEW_WARNING_DAYS = 14;

export interface CalendarFeedsData {
  /** `GET /calendar-feeds`: os links de quem está logado (sem o endereço). */
  list(): Promise<C.CalendarFeedList>;
  /**
   * `POST /calendar-feeds` (`Idempotency-Key`): gera o link da unidade. O endereço vem só aqui. Para repetir o MESMO
   * pedido (a rede caiu antes da resposta), passe a mesma chave; um clique novo usa uma chave nova.
   */
  create(unitId: string, key?: string): Promise<C.CalendarFeedCreated>;
  /** `POST /calendar-feeds/:id/renew`: o link atual deixa de valer e sai outro (o endereço novo vem só aqui). */
  renew(id: string, key?: string): Promise<C.CalendarFeedCreated>;
  /** `POST /calendar-feeds/:id/revoke`: o calendário assinado para de receber. */
  revoke(id: string, key?: string): Promise<C.CalendarFeed>;
  /** `GET /calendar-feeds/network` (`admin.users.manage`): os links em vigor das unidades do administrador. */
  networkList(): Promise<C.CalendarFeedAdminList>;
  /** `POST /calendar-feeds/network/:id/revoke` (`admin.users.manage`): revoga o link de outra pessoa. */
  networkRevoke(id: string, key?: string): Promise<C.CalendarFeed>;
}

export function createCalendarFeedsData(session: C.SessionContext): CalendarFeedsData {
  const header = unitHeaders(session);
  const withKey = (key?: string) => ({ ...header, "Idempotency-Key": key ?? idempotencyKey() });
  return {
    list: async () =>
      parseData(C.CalendarFeedListSchema, await browserApi.GET("/api/v1/calendar-feeds", { params: { header } })),
    create: async (unitId, key) =>
      parseData(
        C.CalendarFeedCreatedSchema,
        await browserApi.POST("/api/v1/calendar-feeds", {
          params: { header: withKey(key) },
          body: parseInput(C.CalendarFeedCreateRequestSchema, { unitId }),
        }),
      ),
    renew: async (id, key) =>
      parseData(
        C.CalendarFeedCreatedSchema,
        await browserApi.POST("/api/v1/calendar-feeds/{id}/renew", {
          params: { path: { id: pathId(id) }, header: withKey(key) },
        }),
      ),
    revoke: async (id, key) =>
      parseData(
        C.CalendarFeedSchema,
        await browserApi.POST("/api/v1/calendar-feeds/{id}/revoke", {
          params: { path: { id: pathId(id) }, header: withKey(key) },
        }),
      ),
    networkList: async () =>
      parseData(
        C.CalendarFeedAdminListSchema,
        await browserApi.GET("/api/v1/calendar-feeds/network", { params: { header } }),
      ),
    networkRevoke: async (id, key) =>
      parseData(
        C.CalendarFeedSchema,
        await browserApi.POST("/api/v1/calendar-feeds/network/{id}/revoke", {
          params: { path: { id: pathId(id) }, header: withKey(key) },
        }),
      ),
  };
}

export type CalendarFeedState = "active" | "expiring" | "expired" | "revoked";

/** A situação do link agora: em vigor, vencendo (menos de 14 dias), vencido ou revogado. */
export function feedState(feed: Pick<C.CalendarFeed, "expiresAt" | "revokedAt">, now: Date): CalendarFeedState {
  if (feed.revokedAt) return "revoked";
  const left = Date.parse(feed.expiresAt) - now.getTime();
  if (left <= 0) return "expired";
  return left < CALENDAR_FEED_RENEW_WARNING_DAYS * 86_400_000 ? "expiring" : "active";
}

/** Os rótulos da situação, iguais em todas as telas. */
export const CALENDAR_FEED_STATE_LABELS: Readonly<Record<CalendarFeedState, string>> = {
  active: "Em vigor",
  expiring: "Vence em breve",
  expired: "Vencido",
  revoked: "Revogado",
};
