import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type ConsentEvent,
  ConsentEventSchema,
  ConsentRecordRequestSchema,
  type ConsentRecordRequestParsed,
  type GuardianLink,
  GuardianLinkEndRequestSchema,
  type GuardianLinkEndRequest,
  GuardianLinkRequestSchema,
  type GuardianLinkRequestParsed,
  GuardianLinkSchema,
  GuardianLinkUpdateRequestSchema,
  type GuardianLinkUpdateRequest,
  type Patient,
  type PatientConsents,
  PatientConsentsSchema,
  PatientCreateRequestSchema,
  type PatientCreateRequestParsed,
  type PatientCpfLookupResult,
  PatientCpfLookupRequestSchema,
  PatientCpfLookupResultSchema,
  type PatientDirectoryPage,
  PatientDirectoryPageSchema,
  PatientDirectoryRequestSchema,
  type PatientDirectoryRequestParsed,
  PatientDuplicateCheckRequestSchema,
  type PatientDuplicateCheckResult,
  PatientDuplicateCheckResultSchema,
  type PatientIdentifiers,
  PatientIdentifiersSchema,
  PatientInactivateRequestSchema,
  type PatientInactivateRequest,
  type PatientListQueryParsed,
  PatientListQuerySchema,
  type PatientPage,
  PatientPageSchema,
  type PatientRecentList,
  PatientRecentListSchema,
  PatientReactivateRequestSchema,
  type PatientReactivateRequest,
  PatientSchema,
  PatientSearchRequestSchema,
  type PatientSearchRequestParsed,
  type PatientSearchResult,
  PatientSearchResultSchema,
  PatientUpdateRequestSchema,
  type PatientUpdateRequestParsed,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { ConsentsService } from './consents.service.js';
import { type CpfLookupInput, type DuplicateCheckInput, PatientsService } from './patients.service.js';

/** Leituras de paciente também exigem o cabeçalho anti-CSRF (3.5). */
const READ_PROBLEMS = [...ADMIN_READ_PROBLEMS, 'auth.csrf_failed'] as const;
const IDENTIFIER_PROBLEMS = [
  'patient.cpf_duplicate',
  'patient.cns_duplicate',
  'patient.foreign_document_duplicate',
] as const;
const GUARDIAN_PROBLEMS = [
  'patient.guardian_required',
  'patient.guardian_invalid',
  'patient.possible_duplicate',
] as const;

/**
 * Cadastro único de pessoas da rede (M02 4.1–4.3). Toda rota exige sessão completa, `X-Unit-Id`
 * e o cabeçalho anti-CSRF **também no GET**; as permissões são conferidas na unidade da
 * requisição (o cadastro é da rede: quem tem `patients.read` na unidade encontra qualquer pessoa).
 * O termo da busca e os documentos vão sempre no CORPO, nunca na URL.
 */
@ApiTags('pacientes')
@ApiUnitHeader()
@RequireCsrfOnRead()
@Controller({ path: 'patients', version: '1' })
@RequirePermission('patients.read')
export class PatientsController {
  constructor(
    private readonly patients: PatientsService,
    private readonly consents: ConsentsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  // ---------------------------------------------------------------- pessoas (4.1)

  @Post('search')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'searchPatients',
    summary: 'Busca pessoas por nome, CPF, CNS, documento estrangeiro ou telefone',
    description:
      'Termo obrigatório (nome com 3+ letras ou identificador completo), até 50 resultados sem página seguinte ' +
      '(`truncated`). Limites por usuário: buscas por hora e buscas por identificador sem resultado por dia ' +
      '(`patient.usage_limit_reached`, com `retryAfterSeconds`). Auditado com o tipo e a quantidade, nunca o termo.',
  })
  @ResponseSchema(PatientSearchResultSchema, { description: 'Resultados (nome exibido e máscara curta)' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'patient.usage_limit_reached')
  search(
    @Body({ schema: PatientSearchRequestSchema }) body: PatientSearchRequestParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PatientSearchResult> {
    return this.patients.search(auth, meta.client, body);
  }

  @Get()
  @RequirePermission('patients.list')
  @ApiOperation({
    operationId: 'listPatients',
    summary: 'Lista completa de pacientes da rede, em páginas (ADR-0036)',
    description:
      'Só com `patients.list` (por padrão, só o Administrador da rede). Ordem pelo nome exibido, sem acento; páginas ' +
      'de 25, 50 ou 100 com o total; filtros pela unidade do cadastro, pela inicial e pela situação. A URL não leva ' +
      'dado pessoal. Cada página conta uma busca no limite de buscas (`patient.usage_limit_reached`) e grava ' +
      '`patient.listed`, sem nomes.',
  })
  @ResponseSchema(PatientPageSchema, { description: 'Uma página, com o total (nome exibido e máscara curta)' })
  @ApiProblems(...READ_PROBLEMS, 'validation_failed', 'patient.usage_limit_reached')
  list(
    @Query({ schema: PatientListQuerySchema }) query: PatientListQueryParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PatientPage> {
    return this.patients.list(auth, meta.client, query);
  }

  @Post('directory')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'browsePatients',
    summary: 'A lista de pacientes com a busca junto (ADR-0073)',
    description:
      'O termo (nome, CPF, CNS ou telefone, da pessoa ou do responsável com vínculo ativo) vai no corpo, nunca na URL. ' +
      'Com `patients.list` na unidade, o termo é opcional, com todas as páginas e o total; só com `patients.read`, o ' +
      'termo é obrigatório, com até 50 resultados, sem página seguinte (`truncated`). Traz as pendências do cadastro e, ' +
      'quando a pessoa veio pelo responsável, quem é ele. Cada página conta no limite de buscas e é auditada com o tipo ' +
      'e a quantidade, nunca o termo nem os nomes.',
  })
  @ResponseSchema(PatientDirectoryPageSchema, { description: 'Uma página, com o total da mesma consulta' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'patient.usage_limit_reached')
  directory(
    @Body({ schema: PatientDirectoryRequestSchema }) body: PatientDirectoryRequestParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PatientDirectoryPage> {
    return this.patients.directory(auth, meta.client, body);
  }

  @Get('recent')
  @ApiOperation({ operationId: 'listRecentPatients', summary: 'Últimos 20 cadastros abertos pelo próprio usuário' })
  @ResponseSchema(PatientRecentListSchema, { description: 'Do mais recente para o mais antigo' })
  @ApiProblems(...READ_PROBLEMS)
  recent(@CurrentAuth() auth: RequestAuth): Promise<PatientRecentList> {
    return this.patients.recent(auth);
  }

  @Post('duplicate-check')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('patients.write')
  @ApiOperation({
    operationId: 'checkPatientDuplicates',
    summary: 'Confere identificador repetido e provável duplicidade antes de salvar',
    description:
      '`exact`: mesmo CPF, CNS ou documento estrangeiro (cadastro bloqueado). `possible`: mesmo nome e nascimento, ' +
      'ou mesma data, mesma mãe e nome parecido (exige confirmação em `acknowledgedDuplicateIds`). Conta nos ' +
      'limites de busca (e, com identificador sem resultado, no limite diário de identificadores) e é auditada.',
  })
  @ResponseSchema(PatientDuplicateCheckResultSchema, { description: 'Candidatos' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'patient.usage_limit_reached')
  duplicateCheck(
    @Body({ schema: PatientDuplicateCheckRequestSchema }) body: DuplicateCheckInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PatientDuplicateCheckResult> {
    return this.patients.duplicateCheck(auth, meta.client, body);
  }

  @Post('cpf-lookup')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('patients.write')
  @ApiOperation({
    operationId: 'lookupPatientCpf',
    summary: 'Consulta o CPF para preencher o nome e a data de nascimento do cadastro (ADR-0012, ADR-0046)',
    description:
      'Só com o CPF, na Assertiva (finalidade 1) ou simulada fora de produção; a `birthDate` do pedido é opcional e ' +
      'não é usada. `matched: false` quando o CPF não foi encontrado. Só o nome e a data de nascimento da resposta ' +
      'são usados, e nada é guardado. Limite próprio por pessoa (20 por hora, 100 por dia); auditada sem o CPF. ' +
      '`patient.cpf_lookup_unavailable` (503): consulta desligada, fora do ar ou demorada; o cadastro segue à mão.',
  })
  @ResponseSchema(PatientCpfLookupResultSchema, { description: 'Resultado da consulta' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'patient.usage_limit_reached', 'patient.cpf_lookup_unavailable')
  cpfLookup(
    @Body({ schema: PatientCpfLookupRequestSchema }) body: CpfLookupInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PatientCpfLookupResult> {
    return this.patients.cpfLookup(auth, meta.client, body);
  }

  @Post()
  @RequirePermission('patients.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createPatient',
    summary: 'Cadastra uma pessoa, com responsáveis e consentimentos iniciais',
    description:
      'Uma transação: responsáveis já cadastrados ou novos, vínculos e consentimentos iniciais. Menor exige ' +
      'responsável legal (`patient.guardian_required`). A repetição com a mesma `Idempotency-Key` relê o cadastro ' +
      '(nenhum dado pessoal fica guardado na chave).',
  })
  @ResponseSchema(PatientSchema, { status: HttpStatus.CREATED, description: 'Cadastro criado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    ...IDENTIFIER_PROBLEMS,
    ...GUARDIAN_PROBLEMS,
    'consent.guardian_required',
    'consent.term_invalid',
    'conflict.idempotency',
  )
  create(
    @Body({ schema: PatientCreateRequestSchema }) body: PatientCreateRequestParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Patient> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.patients.create(auth, meta.client, body),
      { idOf: (p) => p.id, reload: (id) => this.patients.load(auth, id) },
    );
  }

  @Get(':id')
  @ApiOperation({
    operationId: 'getPatient',
    summary: 'Abre o cadastro (identificadores mascarados)',
    description:
      'Registra quem abriu (`patient.viewed`, no máximo um a cada 15 minutos), entra nos "últimos abertos" e conta ' +
      'no limite de cadastros diferentes por dia.',
  })
  @ResponseSchema(PatientSchema, { description: 'Cadastro' })
  @ApiProblems(...READ_PROBLEMS, 'validation_failed', 'resource.not_found', 'patient.usage_limit_reached')
  get(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Patient> {
    return this.patients.get(auth, meta.client, id);
  }

  @Patch(':id')
  @RequirePermission('patients.write')
  @ApiOperation({
    operationId: 'updatePatient',
    summary: 'Altera o cadastro (trava otimista por `version`)',
    description:
      'Só os campos enviados mudam; as exigências por papel valem para eles. `guardians` grava vínculos novos na ' +
      'mesma transação (obrigatório quando a nova data de nascimento torna a pessoa menor sem responsável legal).',
  })
  @ResponseSchema(PatientSchema, { description: 'Cadastro alterado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    ...IDENTIFIER_PROBLEMS,
    ...GUARDIAN_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'patient.inactive',
  )
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: PatientUpdateRequestSchema }) body: PatientUpdateRequestParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Patient> {
    return this.patients.update(auth, meta.client, id, body);
  }

  @Post(':id/reveal-identifiers')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('patients.identifiers.reveal')
  @ApiOperation({
    operationId: 'revealPatientIdentifiers',
    summary: 'Mostra o CPF, o CNS e o documento estrangeiro completos',
    description: 'Auditado (`patient.identifiers_revealed`) e limitado por hora e por dia por usuário. `no-store`.',
  })
  @ResponseSchema(PatientIdentifiersSchema, { description: 'Identificadores completos' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'patient.usage_limit_reached')
  revealIdentifiers(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PatientIdentifiers> {
    return this.patients.revealIdentifiers(auth, meta.client, id);
  }

  @Post(':id/inactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('patients.write')
  @ApiOperation({
    operationId: 'inactivatePatient',
    summary: 'Inativa o cadastro (sem exclusão); "duplicado" faz a unificação simples',
    description:
      'Duplicado: leva identificadores, vínculos e a interseção dos consentimentos para o cadastro correto. Não ' +
      'deixa menor sem responsável legal (`patient.last_legal_guardian`), salvo óbito.',
  })
  @ResponseSchema(PatientSchema, { description: 'Cadastro inativado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'patient.inactive',
    'patient.invalid_duplicate_target',
    'patient.last_legal_guardian',
    'appointment.invalid_transition',
  )
  inactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: PatientInactivateRequestSchema }) body: PatientInactivateRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Patient> {
    return this.patients.inactivate(auth, meta.client, id, body);
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('patients.write')
  @ApiOperation({
    operationId: 'reactivatePatient',
    summary: 'Reativa o cadastro (óbito só com `patients.write` em vínculo de rede)',
  })
  @ResponseSchema(PatientSchema, { description: 'Cadastro ativo' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: PatientReactivateRequestSchema }) body: PatientReactivateRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Patient> {
    return this.patients.reactivate(auth, meta.client, id, body);
  }

  // ---------------------------------------------------------------- responsáveis (4.2)

  @Post(':id/guardians')
  @RequirePermission('patients.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'linkPatientGuardian',
    summary: 'Vincula um responsável (pessoa já cadastrada ou cadastrada junto)',
    description: 'Responsável legal só nos parentescos e idades de 2.4.4; no máximo 4 ativos.',
  })
  @ResponseSchema(GuardianLinkSchema, { status: HttpStatus.CREATED, description: 'Vínculo criado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    ...IDENTIFIER_PROBLEMS,
    ...GUARDIAN_PROBLEMS,
    'resource.not_found',
    'patient.inactive',
    'conflict.idempotency',
  )
  linkGuardian(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: GuardianLinkRequestSchema }) body: GuardianLinkRequestParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<GuardianLink> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.patients.linkGuardian(auth, meta.client, id, body),
      { idOf: (link) => link.id, reload: (linkId) => this.patients.loadLink(auth, id, linkId) },
    );
  }

  @Patch(':id/guardians/:linkId')
  @RequirePermission('patients.write')
  @ApiOperation({ operationId: 'updatePatientGuardian', summary: 'Altera parentesco, legal e financeiro do vínculo' })
  @ResponseSchema(GuardianLinkSchema, { description: 'Vínculo alterado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'patient.inactive',
    'patient.guardian_invalid',
    'patient.last_legal_guardian',
  )
  updateGuardian(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('linkId', { schema: UuidSchema }) linkId: string,
    @Body({ schema: GuardianLinkUpdateRequestSchema }) body: GuardianLinkUpdateRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<GuardianLink> {
    return this.patients.updateGuardian(auth, meta.client, id, linkId, body);
  }

  @Post(':id/guardians/:linkId/end')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('patients.write')
  @ApiOperation({
    operationId: 'endPatientGuardian',
    summary: 'Encerra o vínculo (fica no histórico)',
    description: 'Não deixa menor sem responsável legal (`patient.last_legal_guardian`).',
  })
  @ResponseSchema(GuardianLinkSchema, { description: 'Vínculo encerrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'patient.last_legal_guardian')
  endGuardian(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('linkId', { schema: UuidSchema }) linkId: string,
    @Body({ schema: GuardianLinkEndRequestSchema }) body: GuardianLinkEndRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<GuardianLink> {
    return this.patients.endGuardian(auth, meta.client, id, linkId, body);
  }

  // ---------------------------------------------------------------- consentimentos (4.3)

  @Get(':id/consents')
  @ApiOperation({
    operationId: 'listPatientConsents',
    summary: 'Estado atual por finalidade e canal ("pode contatar?") e histórico',
  })
  @ResponseSchema(PatientConsentsSchema, { description: 'Consentimentos' })
  @ApiProblems(...READ_PROBLEMS, 'validation_failed', 'resource.not_found', 'patient.usage_limit_reached')
  async listConsents(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PatientConsents> {
    await this.patients.countView(auth, meta.client, id);
    return this.consents.list(auth, id);
  }

  @Post(':id/consents')
  @RequirePermission('patients.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'recordPatientConsent',
    summary: 'Registra autorização ou revogação (conjunto completo de canais depois do registro)',
    description:
      'Menor: só o responsável legal autoriza. Revogar é sempre aceito, também para pessoa inativa. Registros ' +
      'imutáveis.',
  })
  @ResponseSchema(ConsentEventSchema, { status: HttpStatus.CREATED, description: 'Registro gravado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'patient.inactive',
    'consent.guardian_required',
    'consent.term_invalid',
    'conflict.idempotency',
  )
  recordConsent(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ConsentRecordRequestSchema }) body: ConsentRecordRequestParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ConsentEvent> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.consents.record(auth, meta.client, id, body),
      { idOf: (event) => event.id, reload: (eventId) => this.consents.loadEvent(auth, id, eventId) },
    );
  }
}
