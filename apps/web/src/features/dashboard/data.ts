/**
 * Fachada do painel gerencial (0.29.0, C-24; `.ai/architecture/M06-revisao-financeiro.md`, seção 6). Só leitura, com a
 * permissão `dashboard.management.read` (sensível): o Administrador e o Financeiro de rede (a rede e cada unidade) e o
 * Gerente (as unidades do vínculo). Nenhuma resposta traz pessoa.
 */
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { queryOf, unitHeaders } from "@/lib/api/params";
import { parseData } from "@/lib/api/response";

export interface DashboardManagementData {
  /**
   * `GET /dashboard/management?from&to[&unitId][&groupBy][&compare]`: os indicadores do período (competência) com o
   * comparado e a variação, as séries por dia, semana ou mês, a inadimplência e o estoque de hoje. Sem `unitId`, todas as
   * unidades em que a pessoa tem a permissão (a rede; para o Gerente, as do vínculo).
   */
  management(query: C.DashboardManagementQuery): Promise<C.DashboardManagement>;
  /**
   * `GET /dashboard/management/breakdown?from&to&indicator&dimension[&unitId]`: o detalhamento de um indicador pelas
   * combinações de `DASHBOARD_BREAKDOWNS`, do maior para o menor (no `day`, pela data), com o total.
   */
  breakdown(query: C.DashboardBreakdownQuery): Promise<C.DashboardBreakdown>;
}

export function createDashboardManagementData(session: C.SessionContext): DashboardManagementData {
  const header = unitHeaders(session);
  return {
    management: async (query) =>
      parseData(
        C.DashboardManagementSchema,
        await browserApi.GET("/api/v1/dashboard/management", {
          params: { query: queryOf(C.DashboardManagementQuerySchema, query), header },
        }),
      ),
    breakdown: async (query) =>
      parseData(
        C.DashboardBreakdownSchema,
        await browserApi.GET("/api/v1/dashboard/management/breakdown", {
          params: { query: queryOf(C.DashboardBreakdownQuerySchema, query), header },
        }),
      ),
  };
}
