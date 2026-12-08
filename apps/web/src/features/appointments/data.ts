// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M07a, ADR-0018 e ADR-0019). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados da AGENDA na unidade: a grade (horários, vagas e exceções), a disponibilidade de um dia, a agenda
// do período, o agendamento (doses vendidas ou vacinas a vender na chegada), remarcar, cancelar, chegada, falta, a
// lista de pendências da recepção e o contato. A dose é reservada no estoque quando faltam 7 dias ou menos; a
// confirmação sai pelo WhatsApp oficial (simulado fora de produção: `messaging` na lista de pendências).
//
// Permissões: ver `appointments.read` (Recepção, Aplicador e Gerente); agendar, remarcar, cancelar, chegada, falta e
// contato `appointments.manage` (Recepção e Gerente); a grade `appointments.settings` (Gerente). A venda na chegada
// é a do M05 (`features/sales/data.ts`): confirmada, o direito entra sozinho na dose "a vender" do agendamento.
//
// Horários: `startsAt` é o instante (ISO); `date` e `time` são os da unidade. Para montar o instante de um dia e
// hora da unidade, use `instantOf(date, time, timezone)` de `@sl/contracts` (a disponibilidade já devolve o
// `startsAt` de cada horário). A próxima dose sugerida vem do cartão de vacinas (`dueFrom`, M08).
//
// M07c (ADR-0044, contratos 0.49.0): toda unidade tem agenda automática (o padrão da rede: seg–sex 08–18 e sábado 08–12,
// de 30 em 30 minutos, 1 vaga; domingo e feriados fechados). A grade própria é a exceção (`resetSchedule` volta ao
// padrão). `agenda` devolve o período de uma ou de todas as unidades da pessoa; `queue` a fila de hoje; `nextAvailable`
// o próximo horário; `fitIn` o encaixe (horário livre, extraordinário com autorização ou demanda espontânea); e
// `startService`/`complete`/`leave` o andamento da fila (`appointments.attend`: Recepção, Aplicador e Gerente).
//
// Pela API real, com o cliente do navegador (cookies first-party, anti-CSRF, erros como `ProblemError`), `X-Unit-Id`
// da unidade ativa e `Idempotency-Key` nova a cada ação. Nos testes de componente, o mock
// `@/mocks/appointments/data` (a criar na T-0028) substitui este módulo.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface AppointmentsData {
  /** `GET /appointment-schedules/:unitId` (`appointments.read`): `configured: false` sem grade (versão 0). */
  schedule(unitId: string): Promise<C.UnitSchedule>;
  /** `PUT /appointment-schedules/:unitId` (`appointments.settings`): a grade inteira; `version` 0 cria. */
  updateSchedule(unitId: string, input: C.UnitScheduleUpdateRequest): Promise<C.UnitSchedule>;
  /** `GET /appointment-schedules/:unitId/exceptions?from&to` (até 366 dias). */
  exceptions(unitId: string, query: C.ScheduleExceptionListQuery): Promise<C.ScheduleExceptionList>;
  /** `POST …/exceptions` → 201: fechado ou horário especial numa data (uma por data). */
  createException(unitId: string, input: C.ScheduleExceptionCreateRequest): Promise<C.ScheduleException>;
  /** `DELETE …/exceptions/:id` → 204: a grade normal volta naquela data. */
  removeException(unitId: string, id: string): Promise<void>;

  /** `GET /appointments/availability?unitId&date[&vaccineId]`: horários do dia com as vagas e o estoque da vacina. */
  availability(query: C.AppointmentAvailabilityQuery): Promise<C.AppointmentAvailability>;
  /** `GET /appointments?unitId&from&to[&status]`: a agenda do período (dias da unidade, até 31). */
  list(query: C.AppointmentListQuery): Promise<C.AppointmentList>;
  /** `GET /appointments/:id`: com as mensagens e os contatos. */
  get(id: string): Promise<C.AppointmentDetail>;
  /** `POST /appointments` → 201, com `warnings` (antes do intervalo mínimo, encaixe). */
  create(input: C.AppointmentCreateRequest): Promise<C.AppointmentDetail>;
  /** `POST /appointments/:id/reschedule` → 201: o novo horário (o antigo fica "remarcado"). */
  reschedule(id: string, input: C.AppointmentRescheduleRequest): Promise<C.AppointmentDetail>;
  /** `POST /appointments/:id/cancel`. */
  cancel(id: string, input: C.AppointmentCancelRequest): Promise<C.AppointmentDetail>;
  /** `POST /appointments/:id/check-in` (no dia do horário). */
  checkIn(id: string, input: C.AppointmentVersionRequest): Promise<C.AppointmentDetail>;
  /** `POST /appointments/:id/no-show` (depois do horário). */
  noShow(id: string, input: C.AppointmentVersionRequest): Promise<C.AppointmentDetail>;
  /**
   * `GET /appointments/next-doses?unitId&patientId` (`appointments.manage`, leitura auditada; 0.13.2): a próxima dose
   * de cada esquema da pessoa, com as vacinas do catálogo de cada linha do cartão. É a sugestão de data ao agendar,
   * sem o cartão de vacinas (que pede `applications.read`).
   */
  nextDoses(query: C.AppointmentNextDosesQuery): Promise<C.AppointmentNextDoses>;
  /**
   * (0.52.0) `GET /appointments/vaccine-options?unitId` (`appointments.manage`): todas as vacinas ativas do catálogo,
   * pelo nome, com o preço vigente na unidade (`price`, o da unidade vence o da rede) ou `null` sem preço. É a lista de
   * "Qual vacina?" ao agendar, também para quem não lê o estoque (Recepção). Sem preço, a pessoa agenda do mesmo jeito; o
   * preço só precisa existir na venda, na chegada.
   */
  vaccineOptions(query: C.AppointmentVaccineOptionsQuery): Promise<C.AppointmentVaccineOptions>;
  /**
   * `GET /appointments/follow-up?unitId[&reason]`: a lista de pendências da recepção (hoje a 7 dias) e, desde a 0.46.0,
   * as faltas dos últimos 7 dias ainda sem outro horário (`no_show`, "Faltou: remarcar"), com as faltas de cada pessoa.
   */
  followUp(query: C.AppointmentFollowUpQuery): Promise<C.AppointmentFollowUpList>;
  /**
   * (0.46.0, A5) `GET /appointments/attendance?unitId&patientId` (`appointments.manage`, leitura auditada): as faltas
   * da pessoa nos últimos 12 meses, em toda a rede, para a tela de agendar (`C.attendanceNote`). Não bloqueia nada.
   */
  attendance(query: C.AppointmentAttendanceQuery): Promise<C.AppointmentPatientAttendance>;
  /**
   * (0.46.0, A5) `GET /appointments/occupancy?unitId&from&to` (`appointments.read`, até 31 dias): a ocupação da grade e
   * a taxa de confirmação, dia a dia. Só contagens.
   */
  occupancy(query: C.AppointmentOccupancyQuery): Promise<C.AppointmentOccupancy>;
  /**
   * (0.47.0, A2) `GET /appointments/:id/series` (`appointments.manage`, leitura auditada): as doses seguintes do esquema
   * de cada vacina do agendamento (aberto), com o dia e a hora propostos pela grade e a dose vendida que paga cada uma.
   * A dose fora do prazo da agenda (`beyond_horizon`) ou sem vaga (`no_slot`) vem sem horário.
   */
  seriesPlan(id: string): Promise<C.AppointmentSeriesPlan>;
  /**
   * (0.47.0, A2) `POST /appointments/:id/series` → 201: agenda as doses escolhidas de uma vez (`C.seriesEntries` junta as
   * do mesmo horário). Tudo ou nada: o erro aponta `appointments.N.…`.
   */
  createSeries(id: string, input: C.AppointmentSeriesCreateRequest): Promise<C.AppointmentSeriesCreated>;
  /** `POST /appointments/:id/contacts` → 201: o resultado do contato (sem texto livre). */
  registerContact(id: string, input: C.AppointmentContactCreateRequest): Promise<C.AppointmentContact>;

  /**
   * (0.49.0, M07c) `POST /appointment-schedules/:unitId/reset` (`appointments.settings`): apaga a grade própria e a
   * unidade volta ao padrão da rede (`source: "network_default"`). Os agendamentos ficam.
   */
  resetSchedule(unitId: string, input: C.AppointmentVersionRequest): Promise<C.UnitSchedule>;
  /**
   * (0.49.0) `GET /appointments/agenda?from&to[&unitId]` (`appointments.read`, até 42 dias): os dias de cada unidade
   * (aberto, domingo, feriado com nome e origem, exceção), as vagas e os atendimentos. Os horários de cada dia só vêm
   * em períodos de até 7 dias (dia e semana); no mês, só os totais. Sem `unitId`, todas as unidades da pessoa.
   * `C.agendaSummaryOf(agenda, now)` dá os indicadores.
   */
  agenda(query: C.AgendaQuery): Promise<C.Agenda>;
  /** (0.49.0) `GET /appointments/queue?unitId`: a fila de hoje, na ordem, com a espera e a previsão (estimativas). */
  queue(query: C.AppointmentQueueQuery): Promise<C.AppointmentQueue>;
  /**
   * (0.49.0) `GET /appointments/next-available?unitId[&after]`: o primeiro horário livre (até 60 dias), outros do mesmo
   * dia, o do dia seguinte, o primeiro de cada outra unidade em que a pessoa agenda e se dá para encaixar agora.
   */
  nextAvailable(query: C.AppointmentNextAvailableQuery): Promise<C.AppointmentNextAvailable>;
  /**
   * (0.49.0) `POST /appointments/fit-in` → 201 (`appointments.manage`; o extraordinário pede `appointments.fit_in_extra`
   * e o motivo): a pessoa já está na unidade e entra na fila como "chegou". Erros: `appointment.unit_closed`,
   * `appointment.no_free_slot_today` (ofereça o extraordinário ou a demanda espontânea), `appointment.patient_conflict`.
   */
  fitIn(input: C.AppointmentFitInRequest): Promise<C.AppointmentDetail>;
  /** (0.49.0) `POST /appointments/:id/start` (`appointments.attend`): de "chegou" para "em atendimento". */
  startService(id: string, input: C.AppointmentVersionRequest): Promise<C.AppointmentDetail>;
  /** (0.49.0) `POST /appointments/:id/complete`: conclui; a dose não aplicada volta a pendente. */
  complete(id: string, input: C.AppointmentVersionRequest): Promise<C.AppointmentDetail>;
  /** (0.49.0) `POST /appointments/:id/leave`: a pessoa foi embora sem ser atendida (só de "chegou"). */
  leave(id: string, input: C.AppointmentVersionRequest): Promise<C.AppointmentDetail>;
}

export function createAppointmentsData(session: C.SessionContext): AppointmentsData {
  const header = unitHeaders(session);
  return {
    schedule: async (unitId) =>
      parseData(
        C.UnitScheduleSchema,
        await browserApi.GET("/api/v1/appointment-schedules/{unitId}", {
          params: { path: { unitId: pathId(unitId) }, header },
        }),
      ),
    updateSchedule: async (unitId, input) =>
      parseData(
        C.UnitScheduleSchema,
        await browserApi.PUT("/api/v1/appointment-schedules/{unitId}", {
          params: { path: { unitId: pathId(unitId) }, header },
          body: parseInput(C.UnitScheduleUpdateRequestSchema, input),
        }),
      ),
    exceptions: async (unitId, query) =>
      parseData(
        C.ScheduleExceptionListSchema,
        await browserApi.GET("/api/v1/appointment-schedules/{unitId}/exceptions", {
          params: {
            path: { unitId: pathId(unitId) },
            query: queryOf(C.ScheduleExceptionListQuerySchema, query),
            header,
          },
        }),
      ),
    createException: async (unitId, input) =>
      parseData(
        C.ScheduleExceptionSchema,
        await browserApi.POST("/api/v1/appointment-schedules/{unitId}/exceptions", {
          params: { path: { unitId: pathId(unitId) }, header: creationHeaders(session) },
          body: parseInput(C.ScheduleExceptionCreateRequestSchema, input),
        }),
      ),
    removeException: async (unitId, id) => {
      await browserApi.DELETE("/api/v1/appointment-schedules/{unitId}/exceptions/{id}", {
        params: { path: { unitId: pathId(unitId), id: pathId(id) }, header },
      });
    },
    availability: async (query) =>
      parseData(
        C.AppointmentAvailabilitySchema,
        await browserApi.GET("/api/v1/appointments/availability", {
          params: { query: queryOf(C.AppointmentAvailabilityQuerySchema, query), header },
        }),
      ),
    list: async (query) =>
      parseData(
        C.AppointmentListSchema,
        await browserApi.GET("/api/v1/appointments", {
          params: { query: queryOf(C.AppointmentListQuerySchema, query), header },
        }),
      ),
    get: async (id) =>
      parseData(
        C.AppointmentDetailSchema,
        await browserApi.GET("/api/v1/appointments/{id}", { params: { path: { id: pathId(id) }, header } }),
      ),
    create: async (input) =>
      parseData(
        C.AppointmentDetailSchema,
        await browserApi.POST("/api/v1/appointments", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.AppointmentCreateRequestSchema, input),
        }),
      ),
    reschedule: async (id, input) =>
      parseData(
        C.AppointmentDetailSchema,
        await browserApi.POST("/api/v1/appointments/{id}/reschedule", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.AppointmentRescheduleRequestSchema, input),
        }),
      ),
    cancel: async (id, input) =>
      parseData(
        C.AppointmentDetailSchema,
        await browserApi.POST("/api/v1/appointments/{id}/cancel", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.AppointmentCancelRequestSchema, input),
        }),
      ),
    checkIn: async (id, input) =>
      parseData(
        C.AppointmentDetailSchema,
        await browserApi.POST("/api/v1/appointments/{id}/check-in", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.AppointmentVersionRequestSchema, input),
        }),
      ),
    noShow: async (id, input) =>
      parseData(
        C.AppointmentDetailSchema,
        await browserApi.POST("/api/v1/appointments/{id}/no-show", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.AppointmentVersionRequestSchema, input),
        }),
      ),
    nextDoses: async (query) =>
      parseData(
        C.AppointmentNextDosesSchema,
        await browserApi.GET("/api/v1/appointments/next-doses", {
          params: { query: queryOf(C.AppointmentNextDosesQuerySchema, query), header },
        }),
      ),
    vaccineOptions: async (query) =>
      parseData(
        C.AppointmentVaccineOptionsSchema,
        await browserApi.GET("/api/v1/appointments/vaccine-options", {
          params: { query: queryOf(C.AppointmentVaccineOptionsQuerySchema, query), header },
        }),
      ),
    followUp: async (query) =>
      parseData(
        C.AppointmentFollowUpListSchema,
        await browserApi.GET("/api/v1/appointments/follow-up", {
          params: { query: queryOf(C.AppointmentFollowUpQuerySchema, query), header },
        }),
      ),
    attendance: async (query) =>
      parseData(
        C.AppointmentPatientAttendanceSchema,
        await browserApi.GET("/api/v1/appointments/attendance", {
          params: { query: queryOf(C.AppointmentAttendanceQuerySchema, query), header },
        }),
      ),
    occupancy: async (query) =>
      parseData(
        C.AppointmentOccupancySchema,
        await browserApi.GET("/api/v1/appointments/occupancy", {
          params: { query: queryOf(C.AppointmentOccupancyQuerySchema, query), header },
        }),
      ),
    seriesPlan: async (id) =>
      parseData(
        C.AppointmentSeriesPlanSchema,
        await browserApi.GET("/api/v1/appointments/{id}/series", { params: { path: { id: pathId(id) }, header } }),
      ),
    createSeries: async (id, input) =>
      parseData(
        C.AppointmentSeriesCreatedSchema,
        await browserApi.POST("/api/v1/appointments/{id}/series", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.AppointmentSeriesCreateRequestSchema, input),
        }),
      ),
    registerContact: async (id, input) =>
      parseData(
        C.AppointmentContactSchema,
        await browserApi.POST("/api/v1/appointments/{id}/contacts", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.AppointmentContactCreateRequestSchema, input),
        }),
      ),
    resetSchedule: async (unitId, input) =>
      parseData(
        C.UnitScheduleSchema,
        await browserApi.POST("/api/v1/appointment-schedules/{unitId}/reset", {
          params: { path: { unitId: pathId(unitId) }, header },
          body: parseInput(C.AppointmentVersionRequestSchema, input),
        }),
      ),
    agenda: async (query) =>
      parseData(
        C.AgendaSchema,
        await browserApi.GET("/api/v1/appointments/agenda", {
          params: { query: queryOf(C.AgendaQuerySchema, query), header },
        }),
      ),
    queue: async (query) =>
      parseData(
        C.AppointmentQueueSchema,
        await browserApi.GET("/api/v1/appointments/queue", {
          params: { query: queryOf(C.AppointmentQueueQuerySchema, query), header },
        }),
      ),
    nextAvailable: async (query) =>
      parseData(
        C.AppointmentNextAvailableSchema,
        await browserApi.GET("/api/v1/appointments/next-available", {
          params: { query: queryOf(C.AppointmentNextAvailableQuerySchema, query), header },
        }),
      ),
    fitIn: async (input) =>
      parseData(
        C.AppointmentDetailSchema,
        await browserApi.POST("/api/v1/appointments/fit-in", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.AppointmentFitInRequestSchema, input),
        }),
      ),
    startService: async (id, input) =>
      parseData(
        C.AppointmentDetailSchema,
        await browserApi.POST("/api/v1/appointments/{id}/start", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.AppointmentVersionRequestSchema, input),
        }),
      ),
    complete: async (id, input) =>
      parseData(
        C.AppointmentDetailSchema,
        await browserApi.POST("/api/v1/appointments/{id}/complete", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.AppointmentVersionRequestSchema, input),
        }),
      ),
    leave: async (id, input) =>
      parseData(
        C.AppointmentDetailSchema,
        await browserApi.POST("/api/v1/appointments/{id}/leave", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.AppointmentVersionRequestSchema, input),
        }),
      ),
  };
}
