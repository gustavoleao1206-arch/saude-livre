// Rotas da AGENDA (M07a, ADR-0018 e ADR-0019) da API fictícia dos E2E com mocks (somente testes; ver fake-api.ts),
// seção 3.6 de `.ai/architecture/M07-agendamentos.md`. Mesmas rotas, métodos e status da API real. As regras e a massa
// vêm do mock `src/mocks/appointments/data.ts` (T-0028), o mesmo dos testes de componente.
//
// Massa por MUNDO (contexto do navegador), no mesmo tenant fictício de suprimentos e vendas (`tenantOf`). O mock da
// agenda tem a sua própria pessoa, vacina, dose comprada e lote: o fluxo que cruza os módulos (agendar a dose vendida,
// chegada, venda na chegada e aplicação no lote reservado) está no E2E de ponta a ponta (appointments-real.spec.ts).
// Para os testes não dependerem da hora nem do dia, a grade do mundo abre todos os dias, das 0h às 23h30, também no
// domingo e no feriado (`openEveryDay`; na API real e nos testes de componente eles fecham, ADR-0044), e o mundo nasce
// com um agendamento da pessoa do mock no próximo horário livre de hoje.
//
// Como a API real:
// - `X-Unit-Id` precisa ser uma unidade da sessão (`access.unit_not_allowed`) e vira a unidade da requisição;
// - `Idempotency-Key` é obrigatório nas ações (`validation_failed`); a repetição não é simulada.
import { instantOf, localDateTimeOf, PERMISSION_CODES, type SessionContext } from "@sl/contracts";
import type { AppointmentsData } from "../../src/features/appointments/data";
import { ProblemError, problemFromCode } from "../../src/lib/api/problem";
import {
  appointmentMockId,
  createAppointmentsMock,
  makeAppointmentsStore,
  type AppointmentsStore,
} from "../../src/mocks/appointments/data";

type Query = Record<string, string>;
type Handler = (api: AppointmentsData, ids: string[], query: Query, body: never) => Promise<unknown>;

const ID = "([0-9a-fA-F-]{36})";
const route = (method: string, path: string, status: number, handler: Handler, idempotent = false) =>
  ({ method, pattern: new RegExp(`^/api/v1/${path.replaceAll(":id", ID)}$`), status, handler, idempotent }) as const;
const IDEM = true;

// As rotas fixas (`availability`, `follow-up`, `next-doses`, `vaccine-options`, `attendance`, `occupancy`, `agenda`, `queue`,
// `next-available`, `fit-in`) vêm antes das com `:id`, como na API real.
const ROUTES = [
  route("GET", "appointment-schedules/:id", 200, (a, [unit]) => a.schedule(unit!)),
  route("PUT", "appointment-schedules/:id", 200, (a, [unit], _q, b) => a.updateSchedule(unit!, b)),
  // M07c (0.49.0): voltar ao horário padrão da rede.
  route("POST", "appointment-schedules/:id/reset", 200, (a, [unit], _q, b) => a.resetSchedule(unit!, b)),
  route("GET", "appointment-schedules/:id/exceptions", 200, (a, [unit], q) => a.exceptions(unit!, q as never)),
  route("POST", "appointment-schedules/:id/exceptions", 201, (a, [unit], _q, b) => a.createException(unit!, b), IDEM),
  route("DELETE", "appointment-schedules/:id/exceptions/:id", 204, (a, [unit, id]) => a.removeException(unit!, id!)),
  route("GET", "appointments/availability", 200, (a, _i, q) => a.availability(q as never)),
  route("GET", "appointments/follow-up", 200, (a, _i, q) => a.followUp(q as never)),
  route("GET", "appointments/next-doses", 200, (a, _i, q) => a.nextDoses(q as never)),
  // 0.52.0: as vacinas para agendar (todas as ativas, com o preço da unidade ou sem preço).
  route("GET", "appointments/vaccine-options", 200, (a, _i, q) => a.vaccineOptions(q as never)),
  // A5 (0.46.0): as faltas da pessoa e a ocupação da grade.
  route("GET", "appointments/attendance", 200, (a, _i, q) => a.attendance(q as never)),
  route("GET", "appointments/occupancy", 200, (a, _i, q) => a.occupancy(q as never)),
  // M07c (0.49.0, ADR-0044): a agenda automática, a fila, o próximo horário e o encaixe.
  route("GET", "appointments/agenda", 200, (a, _i, q) => a.agenda(q as never)),
  route("GET", "appointments/queue", 200, (a, _i, q) => a.queue(q as never)),
  route("GET", "appointments/next-available", 200, (a, _i, q) => a.nextAvailable(q as never)),
  route("POST", "appointments/fit-in", 201, (a, _i, _q, b) => a.fitIn(b), IDEM),
  route("GET", "appointments", 200, (a, _i, q) => a.list(q as never)),
  route("POST", "appointments", 201, (a, _i, _q, b) => a.create(b), IDEM),
  route("GET", "appointments/:id", 200, (a, [id]) => a.get(id!)),
  route("POST", "appointments/:id/reschedule", 201, (a, [id], _q, b) => a.reschedule(id!, b), IDEM),
  route("POST", "appointments/:id/cancel", 200, (a, [id], _q, b) => a.cancel(id!, b), IDEM),
  route("POST", "appointments/:id/check-in", 200, (a, [id], _q, b) => a.checkIn(id!, b), IDEM),
  route("POST", "appointments/:id/no-show", 200, (a, [id], _q, b) => a.noShow(id!, b), IDEM),
  route("POST", "appointments/:id/contacts", 201, (a, [id], _q, b) => a.registerContact(id!, b), IDEM),
  route("POST", "appointments/:id/start", 200, (a, [id], _q, b) => a.startService(id!, b), IDEM),
  route("POST", "appointments/:id/complete", 200, (a, [id], _q, b) => a.complete(id!, b), IDEM),
  route("POST", "appointments/:id/leave", 200, (a, [id], _q, b) => a.leave(id!, b), IDEM),
  // A2 (0.47.0): a proposta das doses seguintes do esquema e a marcação em lote.
  route("GET", "appointments/:id/series", 200, (a, [id]) => a.seriesPlan(id!)),
  route("POST", "appointments/:id/series", 201, (a, [id], _q, b) => a.createSeries(id!, b), IDEM),
];

/** Mesmo formato aceito pela API real (8–255 caracteres ASCII visíveis). */
const IDEMPOTENCY_KEY = /^[!-~]{8,255}$/;

export interface AppointmentsRequest {
  method: string;
  path: string;
  search: URLSearchParams;
  body: unknown;
  unitHeader: string | null;
  idempotencyKey: string | null;
}

/** `tenantOf(mundo)`: o tenant fictício do mundo, o mesmo da API fictícia de suprimentos. */
export function createFakeAppointmentsApi(tenantOf: (world: string) => string) {
  const stores = new Map<string, AppointmentsStore>();

  /** A base do mundo: grade aberta o dia inteiro e um agendamento de hoje, feitos com todas as permissões. */
  async function storeOf(world: string, session: SessionContext): Promise<AppointmentsStore> {
    const known = stores.get(world);
    if (known) return known;
    const store = makeAppointmentsStore(session);
    store.openEveryDay = true;
    stores.set(world, store);
    store.schedules = store.schedules.map((s) => ({
      ...s,
      hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: "00:00", end: "23:30" })),
    }));
    const unitId = session.activeUnitId!;
    const timezone = store.schedules[0]!.timezone;
    const seed = createAppointmentsMock({ ...session, permissions: [...PERMISSION_CODES] }, store);
    const today = localDateTimeOf(new Date(), timezone).date;
    const book = async () => {
      const free = (await seed.availability({ unitId, date: today })).slots.find((s) => s.bookable && s.available > 0);
      if (free) {
        await seed.create({
          unitId,
          patientId: appointmentMockId(1),
          startsAt: free.startsAt,
          items: [{ entitlementId: appointmentMockId(3) }],
        });
      }
      return !!free;
    };
    if (!(await book())) {
      // Perto da meia-noite não sobra horário hoje com a antecedência mínima, e o mundo nasceria sem o agendamento de
      // hoje (os E2E da agenda falhavam depois das 23h). Semeia com o relógio do mundo no começo do dia e devolve o real.
      const clock = store.now;
      store.now = () => instantOf(today, "00:00", timezone);
      try {
        await book();
      } finally {
        store.now = clock;
      }
    }
    return store;
  }

  const matches = (path: string) => ROUTES.some((r) => r.pattern.test(path));

  async function handle(
    world: string,
    session: SessionContext,
    request: AppointmentsRequest,
  ): Promise<{ status: number; body: unknown } | null> {
    const found = ROUTES.map((r) => ({ r, match: r.pattern.exec(request.path) })).find(
      ({ r, match }) => r.method === request.method && match,
    );
    if (!found) return null;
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
    const scoped: SessionContext = { ...session, tenant: { ...session.tenant, id: tenantOf(world) } };
    const api = createAppointmentsMock(scoped, await storeOf(world, scoped));
    const ids = found.match!.slice(1).filter((v): v is string => v !== undefined);
    const query = Object.fromEntries(request.search);
    const result = await found.r.handler(api, ids, query, request.body as never);
    return { status: found.r.status, body: found.r.status === 204 ? undefined : result };
  }

  return { matches, handle };
}
