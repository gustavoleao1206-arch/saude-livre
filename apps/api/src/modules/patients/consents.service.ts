import { Injectable } from '@nestjs/common';
import {
  type ConsentChannel,
  type ConsentEvent,
  type ConsentPurpose,
  type ConsentRecordRequestParsed,
  type ConsentTerm,
  type ConsentTermController,
  type ConsentTermDraftRequest,
  type ConsentTermList,
  type GuardianRelationship,
  type PatientCreateRequestParsed,
  type PatientConsents,
  CONSENT_PURPOSES,
} from '@sl/contracts';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import {
  displayNameOf,
  isLegalEffective,
  isoDateOf,
  ageFacts,
  consentStatuses,
  isRevocation,
  type ConsentFacts,
  type LatestConsent,
  mergedChannels,
  orderedChannels,
  canContact,
} from './patient-rules.js';
import { type LinkRow, PatientStore } from './patient-store.js';

const EVENT_SELECT = {
  id: true,
  purpose: true,
  channels: true,
  givenBy: true,
  givenByGuardianId: true,
  method: true,
  origin: true,
  recordedAt: true,
  termId: true,
  term: { select: { id: true, version: true } },
  givenByGuardian: { select: { id: true, fullName: true, socialName: true } },
  recordedByUser: { select: { id: true, name: true } },
  unit: { select: { name: true } },
} as const;

type EventRow = {
  id: string;
  purpose: string;
  channels: string[];
  givenBy: string;
  givenByGuardianId: string | null;
  method: string;
  origin: string;
  recordedAt: Date;
  termId: string | null;
  term: { id: string; version: number } | null;
  givenByGuardian: { id: string; fullName: string; socialName: string | null } | null;
  recordedByUser: { id: string; name: string } | null;
  unit: { name: string } | null;
};

type RecordInput = Pick<ConsentRecordRequestParsed, 'purpose' | 'channels' | 'termId' | 'givenBy' | 'method'> & {
  readonly givenByGuardianId: string | null;
};

/**
 * Consentimentos de comunicação (M02 2.4.5) e termos (2.4.6):
 * - livro-razão imutável (o banco só aceita INSERT); o estado atual é o último registro de cada
 *   finalidade, com o conjunto COMPLETO de canais; sem registro, vale o cadastro (ADR-0043: o paciente,
 *   ao se cadastrar, autoriza todos os canais), e o registro vazio é o pedido para não receber;
 * - "pode contatar?" único do backend (`canContact`), para o M07 e o M11;
 * - termos com versão: rascunho → publicado, gravando os CNPJs controladores (decisão 9).
 */
@Injectable()
export class ConsentsService {
  constructor(
    private readonly db: TenantDb,
    private readonly store: PatientStore,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  // ---------------------------------------------------------------- leitura

  async list(auth: RequestAuth, patientId: string): Promise<PatientConsents> {
    const today = this.store.today(auth);
    return this.db.run(async (tx) => {
      await this.store.requireRow(tx, patientId);
      const facts = await this.facts(tx, patientId, today);
      const history = await tx.consentEvent.findMany({
        where: { patientId },
        select: EVENT_SELECT,
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      });
      return { current: consentStatuses(latestOf(history), facts), history: history.map(toEvent) };
    });
  }

  /**
   * "Pode contatar?" (2.4.5) para os módulos que enviam mensagens (M07 lembretes, M11 CRM): sim só
   * com finalidade e canal autorizados, quem autorizou ainda válido, pessoa ativa e contato presente.
   */
  async canContact(
    tx: TenantTransactionClient,
    patientId: string,
    purpose: ConsentPurpose,
    channel: ConsentChannel,
    today: string,
  ): Promise<boolean> {
    const latest = await this.latestByPurpose(tx, patientId);
    return canContact(latest, await this.facts(tx, patientId, today), purpose, channel);
  }

  /** Idade, situação, responsáveis legais efetivos e contatos (no menor, também os dos responsáveis). */
  async facts(tx: TenantTransactionClient, patientId: string, today: string): Promise<ConsentFacts> {
    const row = await tx.patient.findUniqueOrThrow({
      where: { id: patientId },
      select: { birthDate: true, status: true, email: true, phone1: true, phone1Whatsapp: true, phone2Whatsapp: true },
    });
    const { isMinor } = ageFacts(isoDateOf(row.birthDate), today);
    const links = await this.store.activeGuardianLinks(tx, patientId);
    const effective = links.filter((l) => effectiveLink(l, isMinor));
    const legalIds = new Set(effective.map((l) => l.guardianId));
    const guardianContacts = isMinor
      ? await tx.patient.findMany({
          where: { id: { in: [...legalIds] } },
          select: { email: true, phone1: true, phone1Whatsapp: true, phone2Whatsapp: true },
        })
      : [];
    const everyone = [row, ...guardianContacts];
    return {
      active: row.status === 'active',
      isMinor,
      effectiveLegalGuardianIds: legalIds,
      contact: {
        phone: everyone.some((p) => p.phone1 !== null),
        whatsapp: everyone.some((p) => p.phone1Whatsapp || p.phone2Whatsapp),
        email: everyone.some((p) => p.email !== null),
      },
    };
  }

  async latestByPurpose(tx: TenantTransactionClient, patientId: string): Promise<Map<ConsentPurpose, LatestConsent>> {
    const latest = new Map<ConsentPurpose, LatestConsent>();
    for (const purpose of CONSENT_PURPOSES) {
      const row = await tx.consentEvent.findFirst({
        where: { patientId, purpose },
        select: {
          channels: true,
          givenBy: true,
          givenByGuardianId: true,
          recordedAt: true,
          termId: true,
          method: true,
        },
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      });
      if (row) latest.set(purpose, toLatest(row));
    }
    return latest;
  }

  // ---------------------------------------------------------------- registro

  /** `POST /patients/:id/consents`: trava a pessoa (o "último registro" fica coerente) e grava. */
  async record(
    auth: RequestAuth,
    client: ClientInfo,
    patientId: string,
    input: ConsentRecordRequestParsed,
  ): Promise<ConsentEvent> {
    const today = this.store.today(auth);
    return this.db.run(async (tx) => {
      const first = await this.store.requireRow(tx, patientId);
      await this.store.lock(tx, [patientId, ...(first.duplicateOfId ? [first.duplicateOfId] : [])]);
      const row = await this.store.requireRow(tx, patientId);
      const before = (await this.latestByPurpose(tx, patientId)).get(input.purpose);
      const id = await this.insert(tx, auth, client, patientId, row.status === 'active', today, {
        ...input,
        givenByGuardianId: input.givenByGuardianId ?? null,
      });
      // Revogação num cadastro marcado como duplicado vale também no cadastro correto (S6): os
      // canais retirados aqui saem de lá também, com a autoria e o termo de lá.
      if (row.inactivationReason === 'duplicate' && row.duplicateOfId && before) {
        const removed = before.channels.filter((c) => !input.channels.includes(c));
        if (removed.length > 0) await this.withdraw(tx, auth, client, row.duplicateOfId, input.purpose, removed);
      }
      return this.event(tx, id);
    });
  }

  /** Consentimentos iniciais do `POST /patients` (responsável apontado pela posição no corpo). */
  async recordInitial(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    patientId: string,
    consents: PatientCreateRequestParsed['initialConsents'],
    guardianIdAt: (index: number) => string | undefined,
    today: string,
  ): Promise<number> {
    for (const [i, consent] of consents.entries()) {
      const guardianId = consent.givenByGuardianIndex === undefined ? null : guardianIdAt(consent.givenByGuardianIndex);
      await this.insert(
        tx,
        auth,
        client,
        patientId,
        true,
        today,
        {
          purpose: consent.purpose,
          channels: consent.channels,
          termId: consent.termId ?? null,
          givenBy: consent.givenBy,
          method: consent.method,
          givenByGuardianId: guardianId ?? null,
        },
        `initialConsents.${i}.`,
      );
    }
    return consents.length;
  }

  /**
   * Regras de 2.4.5 e gravação:
   * - termo publicado e da mesma finalidade quando há canal (`consent.term_invalid`);
   * - menor: só o responsável legal efetivo autoriza; responsável apontado precisa ser legal efetivo
   *   daquela pessoa (`consent.guardian_required`);
   * - REVOGAÇÃO (só retira canais) é sempre aceita, também de pessoa inativa ou com pendências;
   * - pessoa inativa não recebe autorização nova (`patient.inactive`).
   */
  private async insert(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    patientId: string,
    active: boolean,
    today: string,
    input: RecordInput,
    base = '',
  ): Promise<string> {
    const channels = orderedChannels(input.channels);
    const latest = (await this.latestByPurpose(tx, patientId)).get(input.purpose);
    const giverId = input.givenBy === 'guardian' ? (input.givenByGuardianId ?? null) : null;
    // Três tipos de registro (2.4.5; achado da revisão independente da T-0006):
    // - revogação total (nenhum canal): sempre aceita, também de pessoa inativa;
    // - revogação parcial: só retira canais e MANTÉM quem autorizou e o termo do último registro,
    //   então os canais que ficam continuam com a mesma validade (a autorização da mãe que perdeu
    //   efeito aos 18 anos não vira autorização "do próprio titular");
    // - autorização: qualquer outro caso (canal novo ou outra pessoa autorizando), com todas as regras.
    const kind: 'revoke_all' | 'partial_revocation' | 'authorization' =
      channels.length === 0
        ? 'revoke_all'
        : latest &&
            isRevocation(channels, latest.channels) &&
            latest.givenBy === input.givenBy &&
            (latest.givenByGuardianId ?? null) === giverId
          ? 'partial_revocation'
          : 'authorization';
    if (kind === 'authorization' && !active) throw new ProblemException('patient.inactive');

    const termError = (message: string) =>
      new ProblemException('consent.term_invalid', { errors: [{ path: `${base}termId`, message }] });
    let term: { id: string; version: number } | null = null;
    const termId = kind === 'partial_revocation' ? (input.termId ?? latest?.termId ?? null) : (input.termId ?? null);
    if (kind === 'partial_revocation' && termId !== (latest?.termId ?? null)) {
      throw termError('Na revogação parcial vale o termo do último registro desta finalidade');
    }
    if (termId) {
      const found = await tx.consentTerm.findUnique({
        where: { id: termId },
        select: { id: true, version: true, purpose: true, status: true, controllers: true },
      });
      if (!found || found.status !== 'published' || found.purpose !== input.purpose) {
        throw termError('Escolha uma versão publicada do termo desta finalidade');
      }
      // Autorização nova só num termo que nomeia o CNPJ da unidade que coleta (decisão 9, S7).
      if (kind === 'authorization') {
        const unitId = auth.requestUnitId ?? auth.activeUnitId;
        const unit = unitId
          ? await tx.unit.findUnique({ where: { id: unitId }, select: { legalEntity: { select: { cnpj: true } } } })
          : null;
        const named = Array.isArray(found.controllers)
          ? (found.controllers as { cnpj?: unknown }[]).some((c) => c.cnpj === unit?.legalEntity.cnpj)
          : false;
        if (!named) {
          throw termError(
            'Esta versão do termo não nomeia o CNPJ desta unidade. Publique uma nova versão em Configurações',
          );
        }
      }
      term = { id: found.id, version: found.version };
    }

    const guardianError = () =>
      new ProblemException('consent.guardian_required', {
        errors: [
          {
            path: `${base}${base ? 'givenByGuardianIndex' : 'givenByGuardianId'}`,
            message: 'Para menor de 18 anos, quem autoriza é um responsável legal ativo desta pessoa',
          },
        ],
      });
    if (kind === 'revoke_all' && giverId) {
      // Quem revoga tudo em nome da pessoa precisa ser (ou ter sido) responsável dela.
      if ((await tx.patientGuardian.count({ where: { patientId, guardianId: giverId } })) === 0) throw guardianError();
    }
    if (kind === 'authorization') {
      const facts = await this.facts(tx, patientId, today);
      if (input.givenBy === 'guardian') {
        if (!giverId || !facts.effectiveLegalGuardianIds.has(giverId)) throw guardianError();
      } else if (facts.isMinor) {
        throw guardianError();
      } else {
        // Sem data de nascimento não há como saber se é maior de idade (LGPD art. 14, S8).
        const person = await tx.patient.findUniqueOrThrow({ where: { id: patientId }, select: { birthDate: true } });
        if (!person.birthDate) {
          throw new ProblemException('validation_failed', {
            errors: [
              {
                path: `${base}givenBy`,
                message: 'Informe a data de nascimento no cadastro antes de registrar a autorização do próprio titular',
              },
            ],
          });
        }
      }
    }

    const created = await tx.consentEvent.create({
      data: {
        tenantId: auth.session.tenantId,
        patientId,
        purpose: input.purpose,
        channels,
        termId: term?.id ?? null,
        givenBy: input.givenBy,
        givenByGuardianId: giverId,
        method: input.method,
        origin: 'recorded',
        recordedBy: auth.user.id,
        unitId: auth.requestUnitId ?? auth.activeUnitId,
        recordedAt: this.clock.now(),
      },
      select: { id: true },
    });
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action: 'patient.consent_recorded',
        entityType: 'patient',
        entityId: patientId,
        entityLabel: null,
        changes: {
          purpose: input.purpose,
          channels,
          givenBy: input.givenBy,
          method: input.method,
          origin: 'recorded',
          termVersion: term?.version ?? null,
        },
      },
      tx,
    );
    return created.id;
  }

  /**
   * Unificação de duplicados (2.4.7): para cada finalidade com registro nos DOIS cadastros, grava no
   * correto os canais comuns (`duplicate_merge`), só quando muda algo. Devolve quantos gravou.
   */
  async mergeIntoTarget(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    duplicateId: string,
    targetId: string,
  ): Promise<number> {
    const fromDuplicate = await this.latestByPurpose(tx, duplicateId);
    const fromTarget = await this.latestByPurpose(tx, targetId);
    let recorded = 0;
    for (const purpose of CONSENT_PURPOSES) {
      const duplicate = fromDuplicate.get(purpose);
      const channels = mergedChannels(duplicate, fromTarget.get(purpose));
      if (channels === null || !duplicate) continue;
      // O correto sem registro (vale pelo cadastro, ADR-0043) recebe a autoria e o termo do registro do
      // duplicado; o "não quero receber" vai sem termo e em nome do próprio titular.
      const template = fromTarget.get(purpose) ?? (channels.length > 0 ? duplicate : SELF_TEMPLATE);
      const guardianId = template.givenBy === 'guardian' ? template.givenByGuardianId : null;
      const giver = guardianId === targetId ? SELF_TEMPLATE : template;
      await tx.consentEvent.create({
        data: {
          tenantId: auth.session.tenantId,
          patientId: targetId,
          purpose,
          channels,
          termId: channels.length > 0 ? (template.termId ?? null) : null,
          givenBy: giver.givenBy,
          givenByGuardianId: giver.givenBy === 'guardian' ? giver.givenByGuardianId : null,
          method: template.method ?? 'verbal_in_person',
          origin: 'duplicate_merge',
          recordedBy: auth.user.id,
          unitId: auth.requestUnitId ?? auth.activeUnitId,
          recordedAt: this.clock.now(),
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.consent_recorded',
          entityType: 'patient',
          entityId: targetId,
          entityLabel: null,
          changes: { purpose, channels, givenBy: giver.givenBy, method: template.method, origin: 'duplicate_merge' },
        },
        tx,
      );
      recorded += 1;
    }
    return recorded;
  }

  /**
   * Retira canais do último registro de uma finalidade, mantendo autoria e termo (revogação parcial
   * ou total). Usado na revogação feita num cadastro duplicado (S6).
   */
  private async withdraw(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    patientId: string,
    purpose: ConsentPurpose,
    removed: readonly ConsentChannel[],
  ): Promise<void> {
    const latest = (await this.latestByPurpose(tx, patientId)).get(purpose);
    if (!latest || !latest.channels.some((c) => removed.includes(c))) return;
    const channels = orderedChannels(latest.channels.filter((c) => !removed.includes(c)));
    await this.systemEvent(tx, auth, client, patientId, purpose, channels, latest, latest.givenByGuardianId);
  }

  /**
   * CRM (M11 modo A, ADR-0017): a pessoa disse no contato que não quer mais receber. Revoga a finalidade
   * inteira (todos os canais), com a autoria do último registro (sem registro, ADR-0043: o próprio titular)
   * e a origem `crm_contact`. A pessoa já está travada pelo chamador. Devolve o registro gravado.
   */
  async revokeFromCrm(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    patientId: string,
    purpose: ConsentPurpose,
  ): Promise<string> {
    const latest = (await this.latestByPurpose(tx, patientId)).get(purpose) ?? SELF_TEMPLATE;
    if (latest !== SELF_TEMPLATE && latest.channels.length === 0) throw new ProblemException('crm.not_in_list');
    const event = await tx.consentEvent.create({
      data: {
        tenantId: auth.session.tenantId,
        patientId,
        purpose,
        channels: [],
        termId: null,
        givenBy: latest.givenBy,
        givenByGuardianId: latest.givenBy === 'guardian' ? latest.givenByGuardianId : null,
        method: latest.method ?? 'verbal_in_person',
        origin: 'crm_contact',
        recordedBy: auth.user.id,
        unitId: auth.requestUnitId ?? auth.activeUnitId,
        recordedAt: this.clock.now(),
      },
      select: { id: true },
    });
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action: 'patient.consent_recorded',
        entityType: 'patient',
        entityId: patientId,
        entityLabel: null,
        changes: { purpose, channels: [], givenBy: latest.givenBy, method: latest.method, origin: 'crm_contact' },
      },
      tx,
    );
    return event.id;
  }

  /**
   * Reativação de um duplicado (S6): revoga todas as finalidades que ainda valiam, também as autorizadas só
   * pelo cadastro (ADR-0043); as autorizações vigentes estão no correto.
   */
  async revokeAll(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    patientId: string,
  ): Promise<void> {
    const latestOf = await this.latestByPurpose(tx, patientId);
    for (const purpose of CONSENT_PURPOSES) {
      const latest = latestOf.get(purpose) ?? SELF_TEMPLATE;
      if (latest !== SELF_TEMPLATE && latest.channels.length === 0) continue;
      await this.systemEvent(tx, auth, client, patientId, purpose, [], latest, latest.givenByGuardianId);
    }
  }

  /**
   * Unificação (S5): os consentimentos que o duplicado deu como responsável legal dos dependentes
   * passam a valer pelo cadastro correto (é a mesma pessoa). Devolve quantos registros gravou.
   */
  async reassignGiver(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    dependentIds: readonly string[],
    fromGuardianId: string,
    toGuardianId: string,
  ): Promise<number> {
    let recorded = 0;
    for (const dependentId of dependentIds) {
      for (const [purpose, latest] of await this.latestByPurpose(tx, dependentId)) {
        if (latest.givenBy !== 'guardian' || latest.givenByGuardianId !== fromGuardianId) continue;
        if (latest.channels.length === 0) continue;
        await this.systemEvent(tx, auth, client, dependentId, purpose, [...latest.channels], latest, toGuardianId);
        recorded += 1;
      }
    }
    return recorded;
  }

  /** Registro gravado pelo sistema na unificação de duplicados (origem `duplicate_merge`). */
  private async systemEvent(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    patientId: string,
    purpose: ConsentPurpose,
    channels: ConsentChannel[],
    latest: LatestConsent,
    guardianId: string | null,
  ): Promise<void> {
    await tx.consentEvent.create({
      data: {
        tenantId: auth.session.tenantId,
        patientId,
        purpose,
        channels,
        termId: channels.length > 0 ? (latest.termId ?? null) : null,
        givenBy: latest.givenBy,
        givenByGuardianId: latest.givenBy === 'guardian' ? guardianId : null,
        method: latest.method ?? 'verbal_in_person',
        origin: 'duplicate_merge',
        recordedBy: auth.user.id,
        unitId: auth.requestUnitId ?? auth.activeUnitId,
        recordedAt: this.clock.now(),
      },
    });
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action: 'patient.consent_recorded',
        entityType: 'patient',
        entityId: patientId,
        entityLabel: null,
        changes: { purpose, channels, givenBy: latest.givenBy, method: latest.method, origin: 'duplicate_merge' },
      },
      tx,
    );
  }

  /** Releitura de um registro desta pessoa (repetição idempotente). */
  async loadEvent(auth: RequestAuth, patientId: string, eventId: string): Promise<ConsentEvent> {
    void auth;
    return this.db.run(async (tx) => {
      const row = await tx.consentEvent.findFirst({ where: { id: eventId, patientId }, select: EVENT_SELECT });
      if (!row) throw new ProblemException('resource.not_found');
      return toEvent(row);
    });
  }

  private async event(tx: TenantTransactionClient, id: string): Promise<ConsentEvent> {
    return toEvent(await tx.consentEvent.findUniqueOrThrow({ where: { id }, select: EVENT_SELECT }));
  }

  // ---------------------------------------------------------------- termos

  /** Publicados; rascunhos só para quem tem `admin.settings.manage` de rede. Finalidade, versão decrescente. */
  async listTerms(auth: RequestAuth): Promise<ConsentTermList> {
    const withDrafts = networkPermissions(auth.grants).includes('admin.settings.manage');
    return this.db.run(async (tx) => {
      const controllers = await activeControllers(tx);
      const rows = await tx.consentTerm.findMany({
        where: withDrafts ? {} : { status: 'published' },
        select: TERM_SELECT,
        orderBy: [{ purpose: 'asc' }, { version: 'desc' }],
      });
      const currentVersion = new Map<string, number>();
      for (const r of rows) {
        if (r.status === 'published' && r.version > (currentVersion.get(r.purpose) ?? 0)) {
          currentVersion.set(r.purpose, r.version);
        }
      }
      return { items: rows.map((r) => toTerm(r, controllers, currentVersion.get(r.purpose) === r.version)) };
    });
  }

  /** Rascunho com a próxima versão da finalidade. */
  async draftTerm(auth: RequestAuth, client: ClientInfo, input: ConsentTermDraftRequest): Promise<ConsentTerm> {
    return this.db.run(async (tx) => {
      // Uma versão por vez por finalidade: trava a sequência da rede (a constraint única é a última barreira).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`consent_terms:${input.purpose}`}, 0))`;
      const last = await tx.consentTerm.aggregate({ where: { purpose: input.purpose }, _max: { version: true } });
      const version = (last._max.version ?? 0) + 1;
      const created = await tx.consentTerm.create({
        data: {
          tenantId: auth.session.tenantId,
          purpose: input.purpose,
          version,
          status: 'draft',
          body: input.body,
          createdAt: this.clock.now(),
          createdBy: auth.user.id,
        },
        select: { id: true },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'consent_term.drafted',
          entityType: 'consent_term',
          entityId: created.id,
          entityLabel: `${input.purpose} v${version}`,
          changes: { purpose: input.purpose, version },
        },
        tx,
      );
      return this.term(tx, created.id);
    });
  }

  /** Rascunho → publicado, gravando os CNPJs ativos. Publicar de novo devolve o termo como está. */
  async publishTerm(auth: RequestAuth, client: ClientInfo, id: string): Promise<ConsentTerm> {
    return this.db.run(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM consent_terms WHERE id = ${id}::uuid FOR UPDATE`;
      if (rows.length === 0) throw new ProblemException('resource.not_found');
      const term = await tx.consentTerm.findUniqueOrThrow({ where: { id }, select: TERM_SELECT });
      if (term.status === 'published') return this.term(tx, id);
      const controllers = await activeControllers(tx);
      const now = this.clock.now();
      await tx.consentTerm.update({
        where: { id },
        data: {
          status: 'published',
          publishedAt: now < term.createdAt ? term.createdAt : now,
          publishedBy: auth.user.id,
          controllers,
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'consent_term.published',
          entityType: 'consent_term',
          entityId: id,
          entityLabel: `${term.purpose} v${term.version}`,
          changes: { purpose: term.purpose, version: term.version, controllers },
        },
        tx,
      );
      return this.term(tx, id);
    });
  }

  private async term(tx: TenantTransactionClient, id: string): Promise<ConsentTerm> {
    const row = await tx.consentTerm.findUniqueOrThrow({ where: { id }, select: TERM_SELECT });
    const latest = await tx.consentTerm.aggregate({
      where: { purpose: row.purpose, status: 'published' },
      _max: { version: true },
    });
    return toTerm(row, await activeControllers(tx), latest._max.version === row.version);
  }
}

// ---------------------------------------------------------------- auxiliares

const effectiveLink = (l: LinkRow, dependentIsMinor: boolean): boolean =>
  isLegalEffective(
    {
      relationship: l.relationship as GuardianRelationship,
      isLegal: l.isLegal,
      guardianActive: l.guardian.status === 'active',
    },
    dependentIsMinor,
  );

type LatestRow = {
  channels: string[];
  givenBy: string;
  givenByGuardianId: string | null;
  recordedAt: Date;
  termId: string | null;
  method: string;
};

/**
 * Autoria dos registros gravados pelo sistema quando a finalidade ainda não tem registro (vale pelo
 * cadastro, ADR-0043): o próprio titular, presencial e sem termo (só revogações usam este molde).
 */
const SELF_TEMPLATE: LatestConsent = {
  channels: [],
  givenBy: 'self',
  givenByGuardianId: null,
  recordedAt: new Date(0),
  termId: null,
  method: 'verbal_in_person',
};

const toLatest = (row: LatestRow): LatestConsent => ({
  channels: row.channels as ConsentChannel[],
  givenBy: row.givenBy as 'self' | 'guardian',
  givenByGuardianId: row.givenByGuardianId,
  recordedAt: row.recordedAt,
  termId: row.termId,
  method: row.method,
});

/** Último registro por finalidade a partir do histórico (já em ordem decrescente). */
function latestOf(history: readonly EventRow[]): Map<ConsentPurpose, LatestConsent> {
  const latest = new Map<ConsentPurpose, LatestConsent>();
  for (const row of history) {
    const purpose = row.purpose as ConsentPurpose;
    if (!latest.has(purpose)) latest.set(purpose, toLatest(row));
  }
  return latest;
}

function toEvent(row: EventRow): ConsentEvent {
  return {
    id: row.id,
    purpose: row.purpose as ConsentPurpose,
    channels: row.channels as ConsentChannel[],
    term: row.term,
    givenBy: row.givenBy as ConsentEvent['givenBy'],
    givenByGuardian: row.givenByGuardian
      ? { id: row.givenByGuardian.id, displayName: displayNameOf(row.givenByGuardian) }
      : null,
    method: row.method as ConsentEvent['method'],
    origin: row.origin as ConsentEvent['origin'],
    recordedBy: row.recordedByUser ? { userId: row.recordedByUser.id, name: row.recordedByUser.name } : null,
    unitName: row.unit?.name ?? null,
    recordedAt: row.recordedAt.toISOString(),
  };
}

const TERM_SELECT = {
  id: true,
  purpose: true,
  version: true,
  status: true,
  body: true,
  controllers: true,
  createdAt: true,
  publishedAt: true,
  publishedByUser: { select: { id: true, name: true } },
} as const;

type TermRow = {
  id: string;
  purpose: string;
  version: number;
  status: string;
  body: string;
  controllers: unknown;
  createdAt: Date;
  publishedAt: Date | null;
  publishedByUser: { id: string; name: string } | null;
};

/** CNPJs ativos do tenant agora (controladores; decisão 9). */
async function activeControllers(tx: TenantTransactionClient): Promise<ConsentTermController[]> {
  const rows = await tx.legalEntity.findMany({
    where: { status: 'active' },
    select: { cnpj: true, corporateName: true },
    orderBy: [{ corporateName: 'asc' }, { cnpj: 'asc' }],
  });
  return rows.map((r) => ({ cnpj: r.cnpj, corporateName: r.corporateName }));
}

function toTerm(row: TermRow, active: readonly ConsentTermController[], current: boolean): ConsentTerm {
  const published = row.status === 'published';
  const stored = Array.isArray(row.controllers) ? (row.controllers as ConsentTermController[]) : [];
  const controllers = published ? stored : [...active];
  const named = new Set(stored.map((c) => c.cnpj));
  return {
    id: row.id,
    purpose: row.purpose as ConsentPurpose,
    version: row.version,
    status: row.status as ConsentTerm['status'],
    body: row.body,
    controllers,
    // Só a versão vigente (a publicada mais recente da finalidade) pede uma nova publicação (F11).
    controllersOutdated: published && current && active.some((c) => !named.has(c.cnpj)),
    createdAt: row.createdAt.toISOString(),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    publishedBy: row.publishedByUser ? { userId: row.publishedByUser.id, name: row.publishedByUser.name } : null,
  };
}
