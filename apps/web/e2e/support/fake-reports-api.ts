// Rotas dos RELATÓRIOS (M12, ADR-0021) da API fictícia dos E2E com mocks (somente testes; ver fake-api.ts), seção 16
// de `.ai/architecture/M12-relatorios.md`. Mesmas rotas, métodos e status da API real. As regras e a massa vêm do mock
// `src/mocks/reports/data.ts` (T-0040), o mesmo dos testes de componente.
//
// Como a API real:
// - `X-Unit-Id` precisa ser uma unidade da sessão (`access.unit_not_allowed`) e vira a unidade da requisição;
// - o CSV sai como arquivo (`text/csv; charset=utf-8`, `Content-Disposition: attachment` com o nome do relatório e
//   `no-store`), e a impressão como o `ReportTable`. Os dois contam no limite por hora do mock.
// A massa é por MUNDO (contexto do navegador), no tenant fictício do mundo (`tenantOf`).
import type { SessionContext } from "@sl/contracts";
import type { ReportsData } from "../../src/features/reports/data";
import { ProblemError, problemFromCode } from "../../src/lib/api/problem";
import { createReportsMock } from "../../src/mocks/reports/data";

type Query = Record<string, string>;
export interface ReportsRequest {
  readonly method: string;
  readonly path: string;
  readonly search: URLSearchParams;
  readonly unitHeader: string | null;
}
export interface ReportsResponse {
  readonly status: number;
  /** JSON (o envelope) ou o texto do CSV. */
  readonly body: unknown;
  readonly contentType?: string;
  readonly headers?: Record<string, string>;
}

const CODE = "([a-z-]+)";
const route = (path: string, handler: (api: ReportsData, ids: string[], query: Query) => Promise<ReportsResponse>) =>
  ({ method: "GET", pattern: new RegExp(`^/api/v1/${path.replaceAll(":code", CODE)}$`), handler }) as const;
const ok = (body: unknown): ReportsResponse => ({ status: 200, body });

// As rotas fixas (`catalog`, `options`) vêm antes da com `:code`, como na API real.
const ROUTES = [
  route("reports/catalog", async (a) => ok(await a.catalog())),
  route("reports/options", async (a) => ok(await a.options())),
  route("reports/:code/print", async (a, [code], q) => ok(await a.print(code as never, q as never))),
  route("reports/:code/spreadsheet", async (a, [code], q) => ok(await a.spreadsheet(code as never, q as never))),
  route("reports/:code/export", async (a, [code], q) => {
    const file = await a.exportCsv(code as never, q as never);
    return {
      status: 200,
      body: await file.blob.text(),
      contentType: "text/csv; charset=utf-8",
      headers: { "content-disposition": `attachment; filename="${file.fileName}"` },
    };
  }),
  route("reports/:code", async (a, [code], q) => ok(await a.table(code as never, q as never))),
];

export function createFakeReportsApi(tenantOf: (world: string) => string) {
  const matches = (path: string) => ROUTES.some((r) => r.pattern.test(path));

  async function handle(
    world: string,
    session: SessionContext,
    request: ReportsRequest,
  ): Promise<ReportsResponse | null> {
    const found = ROUTES.map((r) => ({ r, match: r.pattern.exec(request.path) })).find(
      ({ r, match }) => r.method === request.method && match,
    );
    if (!found) return null;
    if (request.unitHeader !== null) {
      const unit = request.unitHeader.toLowerCase();
      if (!session.units.some((u) => u.id === unit)) throw new ProblemError(problemFromCode("access.unit_not_allowed"));
      session = { ...session, activeUnitId: unit };
    }
    const scoped: SessionContext = { ...session, tenant: { ...session.tenant, id: tenantOf(world) } };
    const ids = found.match!.slice(1).filter((v): v is string => v !== undefined);
    return found.r.handler(createReportsMock(scoped), ids, Object.fromEntries(request.search));
  }

  return { matches, handle };
}
