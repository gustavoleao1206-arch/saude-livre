// Rotas de PACIENTES da API fictícia dos E2E com mocks (somente testes; ver fake-api.ts). Mesmas
// rotas, métodos e status da API real (M02 4.1–4.3); as regras e a massa são as do mock
// `src/mocks/patients/data.ts` (o mesmo dos testes de componente), com uma massa por MUNDO (contexto do
// navegador), no mesmo tenant fictício de vendas (`tenantOf`): a pessoa corrigida na ficha aparece no termo.
//
// Como a API real (M02 3.5):
// - `X-Unit-Id` precisa ser uma unidade da sessão (`access.unit_not_allowed`) e vira a unidade da
//   requisição;
// - o cabeçalho anti-CSRF é exigido também no GET (`auth.csrf_failed`);
// - `Idempotency-Key` é obrigatório nos três POST de criação (`validation_failed`); a repetição
//   não é simulada.
import { CSRF_HEADER_VALUE, type SessionContext } from "@sl/contracts";
import type { PatientsData } from "../../src/features/patients/data";
import { ProblemError, problemFromCode } from "../../src/lib/api/problem";
import { createPatientsMock } from "../../src/mocks/patients/data";
import { patientMockControls } from "../../src/mocks/patients/store";

type Handler = (api: PatientsData, ids: string[], body: never, query: Record<string, string>) => Promise<unknown>;

const ID = "([0-9a-fA-F-]{36})";
const route = (method: string, path: string, status: number, handler: Handler, idempotent = false) =>
  ({ method, pattern: new RegExp(`^/api/v1/${path.replaceAll(":id", ID)}$`), status, handler, idempotent }) as const;

const ROUTES = [
  route("POST", "patients/search", 200, (api, _ids, body) => api.search(body)),
  route("GET", "patients/recent", 200, (api) => api.recent()),
  // ADR-0036: a lista completa (`patients.list`), com a query da URL.
  route("GET", "patients", 200, (api, _ids, _body, query) => api.list(query as never)),
  // ADR-0073: a lista com a busca junto (o termo no corpo).
  route("POST", "patients/directory", 200, (api, _ids, body) => api.directory(body)),
  route("POST", "patients/duplicate-check", 200, (api, _ids, body) => api.duplicateCheck(body)),
  // ADR-0012 (T-0025): a consulta de CPF simulada, com as regras do mock.
  route("POST", "patients/cpf-lookup", 200, (api, _ids, body) => api.cpfLookup(body)),
  route("POST", "patients", 201, (api, _ids, body) => api.create(body), true),
  // ADR-0040: as mães já cadastradas (antes de `patients/:id`, que só casa com um UUID).
  route("GET", "patients/mother-links/preview", 200, (api) => api.motherLinksPreview()),
  route("POST", "patients/mother-links", 200, (api, _ids, body) => api.applyMotherLinks(body), true),
  // ADR-0069: o sexo que falta, pelo primeiro nome.
  route("GET", "patients/sex-backfill/preview", 200, (api) => api.sexBackfillPreview()),
  route("POST", "patients/sex-backfill", 200, (api, _ids, body) => api.applySexBackfill(body), true),
  route("GET", "patients/:id", 200, (api, [id]) => api.get(id!)),
  route("PATCH", "patients/:id", 200, (api, [id], body) => api.update(id!, body)),
  route("POST", "patients/:id/reveal-identifiers", 200, (api, [id]) => api.revealIdentifiers(id!)),
  route("POST", "patients/:id/inactivate", 200, (api, [id], body) => api.inactivate(id!, body)),
  route("POST", "patients/:id/reactivate", 200, (api, [id], body) => api.reactivate(id!, body)),
  route("POST", "patients/:id/guardians", 201, (api, [id], body) => api.linkGuardian(id!, body), true),
  route("PATCH", "patients/:id/guardians/:id", 200, (api, [id, link], body) => api.updateGuardian(id!, link!, body)),
  route("POST", "patients/:id/guardians/:id/end", 200, (api, [id, link], body) => api.endGuardian(id!, link!, body)),
  route("GET", "patients/:id/consents", 200, (api, [id]) => api.consents(id!)),
  route("POST", "patients/:id/consents", 201, (api, [id], body) => api.recordConsent(id!, body), true),
  route("GET", "consent-terms", 200, (api) => api.consentTerms()),
  route("POST", "consent-terms", 201, (api, _ids, body) => api.draftConsentTerm(body)),
  route("POST", "consent-terms/:id/publish", 200, (api, [id]) => api.publishConsentTerm(id!)),
];

/** Mesmo formato aceito pela API real (8–255 caracteres ASCII visíveis). */
const IDEMPOTENCY_KEY = /^[!-~]{8,255}$/;

export interface PatientsRequest {
  method: string;
  path: string;
  body: unknown;
  unitHeader: string | null;
  idempotencyKey: string | null;
  csrfHeader: string | null;
  /** Query da URL (só a lista completa usa). */
  search?: URLSearchParams;
}

/** `tenantOf(mundo)`: o tenant fictício do mundo, o mesmo das vendas. */
export function createFakePatientsApi(tenantOf: (world: string) => string) {
  // Sem espera artificial: a latência do mock é para a navegação no navegador, não para os E2E.
  patientMockControls.latencyMs = 0;

  const matches = (path: string) => ROUTES.some((r) => r.pattern.test(path));

  async function handle(
    world: string,
    session: SessionContext,
    request: PatientsRequest,
  ): Promise<{ status: number; body: unknown } | null> {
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
    if (found.r.idempotent && (request.idempotencyKey === null || !IDEMPOTENCY_KEY.test(request.idempotencyKey))) {
      throw new ProblemError(
        problemFromCode("validation_failed", {
          errors: [{ path: "Idempotency-Key", message: "Envie o cabeçalho Idempotency-Key" }],
        }),
      );
    }
    const api = createPatientsMock({ ...session, tenant: { ...session.tenant, id: tenantOf(world) } });
    const ids = found.match!.slice(1).filter((v): v is string => v !== undefined);
    const result = await found.r.handler(api, ids, request.body as never, Object.fromEntries(request.search ?? []));
    return { status: found.r.status, body: result };
  }

  return { matches, handle };
}
