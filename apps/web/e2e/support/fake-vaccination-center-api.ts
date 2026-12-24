// Rotas da CENTRAL DE VACINAÇÃO da API fictícia dos E2E com mocks (somente testes; ver fake-api.ts). Mesmas rotas, métodos
// e status da API real (contratos 0.90.0 e 0.97.0); as regras e a massa são as do mock `src/mocks/vaccination-center`, com uma massa
// por MUNDO (contexto do navegador).
//
// - As leituras de dado de paciente exigem o cabeçalho anti-CSRF também no GET (`auth.csrf_failed`).
// - A gravação repetida com a mesma `Idempotency-Key` devolve o resultado que já existe.
// - A chegada, o início, a conclusão, a saída e o encaixe por chegada são rotas da agenda. Só respondem aqui para um atendimento
//   ou uma dose desta massa; os outros seguem para a agenda fictícia.
// - Rota só deste servidor: POST /api/v1/e2e/vaccination-center `{ many?, empty?, room?, queue?, pending? }` recomeça a massa do mundo.
import {
  AppointmentDetailSchema,
  CSRF_HEADER_VALUE,
  localDateTimeOf,
  OfficialRecordSummarySchema,
  type SessionContext,
} from "@sl/contracts";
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
const route = (
  method: string,
  path: string,
  status: number,
  handler: (call: Call) => unknown,
  writes = false,
  /** Rota de outra área: só vale quando o registro é desta massa. */
  mine?: (store: CenterStore, id: string, body: never) => boolean,
) =>
  ({ method, pattern: new RegExp(`^/api/v1/${path.replaceAll(":id", ID)}$`), status, handler, writes, mine }) as const;
const CENTER = "vaccination-center";

/** O atendimento no formato da agenda, como as rotas dela respondem. */
function appointmentOf(store: CenterStore, session: SessionContext, id: string) {
  const a = store.attendances.find((x) => x.id === id)!;
  const p = store.people.find((x) => x.personId === a.personId)!;
  const unit = session.units.find((u) => u.id === a.unitId)!;
  const local = localDateTimeOf(new Date(a.startsAt), unit.timezone);
  return AppointmentDetailSchema.parse({
    id: a.id,
    unitId: a.unitId,
    unitName: unit.name,
    patient: { id: p.personId, name: p.name, age: null, isMinor: p.isMinor },
    location: "unit",
    startsAt: a.startsAt,
    date: local.date,
    time: local.time,
    status: a.status,
    kind: a.kind,
    slotted: a.slotted,
    authorizedBy: null,
    overbookReason: null,
    rescheduledFromId: null,
    rescheduledToId: null,
    items: a.items.map((item, i) => {
      const d = store.doses.find((x) => x.entitlementId === item.entitlementId)!;
      const vaccine = store.vaccines.find((x) => x.id === d.vaccineId)!;
      return {
        id: item.entitlementId,
        position: i + 1,
        vaccine: { id: vaccine.id, name: vaccine.name },
        entitlementId: item.entitlementId,
        toSell: false,
        status: item.status,
        releasedReason: item.status === "released" ? "left" : null,
        reservationState: null,
        reservation: null,
        package: null,
      };
    }),
    confirmation: null,
    rescheduleRequestedAt: null,
    arrived: a.arrived,
    serviceStarted: a.started,
    completedAt: a.status === "completed" ? a.finishedAt : null,
    left: a.status === "left" ? { at: a.finishedAt, userId: session.user.id, name: session.user.name } : null,
    noShow: null,
    cancelled: null,
    created: { at: a.startsAt, userId: null, name: "Recepção Exemplo" },
    version: a.version,
    messages: [],
    contacts: [],
    warnings: [],
  });
}
const ours = (store: CenterStore, id: string) => store.attendances.some((a) => a.id === id);
const step = (path: string, move: "checkIn" | "start" | "complete" | "leave") =>
  route(
    "POST",
    `appointments/:id/${path}`,
    200,
    async ({ api, id, body, store, session }) => {
      await api[move](id, (body as { version: number }).version);
      return appointmentOf(store, session, id);
    },
    true,
    ours,
  );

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
  // A sala por atendimento e a Visão geral da gestão (ADR-0074).
  route("POST", `${CENTER}/room/query`, 200, ({ api, body }) => api.room(body)),
  route("GET", `${CENTER}/attendances/:id`, 200, ({ api, id }) => api.attendance(id)),
  route(
    "POST",
    `${CENTER}/attendances/:id/transfer`,
    200,
    ({ api, id, body, key }) => api.transfer(id, body, key),
    true,
  ),
  route("GET", `${CENTER}/doses/:id/outcome`, 200, ({ api, id, query }) => api.outcome(id, query.get("unitId") ?? "")),
  route("GET", `${CENTER}/professionals`, 200, ({ api }) => api.professionals()),
  route("POST", `${CENTER}/overview`, 200, ({ api, body }) => api.overview(body)),
  route("POST", `${CENTER}/overview/revenue`, 200, ({ api, body }) => api.revenue(body)),
  step("check-in", "checkIn"),
  step("start", "start"),
  step("complete", "complete"),
  step("leave", "leave"),
  route(
    "POST",
    "appointments/fit-in",
    201,
    async ({ api, body, store, session }) => {
      const v = body as { unitId: string; patientId: string; items: { entitlementId: string }[] };
      await api.walkIn({ ...v, entitlementIds: v.items.map((i) => i.entitlementId) });
      return appointmentOf(store, session, store.attendances.at(-1)!.id);
    },
    true,
    (store, _id, body: { items?: { entitlementId?: string }[] }) =>
      !!body.items?.some((i) => store.doses.some((d) => d.entitlementId === i.entitlementId)),
  ),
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
    let store = stores.get(world);
    if (!store) stores.set(world, (store = createCenterStore()));
    if (found.r.mine && !found.r.mine(store, found.match![1] ?? "", request.body as never)) return null;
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
