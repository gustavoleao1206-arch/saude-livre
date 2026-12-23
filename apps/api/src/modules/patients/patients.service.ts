import { randomUUIDv7 } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  classifyPatientQuery,
  type GuardianLink,
  type GuardianLinkEndRequest,
  type GuardianLinkRequestParsed,
  type GuardianLinkUpdateRequest,
  type GuardianRelationship,
  canRelationshipBeLegal,
  isLegalRelationshipValidFor,
  PATIENT_GUARDIANS_MAX,
  PATIENT_QUERY_HINT,
  PATIENT_RECENT_MAX,
  PATIENT_SEARCH_MAX_RESULTS,
  type Patient,
  type PatientCreateRequestParsed,
  type PatientDirectoryPage,
  type PatientDirectoryRequestParsed,
  type PatientDuplicateCandidate,
  PatientDuplicateCheckRequestSchema,
  type PatientCpfLookupResult,
  type PatientCpfLookupRequestSchema,
  type PatientDuplicateCheckResult,
  type PatientGuardianMatch,
  type PatientIdentifiers,
  type PatientInactivateRequest,
  type PatientListQueryParsed,
  type PatientPage,
  type PatientQueryClass,
  type PatientRecentList,
  type PatientReactivateRequest,
  type PatientSearchKind,
  type PatientSearchRequestParsed,
  type PatientSearchResult,
  type PatientUpdateRequestParsed,
} from '@sl/contracts';
import type { z } from 'zod';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { foreignDocumentValue, type PiiField } from '../../core/crypto/pii.js';
import { isUniqueViolation, violatedConstraintOf } from '../../core/db/db-errors.js';
import { joinSql, type Sql, sql } from '../../core/db/sql.js';
import { ProblemException, type ProblemFieldError } from '../../core/errors/problem.exception.js';
import { hasAt } from '../purchases/purchase-rules.js';
import {
  CPF_LOOKUP_PROVIDER,
  type CpfLookupAnswer,
  type CpfLookupProvider,
  CpfLookupUnavailableError,
} from './cpf-lookup/cpf-lookup.provider.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { IdentifierRevealService } from '../../core/usage/identifier-reveal.service.js';
import { type UsageCheck, UsageService } from '../../core/usage/usage.service.js';
import { ConsentsService } from './consents.service.js';
import {
  ageFacts,
  dateColumn,
  isoDateOf,
  nameColumns,
  type PersonField,
  type PersonState,
  roleFieldErrors,
} from './patient-rules.js';
import {
  type IdentifierProbe,
  type LinkRow,
  type PatientRow,
  PatientStore,
  UNIQUE_INDEX_FIELD,
} from './patient-store.js';

type CreateInput = PatientCreateRequestParsed;

/**
 * Opções internas da criação (não vêm da API). A importação de um sistema de origem (MIG-01, ADR-0023) cria o
 * cadastro sem o sexo, sem a data de nascimento, sem o telefone do adulto e sem o responsável do menor, que viram as
 * pendências que o cadastro já tem; o CPF do adulto, os identificadores em uso e a provável duplicidade valem como
 * na tela. `afterInsert` roda na mesma transação, depois da gravação (ex.: o código de origem).
 */
export interface PatientCreateOptions {
  readonly importOrigin?: 'suaerpweb';
  readonly afterInsert?: (tx: TenantTransactionClient, patientId: string) => Promise<void>;
}
export type DuplicateCheckInput = z.output<typeof PatientDuplicateCheckRequestSchema>;
export type CpfLookupInput = z.output<typeof PatientCpfLookupRequestSchema>;

/** (ADR-0012, ADR-0046) Cada consulta real à Assertiva é paga: contador próprio, por pessoa. */
const CPF_LOOKUP_LIMITS = [
  { windowHours: 1, max: 20 },
  { windowHours: 24, max: 100 },
] as const;
const CPF_LOOKUP_TIMEOUT_MS = 5_000;
type UpdateInput = PatientUpdateRequestParsed;
type GuardianInput = CreateInput['guardians'][number];
type NewPerson = NonNullable<GuardianInput['newGuardian']>;

/** Campos de pessoa do corpo (criação, responsável novo ou alteração parcial). */
type PersonPatch = Partial<
  Pick<
    CreateInput,
    | 'fullName'
    | 'socialName'
    | 'birthDate'
    | 'sex'
    | 'motherName'
    | 'motherUndeclared'
    | 'cpf'
    | 'cpfPending'
    | 'cns'
    | 'foreignDocument'
    | 'phones'
    | 'email'
    | 'address'
    | 'notes'
    | 'isPatient'
  >
>;

/** Vínculo a gravar (do corpo do cadastro, da alteração ou do `POST /guardians`). */
interface LinkPlan {
  /** Prefixo do caminho dos campos do vínculo (`guardians.0.` ou `''`). */
  readonly base: string;
  readonly guardianId: string;
  readonly newGuardian: NewPerson | null;
  readonly relationship: GuardianRelationship;
  readonly isLegal: boolean;
  readonly isFinancial: boolean;
}

type Outcome<T> = { readonly ok: T } | { readonly limited: number };

const END_REASON_MERGE = 'Unificação de cadastro duplicado';
const VIEW_AUDIT_INTERVAL_MS = 15 * 60_000;
/** Teto diário de buscas = limite por hora × 8 horas de atendimento (S4). */
const SEARCH_DAY_HOURS = 8;

/** Ordem do "tipo de busca" na auditoria (nunca o termo). */
const SEARCH_KIND: Record<string, PatientSearchKind> = {
  name: 'name',
  cpf_or_phone: 'cpf',
  cns: 'cns',
  phone: 'phone',
  foreign_document: 'foreign_document',
};

/** Nome exibido sem acento (ADR-0036): a chave do nome social, quando houver (o fim de `search_name`), ou a do civil. */
const SORT_KEY = sql`(CASE WHEN p.search_name <> p.name_key THEN substr(p.search_name, length(p.name_key) + 2) ELSE p.name_key END)`;

/** Colunas em que o termo procura: a própria pessoa (`p`) ou o responsável dela (`r`). */
interface PersonColumns {
  readonly searchName: Sql;
  readonly cpfIndex: Sql;
  readonly cnsIndex: Sql;
  readonly phone1: Sql;
  readonly phone2: Sql;
}
const PERSON: PersonColumns = {
  searchName: sql`p.search_name`,
  cpfIndex: sql`p.cpf_index`,
  cnsIndex: sql`p.cns_index`,
  phone1: sql`p.phone_1`,
  phone2: sql`p.phone_2`,
};
const GUARDIAN: PersonColumns = {
  searchName: sql`r.search_name`,
  cpfIndex: sql`r.cpf_index`,
  cnsIndex: sql`r.cns_index`,
  phone1: sql`r.phone_1`,
  phone2: sql`r.phone_2`,
};
const hasAllWords = (column: Sql, words: readonly string[]): Sql =>
  joinSql(
    words.map((w) => sql`${column} LIKE ${`%${w}%`}`),
    ' AND ',
  );

const fieldError = (path: string, message: string): ProblemFieldError => ({ path, message });
const validation = (errors: ProblemFieldError[]) => new ProblemException('validation_failed', { errors });

/** Colunas de pessoa (sem identificadores) a partir dos campos ENVIADOS. */
function personColumns(p: PersonPatch) {
  const d: {
    isPatient?: boolean;
    fullName?: string;
    socialName?: string | null;
    birthDate?: Date | null;
    sex?: string | null;
    motherName?: string | null;
    motherUndeclared?: boolean;
    cpfPending?: boolean;
    phone1?: string | null;
    phone1Whatsapp?: boolean;
    phone2?: string | null;
    phone2Whatsapp?: boolean;
    email?: string | null;
    postalCode?: string | null;
    street?: string | null;
    number?: string | null;
    complement?: string | null;
    district?: string | null;
    city?: string | null;
    uf?: string | null;
    notes?: string | null;
  } = {};
  if (p.isPatient !== undefined) d.isPatient = p.isPatient;
  if (p.fullName !== undefined) d.fullName = p.fullName;
  if (p.socialName !== undefined) d.socialName = p.socialName ?? null;
  if (p.birthDate !== undefined) d.birthDate = p.birthDate === null ? null : dateColumn(p.birthDate);
  if (p.sex !== undefined) d.sex = p.sex ?? null;
  if (p.motherName !== undefined) {
    d.motherName = p.motherName ?? null;
    if (p.motherName) d.motherUndeclared = false;
  }
  if (p.motherUndeclared !== undefined) {
    d.motherUndeclared = p.motherUndeclared;
    if (p.motherUndeclared) d.motherName = null;
  }
  if (p.cpfPending !== undefined) d.cpfPending = p.cpfPending;
  if (p.phones !== undefined) {
    d.phone1 = p.phones[0]?.number ?? null;
    d.phone1Whatsapp = p.phones[0]?.whatsapp ?? false;
    d.phone2 = p.phones[1]?.number ?? null;
    d.phone2Whatsapp = p.phones[1]?.whatsapp ?? false;
  }
  if (p.email !== undefined) d.email = p.email ?? null;
  if (p.address !== undefined) {
    const a = p.address ?? {};
    d.postalCode = a.postalCode ?? null;
    d.street = a.street ?? null;
    d.number = a.number ?? null;
    d.complement = a.complement ?? null;
    d.district = a.district ?? null;
    d.city = a.city ?? null;
    d.uf = a.uf ?? null;
  }
  if (p.notes !== undefined) d.notes = p.notes ?? null;
  return d;
}

/** Estado de uma pessoa nova para as exigências por papel. */
const newPersonState = (p: PersonPatch, isPatient: boolean): PersonState => ({
  isPatient,
  birthDate: p.birthDate ?? null,
  sex: p.sex ?? null,
  hasCpf: typeof p.cpf === 'string',
  cpfPending: p.cpfPending === true,
  hasForeignDocument: Boolean(p.foreignDocument),
  phoneCount: p.phones?.length ?? 0,
});

/**
 * Cadastro único de pessoas da rede (M02 2.4): busca com limites, abertura auditada, cadastro com
 * responsáveis e consentimentos na mesma transação, alteração com trava otimista, "mostrar
 * completo", inativação (com a unificação simples de duplicados), reativação e vínculos de
 * responsável. Toda escrita trava as pessoas envolvidas em ordem fixa e é auditada na mesma
 * transação, sem o nome nem os documentos da pessoa (2.4.11).
 */
@Injectable()
export class PatientsService {
  constructor(
    private readonly db: TenantDb,
    private readonly store: PatientStore,
    private readonly consents: ConsentsService,
    private readonly usage: UsageService,
    private readonly reveals: IdentifierRevealService,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    @Inject(CPF_LOOKUP_PROVIDER) private readonly cpfProvider: CpfLookupProvider,
  ) {}

  // ================================================================ busca e leitura

  /** Até 50, sem página seguinte; limites por usuário; auditado com o tipo e a quantidade (2.4.9). */
  async search(auth: RequestAuth, client: ClientInfo, input: PatientSearchRequestParsed): Promise<PatientSearchResult> {
    const today = this.store.today(auth);
    const tenantId = auth.session.tenantId;
    const ref = { tenantId, userId: auth.user.id };
    const queryClass = input.foreignDocument ? null : classifyPatientQuery(input.query ?? '');
    if (queryClass?.kind === 'invalid') throw validation([fieldError('query', 'Termo de busca inválido')]);
    const kind: PatientSearchKind = queryClass ? SEARCH_KIND[queryClass.kind]! : 'foreign_document';
    // Telefone também conta como consulta por identificador (S4): testar números sem resultado
    // tem o mesmo limite diário do CPF.
    const byIdentifier = kind !== 'name';

    const outcome = await this.db.run(async (tx): Promise<Outcome<PatientSearchResult>> => {
      const refused = await this.consumeLookup(tx, auth, client, byIdentifier);
      if (refused) return refused;

      const filters: Sql[] = [];
      if (!input.includeInactive) filters.push(sql`p.status = 'active'`);
      if (input.birthDate) filters.push(sql`p.birth_date = ${input.birthDate}::date`);
      let match: Sql;
      let order: Sql = sql`coalesce(p.social_name, p.full_name), p.id`;
      if (input.foreignDocument) {
        match = sql`p.foreign_doc_index = ${this.store.indexOf('foreign_document', tenantId, foreignDocumentValue(input.foreignDocument))}`;
      } else {
        match = this.personMatch(PERSON, queryClass!, tenantId);
        if (queryClass!.kind === 'name') {
          const joined = queryClass!.terms.join(' ');
          order = sql`(p.search_name LIKE ${`${joined}%`}) DESC, similarity(p.search_name, ${joined}) DESC, coalesce(p.social_name, p.full_name), p.id`;
        }
      }
      const where = joinSql([match, ...filters], ' AND ');
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT p.id FROM patients p WHERE ${where} ORDER BY ${order} LIMIT ${PATIENT_SEARCH_MAX_RESULTS + 1}`;
      const truncated = rows.length > PATIENT_SEARCH_MAX_RESULTS;
      const items = await this.store.listItems(
        tx,
        rows.slice(0, PATIENT_SEARCH_MAX_RESULTS).map((r) => r.id),
        today,
      );
      if (byIdentifier && items.length === 0) await this.usage.record(tx, ref, 'identifier_miss');
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.searched',
          entityType: 'patient',
          entityLabel: null,
          changes: {
            kind,
            results: items.length,
            truncated,
            includeInactive: input.includeInactive,
            dateFilter: input.birthDate !== undefined,
          },
        },
        tx,
      );
      return { ok: { items, truncated } };
    });
    return unwrap(outcome);
  }

  /**
   * ADR-0036: a lista completa da rede (`patients.list`), em páginas numeradas, pelo nome exibido sem acento: a chave do
   * nome social, quando houver (o fim de `search_name`, ver `nameColumns`), ou a do nome civil (`name_key`). Cada
   * página conta uma busca no limite de buscas e grava `patient.listed`, sem nomes; o filtro de unidade e a letra
   * entram na auditoria só como "houve filtro". O paciente é da rede: o filtro de unidade aceita qualquer unidade dela;
   * a de outra rede é recusada igual a uma inexistente (C-10), antes de contar no limite.
   */
  async list(auth: RequestAuth, client: ClientInfo, query: PatientListQueryParsed): Promise<PatientPage> {
    const today = this.store.today(auth);
    const outcome = await this.db.run(async (tx): Promise<Outcome<PatientPage>> => {
      await this.assertRegisteredUnit(tx, query.registeredUnitId);
      const refused = await this.consumeLookup(tx, auth, client, false);
      if (refused) return refused;

      const where = this.listFilters(query);
      const [counted] = await tx.$queryRaw<
        { total: bigint }[]
      >`SELECT count(*) AS total FROM patients p WHERE ${where}`;
      const total = Number(counted?.total ?? 0);
      const offset = (query.page - 1) * query.pageSize;
      const rows =
        offset < total
          ? await tx.$queryRaw<{ id: string }[]>`
              SELECT p.id FROM patients p WHERE ${where}
              ORDER BY ${SORT_KEY}, p.id LIMIT ${query.pageSize} OFFSET ${offset}`
          : [];
      const items = await this.store.listItems(
        tx,
        rows.map((r) => r.id),
        today,
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.listed',
          entityType: 'patient',
          entityLabel: null,
          changes: {
            page: query.page,
            pageSize: query.pageSize,
            results: items.length,
            total,
            status: query.status,
            unitFilter: query.registeredUnitId !== undefined,
            initialFilter: query.initial !== undefined,
          },
        },
        tx,
      );
      return { ok: { items, total, page: query.page, pageSize: query.pageSize } };
    });
    return unwrap(outcome);
  }

  /**
   * (ADR-0073) A lista com a busca junto: o termo opcional, os filtros da lista e o total saem da MESMA consulta, então a
   * contagem e a página nunca discordam. O termo procura a pessoa e, depois dela, quem tem um responsável com vínculo
   * ativo que casa (ou, no menor, o nome da mãe escrito na ficha); o item diz por quem veio.
   *
   * Quem só tem `patients.read` precisa do termo e recebe até 50, sem página seguinte, como em `search`. Vale o mesmo
   * limite de buscas e a mesma auditoria: `patient.searched` com termo, `patient.listed` sem; nunca o termo nem nomes.
   */
  async directory(
    auth: RequestAuth,
    client: ClientInfo,
    input: PatientDirectoryRequestParsed,
  ): Promise<PatientDirectoryPage> {
    const today = this.store.today(auth);
    const tenantId = auth.session.tenantId;
    const unitId = auth.requestUnitId ?? auth.activeUnitId;
    const fullList = unitId !== null && hasAt(auth.grants, unitId, 'patients.list');
    const term = input.query ? classifyPatientQuery(input.query) : null;
    if (term?.kind === 'invalid' || (!term && !fullList)) throw validation([fieldError('query', PATIENT_QUERY_HINT)]);
    if (!fullList && input.page > 1)
      throw validation([fieldError('page', 'A busca não tem página seguinte. Refine o termo.')]);
    const byIdentifier = term !== null && term.kind !== 'name';

    const outcome = await this.db.run(async (tx): Promise<Outcome<PatientDirectoryPage>> => {
      await this.assertRegisteredUnit(tx, input.registeredUnitId);
      const refused = await this.consumeLookup(tx, auth, client, byIdentifier);
      if (refused) return refused;

      const own = term ? this.personMatch(PERSON, term, tenantId) : sql`TRUE`;
      const match = term ? sql`(${own} OR ${this.guardianMatch(term, tenantId, today)})` : own;
      const prefix = term?.kind === 'name' ? sql`(${SORT_KEY} LIKE ${`${term.terms.join(' ')}%`})` : sql`FALSE`;
      const limit = fullList ? input.pageSize : PATIENT_SEARCH_MAX_RESULTS;
      const [found] = await tx.$queryRaw<{ total: bigint; ids: string[] | null; own: boolean[] | null }[]>`
        WITH found AS MATERIALIZED (
          SELECT p.id, coalesce(${own}, FALSE) AS own, ${prefix} AS prefix, ${SORT_KEY} AS sort_key
          FROM patients p WHERE ${this.listFilters(input)} AND ${match}
        ), page AS (
          SELECT id, own, row_number() OVER (ORDER BY own DESC, prefix DESC, sort_key, id) AS position
          FROM found ORDER BY position LIMIT ${limit} OFFSET ${(input.page - 1) * input.pageSize}
        )
        SELECT (SELECT count(*) FROM found) AS total,
               array_agg(id::text ORDER BY position) AS ids, array_agg(own ORDER BY position) AS own
        FROM page`;
      const ids = found?.ids ?? [];
      const matching = Number(found?.total ?? 0);
      const truncated = !fullList && matching > ids.length;
      const total = truncated ? ids.length : matching;
      const others = ids.filter((_, i) => !found!.own![i]);
      const items = await this.store.directoryItems(
        tx,
        ids,
        today,
        term ? await this.guardianMatches(tx, term, tenantId, others) : undefined,
      );
      if (byIdentifier && matching === 0) {
        await this.usage.record(tx, { tenantId, userId: auth.user.id }, 'identifier_miss');
      }
      const filters = { unitFilter: input.registeredUnitId !== undefined, initialFilter: input.initial !== undefined };
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: term ? 'patient.searched' : 'patient.listed',
          entityType: 'patient',
          entityLabel: null,
          changes: term
            ? {
                kind: SEARCH_KIND[term.kind]!,
                results: items.length,
                truncated,
                includeInactive: input.status !== 'active',
                dateFilter: false,
                page: input.page,
                total,
                throughGuardian: others.length,
                ...filters,
              }
            : {
                page: input.page,
                pageSize: input.pageSize,
                results: items.length,
                total,
                status: input.status,
                ...filters,
              },
        },
        tx,
      );
      return { ok: { items, total, page: input.page, pageSize: input.pageSize, truncated } };
    });
    return unwrap(outcome);
  }

  /** Os filtros da lista (situação, unidade do cadastro e inicial do nome exibido). */
  private listFilters(query: Pick<PatientListQueryParsed, 'status' | 'registeredUnitId' | 'initial'>): Sql {
    const filters: Sql[] = [sql`TRUE`];
    if (query.status !== 'all') filters.push(sql`p.status = ${query.status}`);
    if (query.registeredUnitId) filters.push(sql`p.registered_unit_id = ${query.registeredUnitId}::uuid`);
    if (query.initial) filters.push(sql`${SORT_KEY} LIKE ${`${query.initial.toLowerCase()}%`}`);
    return joinSql(filters, ' AND ');
  }

  /** O paciente é da rede: vale qualquer unidade dela; a de outra rede é recusada igual a uma inexistente (C-10). */
  private async assertRegisteredUnit(tx: TenantTransactionClient, unitId: string | undefined): Promise<void> {
    if (unitId && !(await tx.unit.findFirst({ where: { id: unitId }, select: { id: true } })))
      throw validation([fieldError('registeredUnitId', 'Unidade não encontrada')]);
  }

  /** O termo casa com a pessoa das colunas dadas: todas as palavras do nome, ou o identificador completo. */
  private personMatch(columns: PersonColumns, term: PatientQueryClass, tenantId: string): Sql {
    const byPhone = (phone: string) => sql`(${columns.phone1} = ${phone} OR ${columns.phone2} = ${phone})`;
    switch (term.kind) {
      case 'name':
        return sql`(${hasAllWords(columns.searchName, term.terms)})`;
      case 'cpf_or_phone': {
        const byCpf = sql`${columns.cpfIndex} = ${this.store.indexOf('cpf', tenantId, term.cpf)}`;
        return term.phone ? sql`(${byCpf} OR ${byPhone(term.phone)})` : byCpf;
      }
      case 'cns':
        return sql`${columns.cnsIndex} = ${this.store.indexOf('cns', tenantId, term.cns)}`;
      case 'phone':
        return byPhone(term.phone);
      case 'invalid':
        throw validation([fieldError('query', PATIENT_QUERY_HINT)]);
    }
  }

  /** Quem tem um responsável com vínculo ATIVO que casa com o termo ou, no menor, o nome da mãe escrito na ficha. */
  private guardianMatch(term: PatientQueryClass, tenantId: string, today: string): Sql {
    const linked = sql`p.id IN (
      SELECT g.patient_id FROM patient_guardians g
      JOIN patients r ON r.tenant_id = g.tenant_id AND r.id = g.guardian_id
      WHERE g.ended_at IS NULL AND ${this.personMatch(GUARDIAN, term, tenantId)})`;
    if (term.kind !== 'name') return linked;
    const mother = hasAllWords(sql`p.mother_key`, term.terms);
    return sql`(${linked} OR (p.birth_date > (${today}::date - interval '18 years') AND ${mother}))`;
  }

  /** Por quem vieram estas pessoas: o responsável que casa (o legal primeiro) ou a mãe escrita na ficha. */
  private async guardianMatches(
    tx: TenantTransactionClient,
    term: PatientQueryClass,
    tenantId: string,
    ids: readonly string[],
  ): Promise<Map<string, PatientGuardianMatch>> {
    const matches = new Map<string, PatientGuardianMatch>();
    if (ids.length === 0) return matches;
    const links = await tx.$queryRaw<
      { patientId: string; relationship: GuardianRelationship; isLegal: boolean; displayName: string }[]
    >`
      SELECT DISTINCT ON (g.patient_id) g.patient_id AS "patientId", g.relationship, g.is_legal AS "isLegal",
             coalesce(r.social_name, r.full_name) AS "displayName"
      FROM patient_guardians g JOIN patients r ON r.tenant_id = g.tenant_id AND r.id = g.guardian_id
      WHERE g.patient_id = ANY(${[...ids]}::uuid[]) AND g.ended_at IS NULL
        AND ${this.personMatch(GUARDIAN, term, tenantId)}
      ORDER BY g.patient_id, g.is_legal DESC, g.created_at, g.id`;
    for (const { patientId, ...link } of links) matches.set(patientId, { source: 'guardian', ...link });
    const byMother = ids.filter((id) => !matches.has(id));
    if (byMother.length > 0) {
      const mothers = await tx.patient.findMany({
        where: { id: { in: byMother } },
        select: { id: true, motherName: true },
      });
      for (const m of mothers)
        if (m.motherName) matches.set(m.id, { source: 'mother_on_record', displayName: m.motherName });
    }
    return matches;
  }

  /** Últimos 20 cadastros abertos pelo próprio usuário. */
  async recent(auth: RequestAuth): Promise<PatientRecentList> {
    const today = this.store.today(auth);
    return this.db.run(async (tx) => {
      const rows = await tx.patientRecentView.findMany({
        where: { userId: auth.user.id },
        select: { patientId: true },
        orderBy: [{ viewedAt: 'desc' }, { patientId: 'asc' }],
        take: PATIENT_RECENT_MAX,
      });
      return {
        items: await this.store.listItems(
          tx,
          rows.map((r) => r.patientId),
          today,
        ),
      };
    });
  }

  /**
   * Abre o cadastro: conta no limite de cadastros diferentes por dia, entra nos "últimos abertos" e
   * grava `patient.viewed` (no máximo um a cada 15 minutos por usuário e pessoa).
   */
  async get(auth: RequestAuth, client: ClientInfo, id: string): Promise<Patient> {
    const today = this.store.today(auth);
    const tenantId = auth.session.tenantId;
    const outcome = await this.db.run(async (tx): Promise<Outcome<Patient>> => {
      const exists = await tx.patient.findUnique({ where: { id }, select: { id: true } });
      if (!exists) throw new ProblemException('resource.not_found');
      const limits = await this.limits(tx, tenantId);
      const ref = { tenantId, userId: auth.user.id };
      const views = await this.usage.consumeDistinct(tx, ref, 'patient_view', id, limits.patientViewsPerDay);
      if (!views.allowed) return this.limitReached(tx, auth, client, 'patient_view', views);
      const now = this.clock.now();
      await tx.patientRecentView.upsert({
        where: { tenantId_userId_patientId: { tenantId, userId: auth.user.id, patientId: id } },
        create: { tenantId, userId: auth.user.id, patientId: id, viewedAt: now },
        update: { viewedAt: now },
      });
      await tx.$executeRaw`
        DELETE FROM patient_recent_views
        WHERE user_id = ${auth.user.id}::uuid AND patient_id NOT IN (
          SELECT patient_id FROM patient_recent_views WHERE user_id = ${auth.user.id}::uuid
          ORDER BY viewed_at DESC, patient_id LIMIT ${PATIENT_RECENT_MAX})`;
      const recentlyAudited = await tx.auditEvent.findFirst({
        where: {
          action: 'patient.viewed',
          actorUserId: auth.user.id,
          entityType: 'patient',
          entityId: id,
          occurredAt: { gt: new Date(now.getTime() - VIEW_AUDIT_INTERVAL_MS) },
        },
        select: { id: true },
      });
      if (!recentlyAudited) {
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'patient.viewed',
            entityType: 'patient',
            entityId: id,
            entityLabel: null,
          },
          tx,
        );
      }
      return { ok: await this.store.view(tx, id, today) };
    });
    return unwrap(outcome);
  }

  /**
   * Leituras do cadastro fora do `GET /patients/:id` (consentimentos) também contam no limite de
   * cadastros diferentes abertos por dia (S10). Não grava "últimos abertos" nem `patient.viewed`.
   */
  async countView(auth: RequestAuth, client: ClientInfo, id: string): Promise<void> {
    const tenantId = auth.session.tenantId;
    const outcome = await this.db.run(async (tx): Promise<Outcome<true>> => {
      const exists = await tx.patient.findUnique({ where: { id }, select: { id: true } });
      if (!exists) throw new ProblemException('resource.not_found');
      const limits = await this.limits(tx, tenantId);
      const views = await this.usage.consumeDistinct(
        tx,
        { tenantId, userId: auth.user.id },
        'patient_view',
        id,
        limits.patientViewsPerDay,
      );
      if (!views.allowed) return this.limitReached(tx, auth, client, 'patient_view', views);
      return { ok: true };
    });
    unwrap(outcome);
  }

  /** Releitura sem efeitos (repetição idempotente e respostas das escritas). */
  async load(auth: RequestAuth, id: string): Promise<Patient> {
    const today = this.store.today(auth);
    return this.db.run((tx) => this.store.view(tx, id, today));
  }

  /** Releitura de um vínculo desta pessoa (repetição idempotente do `POST /guardians`). */
  async loadLink(auth: RequestAuth, patientId: string, linkId: string): Promise<GuardianLink> {
    const today = this.store.today(auth);
    return this.db.run(async (tx) => {
      await this.store.findLink(tx, patientId, linkId);
      return this.store.linkView(tx, linkId, today);
    });
  }

  /**
   * Mesmo identificador (bloqueio) e provável duplicidade (confirmação), antes de salvar. Conta
   * como busca (limite por hora e por dia) e, com identificador sem resultado, no limite diário de
   * identificadores; auditada como `patient.searched` (`duplicate_check`), nunca com o termo (S1).
   */
  async duplicateCheck(
    auth: RequestAuth,
    client: ClientInfo,
    parsed: DuplicateCheckInput,
  ): Promise<PatientDuplicateCheckResult> {
    const ids = { cpf: parsed.cpf ?? null, cns: parsed.cns ?? null, foreignDocument: parsed.foreignDocument ?? null };
    const byIdentifier = Boolean(ids.cpf || ids.cns || ids.foreignDocument);
    const outcome = await this.db.run(async (tx): Promise<Outcome<PatientDuplicateCheckResult>> => {
      const refused = await this.consumeLookup(tx, auth, client, byIdentifier);
      if (refused) return refused;
      const exact = await this.store.exactCandidate(tx, auth.session.tenantId, ids, parsed.excludeId);
      const probe = {
        ...nameColumns({ fullName: parsed.fullName, socialName: null, motherName: parsed.motherName ?? null }),
        birthDate: parsed.birthDate ?? null,
      };
      const possible = (
        await this.store.possibleDuplicates(tx, probe, parsed.excludeId ? [parsed.excludeId] : [])
      ).filter((c) => c.id !== exact?.id);
      if (byIdentifier && !exact) {
        await this.usage.record(tx, { tenantId: auth.session.tenantId, userId: auth.user.id }, 'identifier_miss');
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.searched',
          entityType: 'patient',
          entityLabel: null,
          changes: {
            kind: 'duplicate_check',
            results: possible.length + (exact ? 1 : 0),
            truncated: false,
            includeInactive: true,
            dateFilter: parsed.birthDate !== undefined && parsed.birthDate !== null,
          },
        },
        tx,
      );
      return { ok: { exact, possible } };
    });
    return unwrap(outcome);
  }

  /**
   * (ADR-0012, ADR-0046, ADR-0047, ADR-0048) Consulta o CPF no fornecedor, fora da transação. Só o CPF sai do servidor: a data
   * de nascimento, se vier de uma aba antiga, não é usada. Limite próprio; a auditoria guarda só o resultado e a fonte,
   * nunca o CPF, o nascimento, o nome, o sexo, a mãe, os telefones, o e-mail ou o endereço.
   */
  async cpfLookup(auth: RequestAuth, client: ClientInfo, input: CpfLookupInput): Promise<PatientCpfLookupResult> {
    const source = this.cpfProvider.source;
    if (source === null) throw new ProblemException('patient.cpf_lookup_unavailable');
    const ref = { tenantId: auth.session.tenantId, userId: auth.user.id };
    unwrap(
      await this.db.run(async (tx): Promise<Outcome<true>> => {
        const check = await this.usage.consume(tx, ref, 'cpf_lookup', CPF_LOOKUP_LIMITS);
        if (!check.allowed) return this.limitReached(tx, auth, client, 'cpf_lookup', check);
        return { ok: true };
      }),
    );
    let answer: CpfLookupAnswer | null = null;
    try {
      answer = await this.cpfProvider.lookup({ cpf: input.cpf }, AbortSignal.timeout(CPF_LOOKUP_TIMEOUT_MS));
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      if (!(error instanceof CpfLookupUnavailableError) && !timedOut) throw error;
    }
    await this.db.run((tx) =>
      this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.searched',
          entityType: 'patient',
          entityLabel: null,
          changes: {
            kind: 'cpf_lookup',
            result: answer === null ? 'unavailable' : answer.matched ? 'matched' : 'not_matched',
            source,
          },
        },
        tx,
      ),
    );
    if (answer === null) throw new ProblemException('patient.cpf_lookup_unavailable');
    return answer.matched
      ? {
          matched: true,
          fullName: answer.fullName,
          socialName: answer.socialName,
          birthDate: answer.birthDate,
          situation: answer.situation,
          sex: answer.sex,
          motherName: answer.motherName,
          phones: [...answer.phones],
          email: answer.email,
          address: answer.address,
          source,
        }
      : {
          matched: false,
          fullName: null,
          socialName: null,
          birthDate: null,
          situation: null,
          sex: null,
          motherName: null,
          phones: [],
          email: null,
          address: null,
          source,
        };
  }

  /** "Mostrar completo": exige a permissão própria (no controller), é auditado e limitado. */
  async revealIdentifiers(auth: RequestAuth, client: ClientInfo, id: string): Promise<PatientIdentifiers> {
    const outcome = await this.db.run(async (tx): Promise<Outcome<PatientIdentifiers>> => {
      const row = await this.store.requireRow(tx, id);
      const limited = await this.reveals.consume(tx, auth, client);
      if (limited) return limited;
      const revealed = this.store.reveal(row);
      const fields = [
        ...(revealed.cpf ? ['cpf'] : []),
        ...(revealed.cns ? ['cns'] : []),
        ...(revealed.foreignDocument ? ['foreignDocument'] : []),
      ];
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.identifiers_revealed',
          entityType: 'patient',
          entityId: id,
          entityLabel: null,
          changes: { fields },
        },
        tx,
      );
      return { ok: revealed };
    });
    return unwrap(outcome);
  }

  // ================================================================ cadastro

  async create(
    auth: RequestAuth,
    client: ClientInfo,
    input: CreateInput,
    options: PatientCreateOptions = {},
  ): Promise<Patient> {
    const today = this.store.today(auth);
    const tenantId = auth.session.tenantId;
    const mainId = randomUUIDv7();
    const plans: LinkPlan[] = input.guardians.map((g, i) => ({
      base: `guardians.${i}.`,
      guardianId: g.guardianId ?? randomUUIDv7(),
      newGuardian: g.newGuardian ?? null,
      relationship: g.relationship,
      isLegal: g.isLegal,
      isFinancial: g.isFinancial,
    }));

    // 2. Exigências por papel (dependem da data de hoje no fuso da unidade). Na importação, o que falta vira pendência.
    const relaxed = (e: { path: string }) =>
      options.importOrigin !== undefined &&
      (e.path === 'sex' || e.path === 'phones' || (e.path === 'birthDate' && !input.birthDate));
    const errors = [
      ...roleFieldErrors(newPersonState(input, input.isPatient), {
        today,
        isLegalGuardian: false,
        changed: null,
      }).filter((e) => !relaxed(e)),
      ...plans.flatMap((plan) =>
        plan.newGuardian
          ? roleFieldErrors(newPersonState(plan.newGuardian, plan.newGuardian.isPatient), {
              today,
              isLegalGuardian: plan.isLegal,
              changed: null,
              base: `${plan.base}newGuardian.`,
            })
          : [],
      ),
    ];
    if (errors.length > 0) throw validation(errors);

    const probes: IdentifierProbe[] = [
      { base: '', cpf: input.cpf, cns: input.cns, foreignDocument: input.foreignDocument },
      ...plans.flatMap((plan) =>
        plan.newGuardian
          ? [
              {
                base: `${plan.base}newGuardian.`,
                cpf: plan.newGuardian.cpf,
                cns: plan.newGuardian.cns,
                foreignDocument: plan.newGuardian.foreignDocument,
              },
            ]
          : [],
      ),
    ];

    try {
      return await this.db.run(async (tx) => {
        // 3. Responsáveis (travados em ordem fixa).
        const existing = plans.filter((p) => !p.newGuardian).map((p) => p.guardianId);
        await this.store.lock(tx, existing);
        const minor = ageFacts(input.birthDate ?? null, today).isMinor;
        if (
          minor &&
          !options.importOrigin &&
          !plans.some((p) => p.isLegal && isLegalRelationshipValidFor(p.relationship, true))
        ) {
          throw new ProblemException('patient.guardian_required');
        }
        await this.checkLinks(tx, { id: mainId, birthDate: input.birthDate ?? null }, plans, [], today);
        // 4. Identificador já cadastrado na rede, só depois das regras baratas: um cadastro que
        // falharia por outro motivo não serve de consulta de CPF (S1).
        await this.store.assertIdentifiersFree(tx, tenantId, probes);
        // 5. Provável duplicidade das pessoas novas do corpo.
        const acknowledged = await this.assertNoUnacknowledgedDuplicates(
          tx,
          [input, ...plans.flatMap((p) => (p.newGuardian ? [p.newGuardian] : []))],
          input.acknowledgedDuplicateIds,
          existing,
        );
        // 6. Gravação: responsáveis novos, a pessoa, os vínculos e os consentimentos.
        for (const plan of plans) {
          if (plan.newGuardian) await this.insertPerson(tx, auth, client, plan.guardianId, plan.newGuardian, today);
        }
        await this.insertPerson(tx, auth, client, mainId, input, today, {
          guardians: plans.length,
          consents: input.initialConsents.length,
          acknowledgedDuplicates: acknowledged.length,
          ...(options.importOrigin ? { origin: options.importOrigin } : {}),
        });
        for (const plan of plans) await this.insertLink(tx, auth, client, mainId, plan);
        await this.consents.recordInitial(
          tx,
          auth,
          client,
          mainId,
          input.initialConsents,
          (index) => plans[index]?.guardianId,
          today,
        );
        if (acknowledged.length > 0) await this.auditAcknowledged(tx, auth, client, mainId, acknowledged);
        if (options.afterInsert) await options.afterInsert(tx, mainId);
        return this.store.view(tx, mainId, today);
      });
    } catch (error) {
      throw await this.raceToProblem(error, tenantId, probes);
    }
  }

  // ================================================================ alteração

  async update(auth: RequestAuth, client: ClientInfo, id: string, input: UpdateInput): Promise<Patient> {
    const today = this.store.today(auth);
    const tenantId = auth.session.tenantId;
    const { version, guardians, acknowledgedDuplicateIds, ...patch } = input;
    const plans: LinkPlan[] = (guardians ?? []).map((g, i) => ({
      base: `guardians.${i}.`,
      guardianId: g.guardianId ?? randomUUIDv7(),
      newGuardian: g.newGuardian ?? null,
      relationship: g.relationship,
      isLegal: g.isLegal,
      isFinancial: g.isFinancial,
    }));
    const probes: IdentifierProbe[] = [
      { base: '', cpf: patch.cpf, cns: patch.cns, foreignDocument: patch.foreignDocument },
    ];

    try {
      return await this.db.run(async (tx) => {
        await this.store.lock(tx, [id, ...plans.filter((p) => !p.newGuardian).map((p) => p.guardianId)]);
        const row = await this.store.requireRow(tx, id);
        assertVersion(row, version);
        if (row.status !== 'active') throw new ProblemException('patient.inactive');

        const current = this.store.reveal(row);
        const changed = changedFields(row, current, patch);
        const merged = mergedState(row, current, patch);
        const dependents = await this.store.activeDependentLinks(tx, id);
        const errors = [
          ...roleFieldErrors(merged, {
            today,
            isLegalGuardian: dependents.some((l) => l.isLegal),
            changed,
          }),
          ...plans.flatMap((plan) =>
            plan.newGuardian
              ? roleFieldErrors(newPersonState(plan.newGuardian, plan.newGuardian.isPatient), {
                  today,
                  isLegalGuardian: plan.isLegal,
                  changed: null,
                  base: `${plan.base}newGuardian.`,
                })
              : [],
          ),
        ];
        if (errors.length > 0) throw validation(errors);

        if (changed.has('birthDate') && merged.birthDate === null) {
          const legalLinks = await tx.patientGuardian.count({ where: { patientId: id, endedAt: null, isLegal: true } });
          if (legalLinks > 0) {
            throw validation([
              fieldError(
                'birthDate',
                'Quem tem responsável legal precisa da data de nascimento (regra de menor de idade)',
              ),
            ]);
          }
        }
        const idsChanged = {
          cpf: changed.has('cpf') ? patch.cpf : undefined,
          cns: changed.has('cns') ? patch.cns : undefined,
          foreignDocument: changed.has('foreignDocument') ? patch.foreignDocument : undefined,
        };
        await this.store.assertIdentifiersFree(
          tx,
          tenantId,
          [
            { base: '', ...idsChanged },
            ...plans.flatMap((plan) =>
              plan.newGuardian
                ? [
                    {
                      base: `${plan.base}newGuardian.`,
                      cpf: plan.newGuardian.cpf,
                      cns: plan.newGuardian.cns,
                      foreignDocument: plan.newGuardian.foreignDocument,
                    },
                  ]
                : [],
            ),
          ],
          id,
        );

        const links = await this.store.activeGuardianLinks(tx, id);
        if (plans.length > 0) await this.checkLinks(tx, { id, birthDate: merged.birthDate }, plans, links, today);
        if (changed.has('birthDate') && ageFacts(merged.birthDate, today).isMinor) {
          const hasLegal =
            this.store.hasEffectiveLegal(links, merged.birthDate, today) ||
            plans.some((p) => p.isLegal && isLegalRelationshipValidFor(p.relationship, true));
          if (!hasLegal) {
            throw new ProblemException('patient.guardian_required', {
              errors: [
                fieldError('guardians', 'Com esta data a pessoa é menor de idade: informe o responsável legal junto'),
              ],
            });
          }
        }
        const acknowledged = await this.assertNoUnacknowledgedDuplicates(
          tx,
          plans.flatMap((p) => (p.newGuardian ? [p.newGuardian] : [])),
          acknowledgedDuplicateIds ?? [],
          [id, ...links.map((l) => l.guardianId)],
        );

        // Nada a gravar: recusa sem devolver o cadastro (uma "alteração" vazia não pode servir de
        // leitura fora do limite de cadastros abertos e de "quem abriu", S2).
        if (changed.size === 0 && plans.length === 0) {
          throw validation([fieldError('', 'Nenhuma alteração para salvar')]);
        }
        if (changed.size > 0) {
          const columns = personColumns(Object.fromEntries([...changed].map((f) => [f, patch[f]])));
          await tx.patient.update({
            where: { id },
            data: {
              ...columns,
              ...nameColumns({
                fullName: patch.fullName ?? row.fullName,
                socialName: patch.socialName !== undefined ? (patch.socialName ?? null) : row.socialName,
                motherName: columns.motherName !== undefined ? columns.motherName : (row.motherName ?? null),
              }),
              ...this.store.identifierColumns(tenantId, id, idsChanged),
              version: row.version + 1,
              updatedAt: this.clock.now(),
              updatedBy: auth.user.id,
            },
          });
          await this.audit.record(
            {
              ...actorOf(auth, client),
              action: 'patient.updated',
              entityType: 'patient',
              entityId: id,
              entityLabel: null,
              changes: { fields: [...changed].sort() },
            },
            tx,
          );
        }
        for (const plan of plans) {
          if (plan.newGuardian) await this.insertPerson(tx, auth, client, plan.guardianId, plan.newGuardian, today);
          await this.insertLink(tx, auth, client, id, plan);
        }
        if (acknowledged.length > 0) await this.auditAcknowledged(tx, auth, client, id, acknowledged);
        return this.store.view(tx, id, today);
      });
    } catch (error) {
      throw await this.raceToProblem(error, tenantId, probes);
    }
  }

  // ================================================================ inativação e reativação

  async inactivate(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: PatientInactivateRequest,
  ): Promise<Patient> {
    const today = this.store.today(auth);
    if (input.deceasedOn && input.deceasedOn > today) {
      throw validation([fieldError('deceasedOn', 'A data do óbito não pode ser futura')]);
    }
    return this.db.run(async (tx) => {
      const targetId = input.reason === 'duplicate' ? (input.duplicateOfId ?? null) : null;
      const people = [id, ...(targetId ? [targetId] : [])];
      const relatedOf = async () =>
        (
          await tx.patientGuardian.findMany({
            where: { OR: [{ patientId: { in: people } }, { guardianId: { in: people } }], endedAt: null },
            select: { patientId: true, guardianId: true },
          })
        ).flatMap((l) => [l.patientId, l.guardianId]);
      const locked = await this.store.lock(tx, [...people, ...(await relatedOf())]);
      // Vínculo criado entre a leitura e a trava (S10): trava também quem entrou nesse intervalo.
      const late = (await relatedOf()).filter((pid) => !locked.has(pid));
      if (late.length > 0) await this.store.lock(tx, late);
      const row = await this.store.requireRow(tx, id);
      assertVersion(row, input.version);
      if (row.status !== 'active') throw new ProblemException('patient.inactive');
      const now = this.clock.now();

      if (input.reason === 'duplicate') {
        return this.markDuplicate(tx, auth, client, row, targetId!, today);
      }
      if (input.reason !== 'deceased') {
        // Óbito é a exceção: os dependentes menores ficam com a pendência "sem responsável legal".
        await this.assertNotLastLegalGuardian(tx, id, today, () => true);
      }
      await tx.patient.update({
        where: { id },
        data: {
          status: 'inactive',
          inactivationReason: input.reason,
          inactivationNote: input.note ?? null,
          deceasedOn: input.deceasedOn ? dateColumn(input.deceasedOn) : null,
          inactivatedAt: now,
          inactivatedBy: auth.user.id,
          version: row.version + 1,
          updatedAt: now,
          updatedBy: auth.user.id,
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.inactivated',
          entityType: 'patient',
          entityId: id,
          entityLabel: null,
          changes: { reason: input.reason },
        },
        tx,
      );
      return this.store.view(tx, id, today);
    });
  }

  /**
   * Unificação simples (2.4.7), numa transação: identificadores que o correto não tem (cifrados de
   * novo para ele), vínculos ativos de responsável e de dependente, e a interseção dos
   * consentimentos. O duplicado fica inativo, apontando para o correto.
   */
  private async markDuplicate(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    row: PatientRow,
    targetId: string,
    today: string,
  ): Promise<Patient> {
    const tenantId = auth.session.tenantId;
    const invalidTarget = () => new ProblemException('patient.invalid_duplicate_target');
    if (targetId === row.id) throw invalidTarget();
    const target = await this.store.findRow(tx, targetId);
    if (!target || target.status !== 'active') throw invalidTarget();
    const between = await tx.patientGuardian.count({
      where: {
        endedAt: null,
        OR: [
          { patientId: row.id, guardianId: targetId },
          { patientId: targetId, guardianId: row.id },
        ],
      },
    });
    if (between > 0) throw invalidTarget();
    // Doses compradas a aplicar (2.1.22, S19): unificar exige também `sales.approve` em cada unidade
    // que vendeu essas doses. Vendas, pagamentos e títulos guardam a pessoa original (não são reescritos).
    // M07a: o cadastro com horário ativo não é marcado como duplicado (o horário e as doses dele ficariam presos
    // num cadastro que sai de uso): cancele ou remarque no cadastro correto antes.
    const activeAppointments = await tx.appointment.count({
      where: { patientId: row.id, status: { in: ['scheduled', 'confirmed', 'arrived', 'in_service'] } },
    });
    if (activeAppointments > 0) {
      throw new ProblemException('appointment.invalid_transition', {
        detail: 'A pessoa tem agendamento ativo: cancele o horário antes de marcar o cadastro como duplicado.',
      });
    }
    const pendingDoses = await tx.doseEntitlement.findMany({
      where: { beneficiaryPersonId: row.id, status: { in: ['pending', 'scheduled', 'reserved'] } },
      select: { soldUnitId: true },
      distinct: ['soldUnitId'],
    });
    if (pendingDoses.some((e) => !hasAt(auth.grants, e.soldUnitId, 'sales.approve'))) {
      throw new ProblemException('access.forbidden', {
        detail: 'A pessoa tem doses compradas a aplicar: marcar como duplicada exige também a aprovação de vendas.',
      });
    }

    const now = this.clock.now();
    const fromDuplicate = this.store.reveal(row);
    const fromTarget = this.store.reveal(target);
    const moving = {
      cpf: fromDuplicate.cpf && !fromTarget.cpf ? fromDuplicate.cpf : undefined,
      cns: fromDuplicate.cns && !fromTarget.cns ? fromDuplicate.cns : undefined,
      foreignDocument:
        fromDuplicate.foreignDocument && !fromTarget.foreignDocument ? fromDuplicate.foreignDocument : undefined,
    };
    const movedIdentifiers = (['cpf', 'cns', 'foreignDocument'] as const).filter((k) => moving[k] !== undefined);

    // O duplicado solta primeiro os identificadores que vão para o correto (unicidade na rede).
    await tx.patient.update({
      where: { id: row.id },
      data: {
        ...this.store.identifierColumns(tenantId, row.id, {
          cpf: moving.cpf !== undefined ? null : undefined,
          cns: moving.cns !== undefined ? null : undefined,
          foreignDocument: moving.foreignDocument !== undefined ? null : undefined,
        }),
        status: 'inactive',
        inactivationReason: 'duplicate',
        duplicateOfId: targetId,
        inactivatedAt: now,
        inactivatedBy: auth.user.id,
        version: row.version + 1,
        updatedAt: now,
        updatedBy: auth.user.id,
      },
    });
    if (movedIdentifiers.length > 0) {
      await tx.patient.update({
        where: { id: targetId },
        data: {
          ...this.store.identifierColumns(tenantId, targetId, moving),
          version: target.version + 1,
          updatedAt: now,
          updatedBy: auth.user.id,
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.updated',
          entityType: 'patient',
          entityId: targetId,
          entityLabel: null,
          changes: { fields: [...movedIdentifiers].sort() },
        },
        tx,
      );
    }

    const end = { endedAt: now, endedBy: auth.user.id, endReason: END_REASON_MERGE };
    const cycle = () =>
      new ProblemException('patient.invalid_duplicate_target', {
        errors: [
          {
            path: 'duplicateOfId',
            message: 'Os dois cadastros têm vínculos cruzados (um é responsável de alguém que responde pelo outro)',
          },
        ],
      });
    /**
     * Leva um vínculo do duplicado para o correto (S5): se o par já existe no correto, soma os
     * papéis (o legal não se perde); senão, cria. Recusa o que criaria ciclo.
     */
    const carry = async (link: LinkRow, patientId: string, guardianId: string): Promise<boolean> => {
      const reverse = await tx.patientGuardian.count({
        where: { patientId: guardianId, guardianId: patientId, endedAt: null },
      });
      if (reverse > 0) throw cycle();
      const existing = await tx.patientGuardian.findFirst({
        where: { patientId, guardianId, endedAt: null },
        select: { id: true, relationship: true, isLegal: true, isFinancial: true },
      });
      if (existing) {
        const isLegal = existing.isLegal || link.isLegal;
        const relationship = link.isLegal && !existing.isLegal ? link.relationship : existing.relationship;
        if (isLegal !== existing.isLegal || existing.isFinancial !== (existing.isFinancial || link.isFinancial)) {
          await tx.patientGuardian.update({
            where: { id: existing.id },
            data: { isLegal, isFinancial: existing.isFinancial || link.isFinancial, relationship },
          });
        }
        return false;
      }
      await tx.patientGuardian.create({
        data: {
          tenantId,
          patientId,
          guardianId,
          relationship: link.relationship,
          isLegal: link.isLegal,
          isFinancial: link.isFinancial,
          createdAt: now,
          createdBy: auth.user.id,
        },
      });
      return true;
    };
    let movedGuardians = 0;
    for (const link of await this.store.activeGuardianLinks(tx, row.id)) {
      await tx.patientGuardian.update({ where: { id: link.id }, data: end });
      if (link.guardianId !== targetId && (await carry(link, targetId, link.guardianId))) movedGuardians += 1;
    }
    let movedDependents = 0;
    const dependents: string[] = [];
    for (const link of await this.store.activeDependentLinks(tx, row.id)) {
      await tx.patientGuardian.update({ where: { id: link.id }, data: end });
      if (link.patientId === targetId) continue;
      dependents.push(link.patientId);
      if (await carry(link, link.patientId, targetId)) movedDependents += 1;
    }
    // Consentimentos que o duplicado deu como responsável passam a valer pelo correto (mesma pessoa).
    const reassigned = await this.consents.reassignGiver(tx, auth, client, dependents, row.id, targetId);
    const movedConsents = await this.consents.mergeIntoTarget(tx, auth, client, row.id, targetId);
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action: 'patient.marked_duplicate',
        entityType: 'patient',
        entityId: row.id,
        entityLabel: null,
        changes: {
          duplicateOfId: targetId,
          moved: {
            identifiers: movedIdentifiers,
            guardians: movedGuardians,
            dependents: movedDependents,
            consents: movedConsents + reassigned,
          },
        },
      },
      tx,
    );
    return this.store.view(tx, row.id, today);
  }

  async reactivate(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: PatientReactivateRequest,
  ): Promise<Patient> {
    const today = this.store.today(auth);
    return this.db.run(async (tx) => {
      await this.store.lock(tx, [id]);
      const row = await this.store.requireRow(tx, id);
      assertVersion(row, input.version);
      // Já ativo: recusa sem devolver o cadastro (S2).
      if (row.status === 'active') throw validation([fieldError('', 'O cadastro já está ativo')]);
      // Óbito e duplicado só se revertem com `patients.write` em vínculo de rede (2.4.7, S6).
      const networkOnly = row.inactivationReason === 'deceased' || row.inactivationReason === 'duplicate';
      if (networkOnly && !networkPermissions(auth.grants).includes('patients.write')) {
        throw new ProblemException('access.forbidden');
      }
      const now = this.clock.now();
      // O duplicado reativado não volta a ser contatável: os consentimentos vigentes estão no
      // cadastro correto (uma revogação feita lá nunca se perde, S6).
      if (row.inactivationReason === 'duplicate') await this.consents.revokeAll(tx, auth, client, id);
      await tx.patient.update({
        where: { id },
        data: {
          status: 'active',
          inactivationReason: null,
          inactivationNote: null,
          deceasedOn: null,
          duplicateOfId: null,
          inactivatedAt: null,
          inactivatedBy: null,
          version: row.version + 1,
          updatedAt: now,
          updatedBy: auth.user.id,
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.reactivated',
          entityType: 'patient',
          entityId: id,
          entityLabel: null,
          changes: { previousReason: row.inactivationReason },
        },
        tx,
      );
      return this.store.view(tx, id, today);
    });
  }

  // ================================================================ responsáveis

  async linkGuardian(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: GuardianLinkRequestParsed,
  ): Promise<GuardianLink> {
    const today = this.store.today(auth);
    const tenantId = auth.session.tenantId;
    const plan: LinkPlan = {
      base: '',
      guardianId: input.guardianId ?? randomUUIDv7(),
      newGuardian: input.newGuardian ?? null,
      relationship: input.relationship,
      isLegal: input.isLegal,
      isFinancial: input.isFinancial,
    };
    if (plan.newGuardian) {
      const errors = roleFieldErrors(newPersonState(plan.newGuardian, plan.newGuardian.isPatient), {
        today,
        isLegalGuardian: plan.isLegal,
        changed: null,
        base: 'newGuardian.',
      });
      if (errors.length > 0) throw validation(errors);
    }
    const probes: IdentifierProbe[] = plan.newGuardian
      ? [
          {
            base: 'newGuardian.',
            cpf: plan.newGuardian.cpf,
            cns: plan.newGuardian.cns,
            foreignDocument: plan.newGuardian.foreignDocument,
          },
        ]
      : [];
    try {
      return await this.db.run(async (tx) => {
        await this.store.lock(tx, [id, ...(plan.newGuardian ? [] : [plan.guardianId])]);
        const row = await this.store.requireRow(tx, id);
        if (row.status !== 'active') throw new ProblemException('patient.inactive');
        await this.store.assertIdentifiersFree(tx, tenantId, probes);
        const links = await this.store.activeGuardianLinks(tx, id);
        await this.checkLinks(tx, { id, birthDate: isoDateOf(row.birthDate) }, [plan], links, today);
        const acknowledged = await this.assertNoUnacknowledgedDuplicates(
          tx,
          plan.newGuardian ? [plan.newGuardian] : [],
          input.acknowledgedDuplicateIds,
          [id, ...links.map((l) => l.guardianId)],
        );
        if (plan.newGuardian) await this.insertPerson(tx, auth, client, plan.guardianId, plan.newGuardian, today);
        const linkId = await this.insertLink(tx, auth, client, id, plan);
        if (acknowledged.length > 0) await this.auditAcknowledged(tx, auth, client, plan.guardianId, acknowledged);
        return this.store.linkView(tx, linkId, today);
      });
    } catch (error) {
      throw await this.raceToProblem(error, tenantId, probes);
    }
  }

  async updateGuardian(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    linkId: string,
    input: GuardianLinkUpdateRequest,
  ): Promise<GuardianLink> {
    const today = this.store.today(auth);
    return this.db.run(async (tx) => {
      const found = await this.store.findLink(tx, id, linkId);
      await this.store.lock(tx, [id, found.guardianId]);
      const link = await this.store.findLink(tx, id, linkId);
      if (link.endedAt !== null) throw new ProblemException('resource.not_found');
      const dependent = await this.store.requireRow(tx, id);
      if (dependent.status !== 'active') throw new ProblemException('patient.inactive');
      const next = {
        relationship: input.relationship ?? (link.relationship as GuardianRelationship),
        isLegal: input.isLegal ?? link.isLegal,
        isFinancial: input.isFinancial ?? link.isFinancial,
      };
      if (!next.isLegal && !next.isFinancial) {
        throw validation([fieldError('isLegal', 'Marque responsável legal, financeiro ou os dois')]);
      }
      const birthDate = isoDateOf(dependent.birthDate);
      const minor = ageFacts(birthDate, today).isMinor;
      if (
        next.isLegal &&
        (!canRelationshipBeLegal(next.relationship) || !isLegalRelationshipValidFor(next.relationship, minor))
      ) {
        throw new ProblemException('patient.guardian_invalid', {
          errors: [fieldError('relationship', legalRelationshipMessage(next.relationship, minor))],
        });
      }
      if (next.isLegal && !link.isLegal && !link.guardian.birthDate) {
        throw new ProblemException('patient.guardian_invalid', {
          errors: [fieldError('isLegal', 'Informe antes a data de nascimento deste responsável legal')],
        });
      }
      const links = await this.store.activeGuardianLinks(tx, id);
      const stillEffective = next.isLegal && isLegalRelationshipValidFor(next.relationship, minor);
      // Só recusa quem TIRA o último legal efetivo: depois do óbito do responsável (exceção aceita),
      // o vínculo só financeiro da avó continua editável.
      if (
        dependent.status === 'active' &&
        minor &&
        this.store.hasEffectiveLegal([link], birthDate, today) &&
        !stillEffective &&
        !this.store.hasEffectiveLegal(links, birthDate, today, (l) => l.id === linkId)
      ) {
        throw new ProblemException('patient.last_legal_guardian');
      }
      const before = { relationship: link.relationship, isLegal: link.isLegal, isFinancial: link.isFinancial };
      const changedKeys = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== before[k]);
      if (changedKeys.length > 0) {
        await tx.patientGuardian.update({ where: { id: linkId }, data: next });
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'patient.guardian_updated',
            entityType: 'patient_guardian',
            entityId: linkId,
            entityLabel: null,
            changes: {
              patientId: id,
              guardianId: link.guardianId,
              before: Object.fromEntries(changedKeys.map((k) => [k, before[k]])),
              after: Object.fromEntries(changedKeys.map((k) => [k, next[k]])),
            },
          },
          tx,
        );
      }
      return this.store.linkView(tx, linkId, today);
    });
  }

  async endGuardian(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    linkId: string,
    input: GuardianLinkEndRequest,
  ): Promise<GuardianLink> {
    const today = this.store.today(auth);
    return this.db.run(async (tx) => {
      const found = await this.store.findLink(tx, id, linkId);
      await this.store.lock(tx, [id, found.guardianId]);
      const link = await this.store.findLink(tx, id, linkId);
      if (link.endedAt !== null) throw new ProblemException('resource.not_found');
      const dependent = await this.store.requireRow(tx, id);
      const birthDate = isoDateOf(dependent.birthDate);
      const links = await this.store.activeGuardianLinks(tx, id);
      if (
        dependent.status === 'active' &&
        ageFacts(birthDate, today).isMinor &&
        this.store.hasEffectiveLegal([link], birthDate, today) &&
        !this.store.hasEffectiveLegal(links, birthDate, today, (l) => l.id === linkId)
      ) {
        throw new ProblemException('patient.last_legal_guardian');
      }
      await tx.patientGuardian.update({
        where: { id: linkId },
        data: { endedAt: this.clock.now(), endedBy: auth.user.id, endReason: input.reason },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.guardian_ended',
          entityType: 'patient_guardian',
          entityId: linkId,
          entityLabel: null,
          changes: {
            patientId: id,
            guardianId: link.guardianId,
            relationship: link.relationship,
            isLegal: link.isLegal,
          },
        },
        tx,
      );
      return this.store.linkView(tx, linkId, today);
    });
  }

  // ================================================================ auxiliares

  /** Limites de uso da rede (Configurações). */
  private limits(tx: TenantTransactionClient, tenantId: string) {
    return tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: {
        patientSearchesPerHour: true,
        patientIdentifierMissesPerDay: true,
        patientViewsPerDay: true,
      },
    });
  }

  /**
   * (ADR-0068) A busca de pessoas feita em outra tela: o mesmo limite por usuário e a mesma auditoria da busca de pacientes,
   * só com o tipo e a quantidade. Recusada, quem chama devolve o erro fora da transação, para a auditoria ficar gravada.
   */
  guardLookup(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    byIdentifier: boolean,
  ): Promise<{ limited: number } | null> {
    return this.consumeLookup(tx, auth, client, byIdentifier);
  }

  async recordLookup(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    found: { byIdentifier: boolean; results: number; truncated: boolean },
  ): Promise<void> {
    if (found.byIdentifier && found.results === 0) {
      await this.usage.record(tx, { tenantId: auth.session.tenantId, userId: auth.user.id }, 'identifier_miss');
    }
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action: 'patient.searched',
        entityType: 'patient',
        entityLabel: null,
        changes: {
          kind: found.byIdentifier ? 'cpf' : 'name',
          results: found.results,
          truncated: found.truncated,
          includeInactive: true,
          dateFilter: false,
        },
      },
      tx,
    );
  }

  /**
   * Cota de consulta (busca e conferência de duplicidade): buscas por hora e por dia (teto diário =
   * 8 horas no limite, S4) e, nas consultas por identificador, o limite diário sem resultado. `null`
   * = pode seguir; senão, a recusa já auditada.
   */
  private async consumeLookup(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    byIdentifier: boolean,
  ): Promise<{ limited: number } | null> {
    const tenantId = auth.session.tenantId;
    const ref = { tenantId, userId: auth.user.id };
    const limits = await this.limits(tx, tenantId);
    const searches = await this.usage.consume(tx, ref, 'patient_search', [
      { windowHours: 1, max: limits.patientSearchesPerHour },
      { windowHours: 24, max: limits.patientSearchesPerHour * SEARCH_DAY_HOURS },
    ]);
    if (!searches.allowed) return this.limitReached(tx, auth, client, 'patient_search', searches);
    if (byIdentifier) {
      const misses = await this.usage.consume(
        tx,
        ref,
        'identifier_miss',
        [{ windowHours: 24, max: limits.patientIdentifierMissesPerDay }],
        { count: false },
      );
      if (!misses.allowed) return this.limitReached(tx, auth, client, 'identifier_miss', misses);
    }
    return null;
  }

  /** Limite atingido: a recusa e a auditoria dela têm uma regra só (`IdentifierRevealService`). */
  private limitReached(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    bucket: string,
    check: Extract<UsageCheck, { allowed: false }>,
  ): Promise<{ limited: number }> {
    return this.reveals.limitReached(tx, auth, client, bucket, check);
  }

  /**
   * Validade dos vínculos novos (2.4.4): pessoa existente, ativa, diferente e que não seja
   * dependente dela; sem vínculo ativo repetido; parentesco legal compatível com a idade do
   * dependente; no máximo 4 responsáveis ativos.
   */
  private async checkLinks(
    tx: TenantTransactionClient,
    dependent: { id: string; birthDate: string | null },
    plans: readonly LinkPlan[],
    current: readonly LinkRow[],
    today: string,
  ): Promise<void> {
    const invalid = (path: string, message: string) =>
      new ProblemException('patient.guardian_invalid', { errors: [fieldError(path, message)] });
    if (current.length + plans.length > PATIENT_GUARDIANS_MAX) {
      throw invalid(
        plans[0]?.base ? 'guardians' : 'guardianId',
        `No máximo ${PATIENT_GUARDIANS_MAX} responsáveis ativos`,
      );
    }
    const minor = ageFacts(dependent.birthDate, today).isMinor;
    const existingIds = plans.filter((p) => !p.newGuardian).map((p) => p.guardianId);
    const rows =
      existingIds.length === 0
        ? []
        : await tx.patient.findMany({
            where: { id: { in: existingIds } },
            select: { id: true, status: true, birthDate: true },
          });
    const status = new Map(rows.map((r) => [r.id, r.status]));
    const hasBirthDate = new Map(rows.map((r) => [r.id, r.birthDate !== null]));
    for (const plan of plans) {
      if (!plan.newGuardian) {
        const path = `${plan.base}guardianId`;
        if (plan.guardianId === dependent.id) throw invalid(path, 'A pessoa não pode ser responsável por si mesma');
        const guardianStatus = status.get(plan.guardianId);
        if (guardianStatus === undefined) throw invalid(path, 'Pessoa não encontrada');
        if (guardianStatus !== 'active') throw invalid(path, 'Este responsável está inativo');
        if (current.some((l) => l.guardianId === plan.guardianId)) throw invalid(path, 'Esta pessoa já é responsável');
        const cycle = await tx.patientGuardian.count({
          where: { patientId: plan.guardianId, guardianId: dependent.id, endedAt: null },
        });
        if (cycle > 0) throw invalid(path, 'Esta pessoa é dependente de quem está sendo cadastrado');
        // 2.4.2: responsável legal precisa da data de nascimento (o cadastro dele é corrigido antes).
        if (plan.isLegal && !hasBirthDate.get(plan.guardianId)) {
          throw invalid(path, 'Informe antes a data de nascimento deste responsável legal');
        }
      }
      if (plan.isLegal && !isLegalRelationshipValidFor(plan.relationship, minor)) {
        throw invalid(`${plan.base}relationship`, legalRelationshipMessage(plan.relationship, minor));
      }
    }
  }

  /**
   * Provável duplicidade de cada pessoa nova (2.4.3): candidato fora de `acknowledged` →
   * `patient.possible_duplicate` com os candidatos. Devolve os confirmados que de fato apareceram.
   */
  private async assertNoUnacknowledgedDuplicates(
    tx: TenantTransactionClient,
    people: readonly PersonPatch[],
    acknowledgedIds: readonly string[],
    exclude: readonly string[],
  ): Promise<PatientDuplicateCandidate[]> {
    const acknowledged = new Set(acknowledgedIds);
    const pending = new Map<string, PatientDuplicateCandidate>();
    const confirmed = new Map<string, PatientDuplicateCandidate>();
    for (const person of people) {
      if (!person.fullName) continue;
      const probe = {
        ...nameColumns({ fullName: person.fullName, socialName: null, motherName: person.motherName ?? null }),
        birthDate: person.birthDate ?? null,
      };
      for (const candidate of await this.store.possibleDuplicates(tx, probe, exclude)) {
        (acknowledged.has(candidate.id) ? confirmed : pending).set(candidate.id, candidate);
      }
    }
    if (pending.size > 0)
      throw new ProblemException('patient.possible_duplicate', { duplicates: [...pending.values()] });
    return [...confirmed.values()];
  }

  private async auditAcknowledged(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    patientId: string,
    candidates: readonly PatientDuplicateCandidate[],
  ): Promise<void> {
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action: 'patient.duplicate_acknowledged',
        entityType: 'patient',
        entityId: patientId,
        entityLabel: null,
        changes: { candidates: candidates.map((c) => c.id), reasons: [...new Set(candidates.map((c) => c.reason))] },
      },
      tx,
    );
  }

  /** Grava uma pessoa nova (cadastro principal ou responsável cadastrado junto). */
  private async insertPerson(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    person: PersonPatch & { fullName: string; isPatient: boolean },
    today: string,
    extra: { guardians?: number; consents?: number; acknowledgedDuplicates?: number; origin?: string } = {},
  ): Promise<void> {
    const tenantId = auth.session.tenantId;
    const now = this.clock.now();
    await tx.patient.create({
      data: {
        tenantId,
        id,
        ...personColumns(person),
        fullName: person.fullName,
        ...nameColumns({
          fullName: person.fullName,
          socialName: person.socialName ?? null,
          motherName: person.motherUndeclared ? null : (person.motherName ?? null),
        }),
        ...this.store.identifierColumns(tenantId, id, {
          cpf: person.cpf ?? null,
          cns: person.cns ?? null,
          foreignDocument: person.foreignDocument ?? null,
        }),
        cpfPending: typeof person.cpf === 'string' ? false : person.cpfPending === true,
        registeredUnitId: (auth.requestUnitId ?? auth.activeUnitId)!,
        status: 'active',
        version: 1,
        createdAt: now,
        createdBy: auth.user.id,
        updatedAt: now,
        updatedBy: auth.user.id,
      },
    });
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action: 'patient.created',
        entityType: 'patient',
        entityId: id,
        entityLabel: null,
        changes: {
          isPatient: person.isPatient,
          isMinor: ageFacts(person.birthDate ?? null, today).isMinor,
          identifiers: [
            ...(person.cpf ? ['cpf'] : []),
            ...(person.cns ? ['cns'] : []),
            ...(person.foreignDocument ? ['foreignDocument'] : []),
          ],
          guardians: extra.guardians ?? 0,
          consents: extra.consents ?? 0,
          acknowledgedDuplicates: extra.acknowledgedDuplicates ?? 0,
          ...(extra.origin ? { origin: extra.origin } : {}),
        },
      },
      tx,
    );
  }

  private async insertLink(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    patientId: string,
    plan: LinkPlan,
  ): Promise<string> {
    const created = await tx.patientGuardian.create({
      data: {
        tenantId: auth.session.tenantId,
        patientId,
        guardianId: plan.guardianId,
        relationship: plan.relationship,
        isLegal: plan.isLegal,
        isFinancial: plan.isFinancial,
        createdAt: this.clock.now(),
        createdBy: auth.user.id,
      },
      select: { id: true },
    });
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action: 'patient.guardian_linked',
        entityType: 'patient_guardian',
        entityId: created.id,
        entityLabel: null,
        changes: {
          patientId,
          guardianId: plan.guardianId,
          relationship: plan.relationship,
          isLegal: plan.isLegal,
          isFinancial: plan.isFinancial,
          newGuardian: plan.newGuardian !== null,
        },
      },
      tx,
    );
    return created.id;
  }

  /**
   * Ninguém fica sem responsável legal por esta ação (2.4.4): para cada dependente ativo e menor
   * desta pessoa, sobra algum vínculo legal efetivo fora os ignorados?
   */
  private async assertNotLastLegalGuardian(
    tx: TenantTransactionClient,
    guardianId: string,
    today: string,
    ignore: (link: LinkRow) => boolean,
  ): Promise<void> {
    for (const link of await this.store.activeDependentLinks(tx, guardianId)) {
      if (link.patient.status !== 'active') continue;
      const birthDate = isoDateOf(link.patient.birthDate);
      if (!ageFacts(birthDate, today).isMinor) continue;
      if (!this.store.hasEffectiveLegal([link], birthDate, today)) continue;
      const others = await this.store.activeGuardianLinks(tx, link.patientId);
      if (!this.store.hasEffectiveLegal(others, birthDate, today, (l) => l.guardianId === guardianId && ignore(l))) {
        throw new ProblemException('patient.last_legal_guardian');
      }
    }
  }

  /**
   * Corrida perdida para a constraint única (dois cadastros simultâneos com o mesmo identificador):
   * vira `patient.*_duplicate` com o cadastro que ganhou.
   */
  private async raceToProblem(error: unknown, tenantId: string, probes: readonly IdentifierProbe[]): Promise<unknown> {
    if (!isUniqueViolation(error)) return error;
    const field: PiiField | undefined = UNIQUE_INDEX_FIELD[violatedConstraintOf(error) ?? ''];
    if (!field) return error;
    for (const probe of probes) {
      const value =
        field === 'cpf'
          ? probe.cpf
          : field === 'cns'
            ? probe.cns
            : probe.foreignDocument
              ? foreignDocumentValue(probe.foreignDocument)
              : null;
      if (!value) continue;
      const existingId = await this.db.run((tx) => this.store.findByIdentifier(tx, tenantId, field, value));
      if (existingId) {
        const path = `${probe.base}${field === 'foreign_document' ? 'foreignDocument.number' : field}`;
        return this.store.duplicateIdentifier(field, existingId, path);
      }
    }
    return error;
  }
}

// ---------------------------------------------------------------- funções do serviço

function unwrap<T>(outcome: Outcome<T>): T {
  if ('limited' in outcome) {
    throw new ProblemException('patient.usage_limit_reached', { retryAfterSeconds: outcome.limited });
  }
  return outcome.ok;
}

function assertVersion(row: { version: number }, version: number): void {
  if (row.version !== version) {
    throw new ProblemException('resource.version_conflict', {
      errors: [
        { path: 'version', message: 'Este cadastro foi alterado por outra pessoa. Recarregue antes de salvar.' },
      ],
    });
  }
}

const legalRelationshipMessage = (relationship: GuardianRelationship, dependentIsMinor: boolean): string =>
  !canRelationshipBeLegal(relationship)
    ? 'Este parentesco só pode ser responsável financeiro'
    : dependentIsMinor
      ? 'Curador só é responsável legal de maior de idade'
      : 'Mãe, pai, tutor e guardião só são responsáveis legais de menor de idade';

type Revealed = ReturnType<PatientStore['reveal']>;

const sameDoc = (a: Revealed['foreignDocument'], b: NewPerson['foreignDocument'] | undefined): boolean =>
  (a === null && (b === null || b === undefined)) ||
  (a !== null &&
    b !== null &&
    b !== undefined &&
    a.type === b.type &&
    a.country === b.country &&
    a.number === b.number);

/** Campos ENVIADOS que de fato mudam o cadastro. */
function changedFields(row: PatientRow, current: Revealed, patch: PersonPatch): Set<PersonField> {
  const changed = new Set<PersonField>();
  const set = (key: PersonField, differs: boolean) => differs && changed.add(key);
  const phones = [
    ...(row.phone1 ? [{ number: row.phone1, whatsapp: row.phone1Whatsapp }] : []),
    ...(row.phone2 ? [{ number: row.phone2, whatsapp: row.phone2Whatsapp }] : []),
  ];
  const address = {
    postalCode: row.postalCode,
    street: row.street,
    number: row.number,
    complement: row.complement,
    district: row.district,
    city: row.city,
    uf: row.uf,
  };
  if (patch.isPatient !== undefined) set('isPatient', patch.isPatient !== row.isPatient);
  if (patch.fullName !== undefined) set('fullName', patch.fullName !== row.fullName);
  if (patch.socialName !== undefined) set('socialName', (patch.socialName ?? null) !== row.socialName);
  if (patch.birthDate !== undefined) set('birthDate', (patch.birthDate ?? null) !== isoDateOf(row.birthDate));
  if (patch.sex !== undefined) set('sex', (patch.sex ?? null) !== row.sex);
  if (patch.motherName !== undefined) set('motherName', (patch.motherName ?? null) !== row.motherName);
  if (patch.motherUndeclared !== undefined) set('motherUndeclared', patch.motherUndeclared !== row.motherUndeclared);
  if (patch.cpf !== undefined) set('cpf', (patch.cpf ?? null) !== current.cpf);
  if (patch.cpfPending !== undefined) set('cpfPending', patch.cpfPending !== row.cpfPending);
  if (patch.cns !== undefined) set('cns', (patch.cns ?? null) !== current.cns);
  if (patch.foreignDocument !== undefined)
    set('foreignDocument', !sameDoc(current.foreignDocument, patch.foreignDocument));
  if (patch.phones !== undefined) set('phones', JSON.stringify(patch.phones) !== JSON.stringify(phones));
  if (patch.email !== undefined) set('email', (patch.email ?? null) !== (row.email?.toLowerCase() ?? null));
  if (patch.address !== undefined) {
    const next = (patch.address ?? {}) as Record<string, unknown>;
    set(
      'address',
      (Object.keys(address) as (keyof typeof address)[]).some((k) => (next[k] ?? null) !== address[k]),
    );
  }
  if (patch.notes !== undefined) set('notes', (patch.notes ?? null) !== row.notes);
  return changed;
}

/** Estado da pessoa depois da alteração (campos enviados sobre os gravados). */
function mergedState(row: PatientRow, current: Revealed, patch: PersonPatch): PersonState {
  const cpf = patch.cpf !== undefined ? patch.cpf : current.cpf;
  const phones = patch.phones !== undefined ? patch.phones.length : (row.phone1 ? 1 : 0) + (row.phone2 ? 1 : 0);
  return {
    isPatient: patch.isPatient ?? row.isPatient,
    birthDate: patch.birthDate !== undefined ? (patch.birthDate ?? null) : isoDateOf(row.birthDate),
    sex: patch.sex !== undefined ? (patch.sex ?? null) : row.sex,
    hasCpf: typeof cpf === 'string',
    cpfPending: typeof cpf === 'string' ? false : (patch.cpfPending ?? row.cpfPending),
    hasForeignDocument:
      patch.foreignDocument !== undefined ? Boolean(patch.foreignDocument) : current.foreignDocument !== null,
    phoneCount: phones,
  };
}
