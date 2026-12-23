// Rotas da CENTRAL DE VACINAÇÃO da API fictícia dos E2E com mocks (somente testes; ver fake-api.ts). Mesmas rotas, métodos
// e status da API real (contratos 0.90.0); as regras e a massa são as do mock `src/mocks/vaccination-center`, com uma massa
// por MUNDO (contexto do navegador).
//
// - As leituras de dado de paciente exigem o cabeçalho anti-CSRF também no GET (`auth.csrf_failed`).
// - A gravação repetida com a mesma `Idempotency-Key` devolve o resultado que já existe.
// - Rota só deste servidor: POST /api/v1/e2e/vaccination-center `{ many?, empty? }` recomeça a massa do mundo.
import { CSRF_HEADER_VALUE, OfficialRecordSummarySchema, type SessionContext } from "@sl/contracts";
import type { VaccinationCenterData } from "../../src/features/applications/center/data";
import { ProblemError, problemFromCode } from "../../src/lib/api/problem";
import { createVaccinationCenterMock } from "../../src/mocks/vaccination-center/data";
import { createCenterStore, type CenterStore } from "../../src/mocks/vaccination-center/store";

interface Call {
  api: VaccinationCenterData;
  id: string;
  body: never;
  query: URLSearchParams;
  key: string;
  store: CenterStore;
  session: SessionContext;
}
const ID = "([0-9a-fA-F-]{36})";
const route = (method: string, path: string, status: number, handler: (call: Call) => unknown, writes = false) =>
  ({ method, pattern: new RegExp(`^/api/v1/${path.replaceAll(":id", ID)}$`), status, handler, writes }) as const;
const CENTER = "vaccination-center";

const ROUTES = [
  route("POST", `e2e/${CENTER}`, 200, ({ store, body }) => Object.assign(store, createCenterStore(body ?? {})) && {}),
  route("POST", `${CENTER}/summary`, 200, ({ api, body }) => api.summary(body)),
  route("POST", `${CENTER}/doses/query`, 200, ({ api, body }) => api.queue(body)),
  route("GET", `${CENTER}/doses/:id`, 200, ({ api, id, query }) => api.dose(id, query.get("unitId") ?? "")),
  route("GET", "applications/options", 200, ({ api, query }) =>
    api.options(query.get("entitlementId") ?? "", query.get("unitId") ?? ""),
  ),
  route("POST", "applications", 201, ({ api, body, key }) => api.apply(body, key), true),
  route("POST", `${CENTER}/applications/query`, 200, ({ api, body }) => api.history(body)),
  route("GET", `${CENTER}/applications/:id`, 200, ({ api, id }) => api.record(id)),
  route("POST", `${CENTER}/applications/:id/document`, 200, ({ api, id, body }) => api.document(id, body)),
  route("GET", "applications/:id/rectification", 200, ({ api, id }) => api.rectificationOptions(id)),
  route("POST", "applications/:id/rectification", 201, ({ api, id, body, key }) => api.rectify(id, body, key), true),
  route("POST", "applications/:id/reversal", 200, ({ api, id, body, key }) => api.reverse(id, body, key), true),
  route("POST", `${CENTER}/returns/query`, 200, ({ api, body }) => api.returns(body)),
  route("POST", `${CENTER}/forecasts/suggestion`, 200, ({ api, body }) => api.suggestForecast(body)),
  route("POST", `${CENTER}/forecasts`, 201, ({ api, body, key }) => api.saveForecast(body, key), true),
  route(
    "POST",
    `${CENTER}/forecasts/:id/cancellation`,
    200,
    ({ api, id, body, key }) => api.cancelForecast(id, body, key),
    true,
  ),
  route("GET", `${CENTER}/schedule-rules`, 200, ({ api }) => api.scheduleRules()),
  route("POST", `${CENTER}/schedule-rules/decision`, 200, ({ api, body }) => api.decideScheduleRules(body)),
  route("POST", `${CENTER}/reactions/query`, 200, ({ api, body }) => api.reactions(body)),
  route("GET", `${CENTER}/reactions/:id`, 200, ({ api, id }) => api.reaction(id)),
  route("POST", `${CENTER}/reactions`, 201, ({ api, body, key }) => api.createReaction(body, key), true),
  route(
    "POST",
    `${CENTER}/reactions/:id/entries`,
    201,
    ({ api, id, body, key }) => api.addReactionEntry(id, body, key),
    true,
  ),
  route("POST", `${CENTER}/people/query`, 200, ({ api, body }) => api.people(body)),
  route("GET", `${CENTER}/people/:id`, 200, ({ api, id }) => api.person(id)),
  route("GET", "patients/:id/vaccination-record", 200, ({ api, id }) => api.card(id)),
  // A fila do DataSUS é de outra área: aqui só a contagem que o painel mostra, com o envio desligado.
  route("GET", "official-records/summary", 200, ({ store, session }) => {
    if (!session.permissions.includes("applications.read")) throw new ProblemError(problemFromCode("access.forbidden"));
    const waiting = store.records.filter((r) => r.application.officialRecord?.status === "pending");
    return OfficialRecordSummarySchema.parse({
      pending: waiting.length,
      processing: 0,
      error: 0,
      confirmed: 0,
      skipped: 0,
      provider: "disabled",
      late: 0,
      oldestUnconfirmedAt: waiting.at(-1)?.application.applied.at ?? null,
    });
  }),
];

/** Mesmo formato aceito pela API real (8–255 caracteres ASCII visíveis). */
const IDEMPOTENCY_KEY = /^[!-~]{8,255}$/;

export interface VaccinationCenterRequest {
  method: string;
  path: string;
  search: URLSearchParams;
  body: unknown;
  unitHeader: string | null;
  idempotencyKey: string | null;
  csrfHeader: string | null;
}

export function createFakeVaccinationCenterApi() {
  const stores = new Map<string, CenterStore>();
  const matches = (path: string) => ROUTES.some((r) => r.pattern.test(path));

  async function handle(world: string, session: SessionContext, request: VaccinationCenterRequest) {
    const found = ROUTES.map((r) => ({ r, match: r.pattern.exec(request.path) })).find(
      ({ r, match }) => r.method === request.method && match,
    );
    if (!found) return null;
    if (request.csrfHeader !== CSRF_HEADER_VALUE) throw new ProblemError(problemFromCode("auth.csrf_failed"));
    if (request.unitHeader !== null) {
      const unit = request.unitHeader.toLowerCase();
      if (!session.units.some((u) => u.id === unit)) throw new ProblemError(problemFromCode("access.unit_not_allowed"));
      session = { ...session, activeUnitId: unit };
    }
    if (found.r.writes && !IDEMPOTENCY_KEY.test(request.idempotencyKey ?? ""))
      throw new ProblemError(
        problemFromCode("validation_failed", {
          errors: [{ path: "Idempotency-Key", message: "Envie o cabeçalho Idempotency-Key" }],
        }),
      );
    let store = stores.get(world);
    if (!store) stores.set(world, (store = createCenterStore()));
    const result = await found.r.handler({
      api: createVaccinationCenterMock(session, store),
      id: found.match![1] ?? "",
      body: request.body as never,
      query: request.search,
      key: request.idempotencyKey ?? "",
      store,
      session,
    });
    return { status: found.r.status, body: result };
  }

  return { matches, handle };
}
