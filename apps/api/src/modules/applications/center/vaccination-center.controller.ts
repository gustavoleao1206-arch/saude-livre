import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApplicationRectificationRequestSchema,
  ReactionCreateRequestSchema,
  type ReactionDetail,
  ReactionDetailSchema,
  ReactionEntryRequestSchema,
  type ReactionFilters,
  type ReactionPage,
  ReactionPageSchema,
  ReactionQueryRequestSchema,
  type RectificationOptions,
  RectificationOptionsSchema,
  type ScheduleRules,
  ScheduleRulesDecisionRequestSchema,
  ScheduleRulesSchema,
  UuidSchema,
  type VaccinationDocument,
  type VaccinationDocumentRequest,
  VaccinationDocumentRequestSchema,
  VaccinationDocumentSchema,
  type VaccinationDoseContext,
  VaccinationDoseContextQuerySchema,
  VaccinationDoseContextSchema,
  VaccinationForecastCancelRequestSchema,
  VaccinationForecastCreateRequestSchema,
  VaccinationForecastSchema,
  type VaccinationForecastSuggestion,
  VaccinationForecastSuggestionRequestSchema,
  VaccinationForecastSuggestionSchema,
  type VaccinationHistoryFilters,
  type VaccinationHistoryPage,
  VaccinationHistoryPageSchema,
  VaccinationHistoryRequestSchema,
  type VaccinationPeople,
  VaccinationPeopleRequestSchema,
  VaccinationPeopleSchema,
  type VaccinationPersonView,
  VaccinationPersonViewSchema,
  type VaccinationQueueFilters,
  type VaccinationQueuePage,
  VaccinationQueuePageSchema,
  VaccinationQueueRequestSchema,
  type VaccinationRecordDetail,
  VaccinationRecordDetailSchema,
  type VaccinationReturnsFilters,
  type VaccinationReturnsPage,
  VaccinationReturnsPageSchema,
  VaccinationReturnsRequestSchema,
  type VaccinationSummary,
  VaccinationSummaryRequestSchema,
  VaccinationSummarySchema,
  VaccineApplicationSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../../core/http/request-meta.js';
import { IdempotencyService } from '../../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../../core/serialization/response-schema.decorator.js';
import { DoseContextService } from './dose-context.service.js';
import { type PeopleInput, VaccinationPeopleService } from './people.service.js';
import { VaccinationQueueService } from './queue.service.js';
import { type ReactionCreateInput, type ReactionEntryInput, ReactionsService } from './reactions.service.js';
import { VaccinationRecordsService } from './records.service.js';
import { type ApplicationRectificationInput, RectificationService } from './rectification.service.js';
import {
  type ForecastCancelInput,
  type ForecastCreateInput,
  type ForecastSuggestionInput,
  ReturnsService,
  type ScheduleRulesDecisionInput,
} from './returns.service.js';

// Os textos clínicos não ficam na tabela das repetições: ela guarda só o número do registro, relido com o acesso de agora.
const CREATE = { statusCode: 201, storeResponse: false, required: true } as const;
const ACT = { statusCode: 200, storeResponse: false, required: true } as const;

/** A fila e os retornos: também a recepção, que vende e agenda. O serviço confere cada unidade (ADR-0068). */
const QUEUE = ['applications.read', 'applications.write', 'appointments.manage'] as const;
const CLINICAL = ['applications.read', 'applications.write'] as const;
const NETWORK = { scope: 'network' } as const;
const QUERY = [...ADMIN_WRITE_PROBLEMS, 'patient.usage_limit_reached'] as const;

/**
 * Central de Vacinação (módulo Aplicações, ADR-0068). As consultas vão no corpo do pedido: nome, CPF e lote nunca ficam
 * no endereço. Registrar a aplicação continua em `POST /applications`, e o estorno em `POST /applications/:id/reversal`.
 */
@ApiTags('vaccination-center')
@ApiUnitHeader()
@Controller({ version: '1' })
export class VaccinationCenterController {
  constructor(
    private readonly queue: VaccinationQueueService,
    private readonly doses: DoseContextService,
    private readonly records: VaccinationRecordsService,
    private readonly returns: ReturnsService,
    private readonly reactions: ReactionsService,
    private readonly people: VaccinationPeopleService,
    private readonly rectifications: RectificationService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post('vaccination-center/summary')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(QUEUE)
  @ApiOperation({
    operationId: 'getVaccinationSummary',
    summary: 'Os números da Central, com a mesma regra das listas',
  })
  @ResponseSchema(VaccinationSummarySchema, { description: 'Indicadores, filas e totais por unidade' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  summary(
    @Body({ schema: VaccinationSummaryRequestSchema }) body: { unitId: string | null },
    @CurrentAuth() auth: RequestAuth,
  ): Promise<VaccinationSummary> {
    return this.queue.summary(auth, body.unitId);
  }

  @Post('vaccination-center/doses/query')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(QUEUE)
  @ApiOperation({ operationId: 'queryVaccinationDoses', summary: 'A fila de doses contratadas ainda não aplicadas' })
  @ResponseSchema(VaccinationQueuePageSchema, { description: 'Página da fila, com as contagens na primeira' })
  @ApiProblems(...QUERY)
  doseQueue(
    @Body({ schema: VaccinationQueueRequestSchema }) body: VaccinationQueueFilters,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinationQueuePage> {
    return this.queue.query(auth, meta.client, body);
  }

  @Get('vaccination-center/doses/:id')
  @RequirePermission('applications.write')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'getVaccinationDose',
    summary: 'Tudo o que se confere antes de aplicar uma dose (leitura auditada; não reserva nem aplica)',
  })
  @ResponseSchema(VaccinationDoseContextSchema, { description: 'Pessoa, dose, alertas, histórico e o que impede' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed', 'application.entitlement_unavailable')
  dose(
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: VaccinationDoseContextQuerySchema }) query: { unitId: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinationDoseContext> {
    return this.doses.context(auth, meta.client, id, query.unitId);
  }

  // ---------------------------------------------------------------- doses aplicadas

  @Post('vaccination-center/applications/query')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.read')
  @ApiOperation({
    operationId: 'queryVaccinationHistory',
    summary: 'As doses aplicadas por pessoa, lote, unidade e período (leitura auditada)',
  })
  @ResponseSchema(VaccinationHistoryPageSchema, { description: 'Página do histórico, com o total na primeira' })
  @ApiProblems(...QUERY)
  history(
    @Body({ schema: VaccinationHistoryRequestSchema }) body: VaccinationHistoryFilters,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinationHistoryPage> {
    return this.records.query(auth, meta.client, body);
  }

  @Get('vaccination-center/applications/:id')
  @RequirePermission(CLINICAL)
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'getVaccinationRecordDetail',
    summary: 'Um registro por inteiro: correções com o antes e o depois, reações e textos (leitura auditada)',
  })
  @ResponseSchema(VaccinationRecordDetailSchema, { description: 'Registro da aplicação' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'resource.not_found')
  record(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinationRecordDetail> {
    return this.records.detail(auth, meta.client, id);
  }

  @Post('vaccination-center/applications/:id/document')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(CLINICAL)
  @ApiOperation({
    operationId: 'getVaccinationDocument',
    summary: 'Os dados do comprovante ou da etiqueta; emitir de novo não registra aplicação nem mexe no estoque',
  })
  @ResponseSchema(VaccinationDocumentSchema, { description: 'Dados para imprimir' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'application.already_reversed')
  document(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VaccinationDocumentRequestSchema }) body: VaccinationDocumentRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinationDocument> {
    return this.records.document(auth, meta.client, id, body.kind);
  }

  @Get('applications/:id/rectification')
  @RequirePermission('applications.reverse')
  @ApiOperation({
    operationId: 'getApplicationRectificationOptions',
    summary: 'Os lotes que podem ser o certo na correção do registro',
  })
  @ResponseSchema(RectificationOptionsSchema, { description: 'Lote atual, lotes possíveis e a hora mais cedo' })
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'resource.not_found',
    'application.already_reversed',
    'application.self_reversal',
  )
  rectificationOptions(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<RectificationOptions> {
    return this.rectifications.options(auth, id);
  }

  @Post('applications/:id/rectification')
  @RequirePermission('applications.reverse')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'rectifyApplication',
    summary: 'Corrige o registro de uma dose aplicada, por outra pessoa, com motivo; o original fica guardado',
  })
  @ResponseSchema(VaccineApplicationSchema, { status: HttpStatus.CREATED, description: 'O registro certo' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'application.already_reversed',
    'application.self_reversal',
    'application.nothing_to_rectify',
    'application.rectification_lot_unavailable',
  )
  rectify(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ApplicationRectificationRequestSchema }) body: ApplicationRectificationInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.rectifications.rectify(auth, meta.client, id, body),
      { idOf: (r) => r.id, reload: (created) => this.rectifications.result(auth, created) },
    );
  }

  // ---------------------------------------------------------------- aprazamentos

  @Post('vaccination-center/returns/query')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(QUEUE)
  @ApiOperation({ operationId: 'queryVaccinationReturns', summary: 'Retornos atrasados, próximos e para revisão' })
  @ResponseSchema(VaccinationReturnsPageSchema, { description: 'Página dos retornos, com as contagens na primeira' })
  @ApiProblems(...QUERY)
  returnList(
    @Body({ schema: VaccinationReturnsRequestSchema }) body: VaccinationReturnsFilters,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinationReturnsPage> {
    return this.returns.query(auth, meta.client, body);
  }

  @Post('vaccination-center/forecasts/suggestion')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.write')
  @ApiOperation({
    operationId: 'suggestVaccinationForecast',
    summary: 'Datas calculadas para o retorno, com o fundamento; nada é gravado',
  })
  @ResponseSchema(VaccinationForecastSuggestionSchema, { description: 'Datas possíveis e o que pede revisão' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'application.entitlement_unavailable')
  suggestion(
    @Body({ schema: VaccinationForecastSuggestionRequestSchema }) body: ForecastSuggestionInput,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<VaccinationForecastSuggestion> {
    return this.returns.suggestion(auth, body);
  }

  @Post('vaccination-center/forecasts')
  @RequirePermission('applications.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createVaccinationForecast',
    summary: 'Grava a data do retorno, validada ou para revisão; não marca horário nem reserva dose',
  })
  @ResponseSchema(VaccinationForecastSchema, { status: HttpStatus.CREATED, description: 'Retorno previsto' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'application.entitlement_unavailable',
    'application.registry_required',
    'forecast.changed',
    'forecast.other_unit',
    'forecast.rules_not_approved',
  )
  createForecast(
    @Body({ schema: VaccinationForecastCreateRequestSchema }) body: ForecastCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.returns.create(auth, meta.client, body),
      { idOf: (r) => r.id, reload: (id) => this.returns.forecast(auth, id) },
    );
  }

  @Post('vaccination-center/forecasts/:id/cancellation')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'cancelVaccinationForecast', summary: 'Cancela a previsão do retorno, com motivo' })
  @ResponseSchema(VaccinationForecastSchema, { description: 'Previsão cancelada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found', 'forecast.changed')
  cancelForecast(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VaccinationForecastCancelRequestSchema }) body: ForecastCancelInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...ACT },
      () => this.returns.cancel(auth, meta.client, id, body),
      { idOf: (r) => r.id, reload: (cancelled) => this.returns.forecast(auth, cancelled) },
    );
  }

  @Get('vaccination-center/schedule-rules')
  @RequirePermission(CLINICAL)
  @ApiOperation({
    operationId: 'getVaccinationScheduleRules',
    summary: 'A versão das regras do calendário em uso e se o responsável técnico a aprovou',
  })
  @ResponseSchema(ScheduleRulesSchema, { description: 'Regras do calendário' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  rules(@CurrentAuth() auth: RequestAuth): Promise<ScheduleRules> {
    return this.returns.rules(auth);
  }

  @Post('vaccination-center/schedule-rules/decision')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('stock.clinical.publish', NETWORK)
  @ApiOperation({
    operationId: 'decideVaccinationScheduleRules',
    summary: 'Aprova ou suspende as regras do calendário na rede, com o registro profissional de quem decide',
  })
  @ResponseSchema(ScheduleRulesSchema, { description: 'Regras do calendário' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'application.registry_required')
  decideRules(
    @Body({ schema: ScheduleRulesDecisionRequestSchema }) body: ScheduleRulesDecisionInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ScheduleRules> {
    return this.returns.decide(auth, meta.client, body);
  }

  // ---------------------------------------------------------------- reações

  @Post('vaccination-center/reactions/query')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('applications.read')
  @ApiOperation({ operationId: 'queryVaccinationReactions', summary: 'Reações e intercorrências, sem o relato' })
  @ResponseSchema(ReactionPageSchema, { description: 'Página das reações, com as contagens na primeira' })
  @ApiProblems(...QUERY)
  reactionList(
    @Body({ schema: ReactionQueryRequestSchema }) body: ReactionFilters,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ReactionPage> {
    return this.reactions.query(auth, meta.client, body);
  }

  @Get('vaccination-center/reactions/:id')
  @RequirePermission(CLINICAL)
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'getVaccinationReaction',
    summary: 'O caso com todas as anotações (leitura auditada; o relato, só para quem aplica ou corrige)',
  })
  @ResponseSchema(ReactionDetailSchema, { description: 'Reação e acompanhamento' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'resource.not_found')
  reaction(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ReactionDetail> {
    return this.reactions.detail(auth, meta.client, id);
  }

  @Post('vaccination-center/reactions')
  @RequirePermission('applications.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createVaccinationReaction',
    summary: 'Registra uma reação a partir da dose aplicada; não mexe no estoque nem no envio ao DataSUS',
  })
  @ResponseSchema(ReactionDetailSchema, { status: HttpStatus.CREATED, description: 'Reação registrada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'application.already_reversed',
    'application.registry_required',
  )
  createReaction(
    @Body({ schema: ReactionCreateRequestSchema }) body: ReactionCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.reactions.create(auth, meta.client, body),
      { idOf: (r) => r.id, reload: (id) => this.reactions.detail(auth, meta.client, id) },
    );
  }

  @Post('vaccination-center/reactions/:id/entries')
  @RequirePermission('applications.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'addVaccinationReactionEntry',
    summary: 'Acompanha, corrige, encerra ou reabre o caso; as anotações anteriores não mudam',
  })
  @ResponseSchema(ReactionDetailSchema, { status: HttpStatus.CREATED, description: 'Reação com a anotação nova' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'application.registry_required',
    'reaction.changed',
  )
  addReactionEntry(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ReactionEntryRequestSchema }) body: ReactionEntryInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.reactions.addEntry(auth, meta.client, id, body),
      { idOf: (r) => r.id, reload: (event) => this.reactions.detail(auth, meta.client, event) },
    );
  }

  // ---------------------------------------------------------------- pessoas

  @Post('vaccination-center/people/query')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(CLINICAL)
  @ApiOperation({
    operationId: 'queryVaccinationPeople',
    summary: 'Acha a pessoa para abrir a carteira (conta no limite de buscas)',
  })
  @ResponseSchema(VaccinationPeopleSchema, { description: 'Até 20 pessoas' })
  @ApiProblems(...QUERY)
  peopleList(
    @Body({ schema: VaccinationPeopleRequestSchema }) body: PeopleInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinationPeople> {
    return this.people.query(auth, meta.client, body);
  }

  @Get('vaccination-center/people/:id')
  @RequirePermission(CLINICAL)
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'getVaccinationPerson',
    summary: 'Doses contratadas, previsões e linha do tempo da pessoa (leitura auditada)',
  })
  @ResponseSchema(VaccinationPersonViewSchema, { description: 'O que a carteira não mostra' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'resource.not_found')
  person(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinationPersonView> {
    return this.people.view(auth, meta.client, id);
  }
}
