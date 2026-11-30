// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M14a e M14c, ADR-0025). O Codex pode IMPORTAR, não editar.
//
// Fachada da CENTRAL DE AVISOS: os alertas que os módulos já calculam (estoque, financeiro, vendas e caixa) para quem
// lê, na unidade ativa, com o "visto" da própria pessoa; e as rotinas prontas da rede (liga e desliga, prazo), só com
// `admin.settings.manage` (Administrador). Cada aviso traz `source`, `kind` (o tipo do alerta do módulo), `entityType`
// (só no estoque) e `refId`: a tela monta o link (no estoque, `alertHref` da visão geral). Sem dado pessoal.
//
// Pela API real, com o `X-Unit-Id` da unidade ativa e `Idempotency-Key` nova no "visto". Nos testes de componente,
// troque esta fachada no próprio arquivo: `vi.mock("@/features/notifications/data", …)`.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface NotificationsData {
  /** `GET /notifications?unitId`: os avisos da unidade, não vistos primeiro, com a contagem. */
  list(unitId?: string): Promise<C.NotificationList>;
  /** `POST /notifications/seen` (`Idempotency-Key`): marca os avisos como vistos pela própria pessoa. */
  markSeen(keys: readonly string[]): Promise<C.NotificationSeenResponse>;
  /** `GET /notification-settings` (`admin.settings.manage`): as rotinas, com o padrão do catálogo. */
  settings(): Promise<C.NotificationSettingList>;
  /** `PUT /notification-settings` (`admin.settings.manage`): todas as rotinas de uma vez. */
  updateSettings(input: C.NotificationSettingsUpdate): Promise<C.NotificationSettingList>;
}

export function createNotificationsData(session: C.SessionContext): NotificationsData {
  const header = unitHeaders(session);
  return {
    list: async (unitId = session.activeUnitId) =>
      parseData(
        C.NotificationListSchema,
        await browserApi.GET("/api/v1/notifications", {
          params: { query: queryOf(C.NotificationQuerySchema, { unitId }), header },
        }),
      ),
    markSeen: async (keys) =>
      parseData(
        C.NotificationSeenResponseSchema,
        await browserApi.POST("/api/v1/notifications/seen", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.NotificationSeenRequestSchema, { keys: [...keys] }),
        }),
      ),
    settings: async () =>
      parseData(
        C.NotificationSettingListSchema,
        await browserApi.GET("/api/v1/notification-settings", { params: { header } }),
      ),
    updateSettings: async (input) =>
      parseData(
        C.NotificationSettingListSchema,
        await browserApi.PUT("/api/v1/notification-settings", {
          params: { header },
          body: parseInput(C.NotificationSettingsUpdateSchema, input),
        }),
      ),
  };
}
