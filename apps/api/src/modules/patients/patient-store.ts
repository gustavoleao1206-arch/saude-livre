import { Injectable } from '@nestjs/common';
import {
  type DependentLink,
  type ForeignDocumentInput,
  type ForeignDocumentType,
  type GuardianLink,
  type GuardianRelationship,
  maskCns,
  maskCpf,
  maskForeignDocument,
  type MotherSuggestion,
  type Patient,
  type PatientDirectoryItem,
  type PatientDuplicateCandidate,
  type PatientGuardianMatch,
  type PatientListItem,
  type PatientRef,
  type PatientSex,
  type DuplicateReason,
  type Uf,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import {
  BlindIndex,
  foreignDocumentValue,
  parseForeignDocumentValue,
  PiiCipher,
  type PiiField,
} from '../../core/crypto/pii.js';
import { ProblemException, type ProblemFieldError } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import {
  ageFacts,
  displayNameOf,
  type DuplicateProbe,
  isLegalEffective,
  isoDateOf,
  type MotherCandidate,
  motherMatch,
  pendingFullyChecked,
  pendingIssuesOf,
  possibleDuplicateReason,
  todayIn,
} from './patient-rules.js';

const ACTOR = { select: { id: true, name: true } } as const;

/** Colunas do cadastro lidas pela API (o índice cego nunca sai do banco). */
export const PATIENT_SELECT = {
  tenantId: true,
  id: true,
  isPatient: true,
  fullName: true,
  socialName: true,
  nameKey: true,
  birthDate: true,
  sex: true,
  motherName: true,
  motherUndeclared: true,
  motherKey: true,
  cpfCiphertext: true,
  cpfPending: true,
  cnsCiphertext: true,
  foreignDocType: true,
  foreignDocCountry: true,
  foreignDocCiphertext: true,
  phone1: true,
  phone1Whatsapp: true,
  phone2: true,
  phone2Whatsapp: true,
  email: true,
  postalCode: true,
  street: true,
  number: true,
  complement: true,
  district: true,
  city: true,
  uf: true,
  notes: true,
  registeredUnitId: true,
  status: true,
  inactivationReason: true,
  inactivationNote: true,
  deceasedOn: true,
  duplicateOfId: true,
  inactivatedAt: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  registeredUnit: { select: { name: true } },
  createdByUser: ACTOR,
  updatedByUser: ACTOR,
  inactivatedByUser: ACTOR,
} satisfies Prisma.PatientSelect;

export type PatientRow = Prisma.PatientGetPayload<{ select: typeof PATIENT_SELECT }>;

/** Pessoa resumida dentro de um vínculo. */
const REF_SELECT = {
  tenantId: true,
  id: true,
  fullName: true,
  socialName: true,
  birthDate: true,
  status: true,
  cpfCiphertext: true,
  phone1: true,
  phone1Whatsapp: true,
  phone2: true,
  phone2Whatsapp: true,
} satisfies Prisma.PatientSelect;

type RefRow = Prisma.PatientGetPayload<{ select: typeof REF_SELECT }>;

const LINK_SELECT = {
  id: true,
  patientId: true,
  guardianId: true,
  relationship: true,
  isLegal: true,
  isFinancial: true,
  createdAt: true,
  endedAt: true,
  endReason: true,
  patient: { select: REF_SELECT },
  guardian: { select: REF_SELECT },
} satisfies Prisma.PatientGuardianSelect;

export type LinkRow = Prisma.PatientGuardianGetPayload<{ select: typeof LINK_SELECT }>;

/** Identificadores de uma pessoa, já normalizados pelo contrato. */
export interface IdentifierInput {
  readonly cpf?: string | null | undefined;
  readonly cns?: string | null | undefined;
  readonly foreignDocument?: ForeignDocumentInput | null | undefined;
}

/** Colunas dos identificadores para INSERT/UPDATE (cifrado + índice cego). */
export interface IdentifierColumns {
  cpfCiphertext?: Uint8Array<ArrayBuffer> | null;
  cpfIndex?: Uint8Array<ArrayBuffer> | null;
  cpfPending?: boolean;
  cnsCiphertext?: Uint8Array<ArrayBuffer> | null;
  cnsIndex?: Uint8Array<ArrayBuffer> | null;
  foreignDocType?: string | null;
  foreignDocCountry?: string | null;
  foreignDocCiphertext?: Uint8Array<ArrayBuffer> | null;
  foreignDocIndex?: Uint8Array<ArrayBuffer> | null;
}

/** Pessoa do corpo cujo identificador será conferido, com o caminho dos campos dela. */
export interface IdentifierProbe extends IdentifierInput {
  /** Prefixo do caminho (`''` ou `guardians.0.newGuardian.`). */
  readonly base: string;
}

const UNIQUE_CODES = {
  cpf: 'patient.cpf_duplicate',
  cns: 'patient.cns_duplicate',
  foreign_document: 'patient.foreign_document_duplicate',
} as const;

const FIELD_PATH: Record<PiiField, string> = { cpf: 'cpf', cns: 'cns', foreign_document: 'foreignDocument.number' };

/** Restrição única violada → identificador (corrida entre dois cadastros simultâneos). */
export const UNIQUE_INDEX_FIELD: Record<string, PiiField> = {
  patients_tenant_cpf_index_key: 'cpf',
  patients_tenant_cns_index_key: 'cns',
  patients_tenant_foreign_doc_index_key: 'foreign_document',
};

const phonesOf = (row: {
  phone1: string | null;
  phone1Whatsapp: boolean;
  phone2: string | null;
  phone2Whatsapp: boolean;
}) => [
  ...(row.phone1 ? [{ number: row.phone1, whatsapp: row.phone1Whatsapp }] : []),
  ...(row.phone2 ? [{ number: row.phone2, whatsapp: row.phone2Whatsapp }] : []),
];

/**
 * Acesso ao cadastro de pessoas compartilhado pelos serviços do M02: "hoje" no fuso da unidade,
 * cifragem e índice cego dos identificadores, travas em ordem fixa, montagem das respostas pelo
 * contrato (só máscaras; o texto cifrado e o índice nunca saem) e as conferências de identificador
 * repetido e de provável duplicidade.
 */
@Injectable()
export class PatientStore {
  constructor(
    private readonly cipher: PiiCipher,
    private readonly blind: BlindIndex,
    private readonly clock: ClockService,
  ) {}

  /** "Hoje" no fuso da unidade da requisição (regra de menor de idade e pendências). */
  today(auth: RequestAuth): string {
    const unitId = auth.requestUnitId ?? auth.activeUnitId;
    const unit = auth.units.find((u) => u.id === unitId) ?? auth.units[0];
    return todayIn(unit?.timezone ?? 'America/Sao_Paulo', this.clock.now());
  }

  // ---------------------------------------------------------------- identificadores

  indexOf(field: PiiField, tenantId: string, value: string): Uint8Array<ArrayBuffer> {
    return this.blind.of(field, tenantId, value);
  }

  /** Colunas cifradas + índices dos identificadores ENVIADOS (`null` limpa; ausente não mexe). */
  identifierColumns(tenantId: string, patientId: string, ids: IdentifierInput): IdentifierColumns {
    const owner = { tenantId, patientId };
    const data: IdentifierColumns = {};
    const seal = (field: PiiField, value: string) => this.cipher.seal(owner, field, value);
    if (ids.cpf !== undefined) {
      data.cpfCiphertext = ids.cpf === null ? null : seal('cpf', ids.cpf);
      data.cpfIndex = ids.cpf === null ? null : this.indexOf('cpf', tenantId, ids.cpf);
      if (ids.cpf !== null) data.cpfPending = false;
    }
    if (ids.cns !== undefined) {
      data.cnsCiphertext = ids.cns === null ? null : seal('cns', ids.cns);
      data.cnsIndex = ids.cns === null ? null : this.indexOf('cns', tenantId, ids.cns);
    }
    if (ids.foreignDocument !== undefined) {
      const doc = ids.foreignDocument;
      const value = doc === null ? null : foreignDocumentValue(doc);
      data.foreignDocType = doc?.type ?? null;
      data.foreignDocCountry = doc?.country ?? null;
      data.foreignDocCiphertext = value === null ? null : seal('foreign_document', value);
      data.foreignDocIndex = value === null ? null : this.indexOf('foreign_document', tenantId, value);
    }
    return data;
  }

  /** Identificadores completos (só em "mostrar completo" e na unificação). */
  reveal(row: Pick<PatientRow, 'tenantId' | 'id' | 'cpfCiphertext' | 'cnsCiphertext' | 'foreignDocCiphertext'>): {
    cpf: string | null;
    cns: string | null;
    foreignDocument: { type: ForeignDocumentType; country: string; number: string } | null;
  } {
    const owner = { tenantId: row.tenantId, patientId: row.id };
    const doc = row.foreignDocCiphertext
      ? parseForeignDocumentValue(this.cipher.open(owner, 'foreign_document', row.foreignDocCiphertext))
      : null;
    return {
      cpf: row.cpfCiphertext ? this.cipher.open(owner, 'cpf', row.cpfCiphertext) : null,
      cns: row.cnsCiphertext ? this.cipher.open(owner, 'cns', row.cnsCiphertext) : null,
      foreignDocument: doc ? { type: doc.type as ForeignDocumentType, country: doc.country, number: doc.number } : null,
    };
  }

  cpfHint(row: { tenantId: string; id: string; cpfCiphertext: Uint8Array | null }): string | null {
    if (!row.cpfCiphertext) return null;
    return maskCpf(this.cipher.open({ tenantId: row.tenantId, patientId: row.id }, 'cpf', row.cpfCiphertext));
  }

  /**
   * Identificador já cadastrado na rede (contando inativos), inclusive entre as pessoas do mesmo
   * corpo → `patient.*_duplicate` com `existingId` e o caminho do campo da pessoa certa.
   */
  async assertIdentifiersFree(
    tx: TenantTransactionClient,
    tenantId: string,
    probes: readonly IdentifierProbe[],
    excludeId?: string,
  ): Promise<void> {
    const seen = new Map<string, string>();
    for (const probe of probes) {
      const entries: [PiiField, string][] = [];
      if (probe.cpf) entries.push(['cpf', probe.cpf]);
      if (probe.cns) entries.push(['cns', probe.cns]);
      if (probe.foreignDocument) entries.push(['foreign_document', foreignDocumentValue(probe.foreignDocument)]);
      for (const [field, value] of entries) {
        const errors: ProblemFieldError[] = [{ path: `${probe.base}${FIELD_PATH[field]}`, message: '' }];
        const key = `${field}:${value}`;
        if (seen.has(key)) {
          throw new ProblemException('validation_failed', {
            errors: [{ path: errors[0]!.path, message: 'Mesmo documento de outra pessoa deste cadastro' }],
          });
        }
        seen.set(key, probe.base);
        const index = this.indexOf(field, tenantId, value);
        const where: Prisma.PatientWhereInput =
          field === 'cpf' ? { cpfIndex: index } : field === 'cns' ? { cnsIndex: index } : { foreignDocIndex: index };
        const existing = await tx.patient.findFirst({
          where: { ...where, ...(excludeId ? { id: { not: excludeId } } : {}) },
          select: { id: true },
        });
        if (existing) throw this.duplicateIdentifier(field, existing.id, errors[0]!.path);
      }
    }
  }

  duplicateIdentifier(field: PiiField, existingId: string, path: string): ProblemException {
    const code = UNIQUE_CODES[field];
    const message = {
      cpf: 'Este CPF já está cadastrado na rede',
      cns: 'Este CNS já está cadastrado na rede',
      foreign_document: 'Este documento já está cadastrado na rede',
    }[field];
    return new ProblemException(code, { existingId, errors: [{ path, message }] });
  }

  /** Quem já tem o identificador (depois de uma corrida perdida para a constraint única). */
  async findByIdentifier(
    tx: TenantTransactionClient,
    tenantId: string,
    field: PiiField,
    value: string,
  ): Promise<string | null> {
    const index = this.indexOf(field, tenantId, value);
    const where: Prisma.PatientWhereInput =
      field === 'cpf' ? { cpfIndex: index } : field === 'cns' ? { cnsIndex: index } : { foreignDocIndex: index };
    return (await tx.patient.findFirst({ where, select: { id: true } }))?.id ?? null;
  }

  // ---------------------------------------------------------------- leitura e travas

  async findRow(tx: TenantTransactionClient, id: string): Promise<PatientRow | null> {
    return tx.patient.findUnique({ where: { id }, select: PATIENT_SELECT });
  }

  async requireRow(tx: TenantTransactionClient, id: string): Promise<PatientRow> {
    const row = await this.findRow(tx, id);
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  /**
   * Trava as pessoas em ORDEM FIXA (pelo id), para duas operações sobre vínculos das mesmas
   * pessoas não se cruzarem (2.4.4). Devolve os ids encontrados (RLS: só do tenant).
   */
  async lock(tx: TenantTransactionClient, ids: readonly string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)].sort();
    if (unique.length === 0) return new Set();
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM patients WHERE id = ANY(${unique}::uuid[]) ORDER BY id FOR UPDATE`;
    return new Set(rows.map((r) => r.id));
  }

  /** Vínculos ativos de responsável DESTA pessoa (os responsáveis dela). */
  async activeGuardianLinks(tx: TenantTransactionClient, patientId: string): Promise<LinkRow[]> {
    return tx.patientGuardian.findMany({
      where: { patientId, endedAt: null },
      select: LINK_SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Vínculos ativos em que esta pessoa é o responsável (os dependentes dela). */
  async activeDependentLinks(tx: TenantTransactionClient, guardianId: string): Promise<LinkRow[]> {
    return tx.patientGuardian.findMany({
      where: { guardianId, endedAt: null },
      select: LINK_SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  async findLink(tx: TenantTransactionClient, patientId: string, linkId: string): Promise<LinkRow> {
    // Consulta presa ao registro: vínculo de outra pessoa → 404 (3.4).
    const link = await tx.patientGuardian.findFirst({ where: { id: linkId, patientId }, select: LINK_SELECT });
    if (!link) throw new ProblemException('resource.not_found');
    return link;
  }

  /** O dependente tem vínculo legal efetivo hoje (fora os vínculos ignorados)? */
  hasEffectiveLegal(
    links: readonly LinkRow[],
    dependentBirthDate: string | null,
    today: string,
    ignore: (link: LinkRow) => boolean = () => false,
  ): boolean {
    const { isMinor } = ageFacts(dependentBirthDate, today);
    return links.some(
      (l) =>
        !ignore(l) &&
        l.endedAt === null &&
        isLegalEffective(
          {
            relationship: l.relationship as GuardianRelationship,
            isLegal: l.isLegal,
            guardianActive: l.guardian.status === 'active',
          },
          isMinor,
        ),
    );
  }

  // ---------------------------------------------------------------- a mãe já cadastrada (ADR-0040)

  /** Cadastros (de qualquer situação) cujo `name_key` é um dos nomes de mãe, agrupados pelo nome. */
  async motherCandidates(
    tx: TenantTransactionClient,
    keys: readonly string[],
  ): Promise<Map<string, MotherCandidate[]>> {
    const unique = [...new Set(keys)];
    const byKey = new Map<string, MotherCandidate[]>();
    for (let i = 0; i < unique.length; i += 2000) {
      const rows = await tx.patient.findMany({
        where: { nameKey: { in: unique.slice(i, i + 2000) } },
        select: { id: true, nameKey: true, status: true, sex: true, birthDate: true },
      });
      for (const r of rows) {
        const candidate = { id: r.id, status: r.status, sex: r.sex, birthDate: isoDateOf(r.birthDate) };
        byKey.set(r.nameKey, [...(byKey.get(r.nameKey) ?? []), candidate]);
      }
    }
    return byKey;
  }

  /**
   * `Patient.motherSuggestion`: só para o menor ativo, sem responsável legal efetivo e com o nome da mãe. A mãe vem em
   * `linkable` e `mother_missing_birth_date`.
   */
  private async motherSuggestion(
    tx: TenantTransactionClient,
    row: PatientRow,
    facts: { birthDate: string | null; isMinor: boolean; hasEffectiveLegal: boolean },
    links: { guardianIds: string[]; dependentIds: string[] },
    today: string,
  ): Promise<MotherSuggestion | null> {
    if (row.status !== 'active' || !facts.birthDate || !facts.isMinor || facts.hasEffectiveLegal) return null;
    if (row.motherUndeclared || !row.motherKey) return null;
    const candidates = (await this.motherCandidates(tx, [row.motherKey])).get(row.motherKey) ?? [];
    const match = motherMatch({ id: row.id, birthDate: facts.birthDate, ...links }, candidates, today);
    const mother = match.motherId
      ? await tx.patient.findUnique({ where: { id: match.motherId }, select: REF_SELECT })
      : null;
    return { outcome: match.outcome, mother: mother ? this.ref(mother, today) : null };
  }

  // ---------------------------------------------------------------- respostas

  ref(row: RefRow, today: string): PatientRef {
    const birthDate = isoDateOf(row.birthDate);
    const facts = ageFacts(birthDate, today);
    return {
      id: row.id,
      displayName: displayNameOf(row),
      birthDate,
      age: facts.age,
      isMinor: facts.isMinor,
      status: row.status as PatientRef['status'],
      cpfHint: this.cpfHint(row),
      phones: phonesOf(row),
    };
  }

  private guardianLink(link: LinkRow, today: string): GuardianLink {
    const dependentMinor = ageFacts(isoDateOf(link.patient.birthDate), today).isMinor;
    const effective =
      link.endedAt === null &&
      isLegalEffective(
        {
          relationship: link.relationship as GuardianRelationship,
          isLegal: link.isLegal,
          guardianActive: link.guardian.status === 'active',
        },
        dependentMinor,
      );
    return {
      id: link.id,
      guardian: this.ref(link.guardian, today),
      relationship: link.relationship as GuardianRelationship,
      isLegal: link.isLegal,
      isFinancial: link.isFinancial,
      legalEffective: effective,
      createdAt: link.createdAt.toISOString(),
      endedAt: link.endedAt?.toISOString() ?? null,
      endReason: link.endReason,
    };
  }

  private dependentLink(link: LinkRow, today: string): DependentLink {
    const view = this.guardianLink(link, today);
    return {
      id: link.id,
      dependent: this.ref(link.patient, today),
      relationship: view.relationship,
      isLegal: view.isLegal,
      isFinancial: view.isFinancial,
      legalEffective: view.legalEffective,
    };
  }

  /** Vínculo pelo id (resposta das rotas de responsáveis). */
  async linkView(tx: TenantTransactionClient, linkId: string, today: string): Promise<GuardianLink> {
    const link = await tx.patientGuardian.findUniqueOrThrow({ where: { id: linkId }, select: LINK_SELECT });
    return this.guardianLink(link, today);
  }

  private pendingFor(row: PatientRow | RefRowWithPending, today: string, hasEffectiveLegal: boolean) {
    return pendingIssuesOf(
      {
        isPatient: row.isPatient,
        birthDate: isoDateOf(row.birthDate),
        sex: row.sex,
        hasCpf: row.cpfCiphertext !== null,
        cpfPending: row.cpfPending,
        hasForeignDocument: row.foreignDocCiphertext !== null,
        phoneCount: (row.phone1 ? 1 : 0) + (row.phone2 ? 1 : 0),
        active: row.status === 'active',
        hasEffectiveLegalGuardian: hasEffectiveLegal,
      },
      today,
    );
  }

  /** Cadastro completo pelo contrato (identificadores só mascarados). */
  async view(tx: TenantTransactionClient, id: string, today: string): Promise<Patient> {
    const row = await this.requireRow(tx, id);
    const links = await tx.patientGuardian.findMany({
      where: { OR: [{ patientId: id }, { guardianId: id, endedAt: null }] },
      select: LINK_SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const mine = links.filter((l) => l.patientId === id);
    const active = mine.filter((l) => l.endedAt === null);
    const ended = mine.filter((l) => l.endedAt !== null).sort((a, b) => b.endedAt!.getTime() - a.endedAt!.getTime());
    const dependents = links.filter((l) => l.guardianId === id);
    const birthDate = isoDateOf(row.birthDate);
    const facts = ageFacts(birthDate, today);
    const hasEffectiveLegal = this.hasEffectiveLegal(active, birthDate, today);
    const pendingIssues = this.pendingFor(row, today, hasEffectiveLegal);
    const motherSuggestion = await this.motherSuggestion(
      tx,
      row,
      { birthDate, isMinor: facts.isMinor, hasEffectiveLegal },
      { guardianIds: active.map((l) => l.guardianId), dependentIds: dependents.map((l) => l.patientId) },
      today,
    );
    const owner = { tenantId: row.tenantId, patientId: row.id };
    const cns = row.cnsCiphertext ? this.cipher.open(owner, 'cns', row.cnsCiphertext) : null;
    const doc = row.foreignDocCiphertext
      ? parseForeignDocumentValue(this.cipher.open(owner, 'foreign_document', row.foreignDocCiphertext))
      : null;
    const actor = (u: { id: string; name: string } | null) => (u ? { userId: u.id, name: u.name } : null);
    return {
      id: row.id,
      displayName: displayNameOf(row),
      birthDate,
      age: facts.age,
      isMinor: facts.isMinor,
      isPatient: row.isPatient,
      cpfHint: this.cpfHint(row),
      registeredUnitName: row.registeredUnit.name,
      status: row.status as Patient['status'],
      hasPendingIssues: pendingIssues.length > 0,
      fullName: row.fullName,
      socialName: row.socialName,
      sex: row.sex as PatientSex | null,
      motherName: row.motherName,
      motherUndeclared: row.motherUndeclared,
      cpfPending: row.cpfPending,
      cnsHint: cns ? maskCns(cns) : null,
      foreignDocument: doc
        ? { type: doc.type as ForeignDocumentType, country: doc.country, hint: maskForeignDocument(doc.number) }
        : null,
      phones: phonesOf(row),
      email: row.email,
      address: [row.postalCode, row.street, row.number, row.complement, row.district, row.city, row.uf].some(
        (v) => v !== null,
      )
        ? {
            postalCode: row.postalCode,
            street: row.street,
            number: row.number,
            complement: row.complement,
            district: row.district,
            city: row.city,
            uf: row.uf as Uf | null,
          }
        : null,
      notes: row.notes,
      inactivation:
        row.status === 'inactive' && row.inactivationReason && row.inactivatedAt
          ? {
              reason: row.inactivationReason as NonNullable<Patient['inactivation']>['reason'],
              note: row.inactivationNote,
              deceasedOn: isoDateOf(row.deceasedOn),
              duplicateOfId: row.duplicateOfId,
              inactivatedAt: row.inactivatedAt.toISOString(),
              inactivatedBy: actor(row.inactivatedByUser),
            }
          : null,
      guardians: active.map((l) => this.guardianLink(l, today)),
      dependents: dependents.map((l) => this.dependentLink(l, today)),
      endedGuardians: ended.map((l) => this.guardianLink(l, today)),
      pendingIssues,
      motherSuggestion,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      createdBy: actor(row.createdByUser),
      updatedAt: row.updatedAt.toISOString(),
      updatedBy: actor(row.updatedByUser),
    };
  }

  /** Itens de lista (busca, últimos abertos), na ordem dos ids recebidos. */
  async listItems(tx: TenantTransactionClient, ids: readonly string[], today: string): Promise<PatientListItem[]> {
    return (await this.directoryItems(tx, ids, today)).map(
      ({ pendingIssues: _issues, pendingIssuesChecked: _checked, guardianMatch: _match, ...item }) => item,
    );
  }

  /**
   * (ADR-0073) Os itens da lista com a busca junto, na ordem dos ids: as pendências do cadastro com o texto e, em
   * `matches`, o responsável que trouxe a pessoa. Duas consultas, seja qual for o tamanho da página.
   */
  async directoryItems(
    tx: TenantTransactionClient,
    ids: readonly string[],
    today: string,
    matches: ReadonlyMap<string, PatientGuardianMatch> = new Map(),
  ): Promise<PatientDirectoryItem[]> {
    if (ids.length === 0) return [];
    const rows = await tx.patient.findMany({ where: { id: { in: [...ids] } }, select: LIST_SELECT });
    const minors = rows.filter((r) => ageFacts(isoDateOf(r.birthDate), today).isMinor).map((r) => r.id);
    const links =
      minors.length === 0
        ? []
        : await tx.patientGuardian.findMany({
            where: { patientId: { in: minors }, endedAt: null, isLegal: true },
            select: LINK_SELECT,
          });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      if (!row) return [];
      const birthDate = isoDateOf(row.birthDate);
      const facts = ageFacts(birthDate, today);
      const legal = this.hasEffectiveLegal(
        links.filter((l) => l.patientId === id),
        birthDate,
        today,
      );
      const pendingIssues = this.pendingFor(row, today, legal);
      return [
        {
          id: row.id,
          displayName: displayNameOf(row),
          birthDate,
          age: facts.age,
          isMinor: facts.isMinor,
          isPatient: row.isPatient,
          cpfHint: this.cpfHint(row),
          registeredUnitName: row.registeredUnit.name,
          status: row.status as PatientListItem['status'],
          hasPendingIssues: pendingIssues.length > 0,
          pendingIssues,
          pendingIssuesChecked: pendingFullyChecked({ active: row.status === 'active', birthDate }, today),
          guardianMatch: matches.get(id) ?? null,
        },
      ];
    });
  }

  // ---------------------------------------------------------------- provável duplicidade

  candidate(
    row: {
      tenantId: string;
      id: string;
      fullName: string;
      socialName: string | null;
      birthDate: Date | null;
      cpfCiphertext: Uint8Array | null;
      status: string;
      registeredUnit: { name: string };
    },
    reason: DuplicateReason,
  ): PatientDuplicateCandidate {
    return {
      id: row.id,
      displayName: displayNameOf(row),
      birthDate: isoDateOf(row.birthDate),
      cpfHint: this.cpfHint(row),
      registeredUnitName: row.registeredUnit.name,
      status: row.status as PatientDuplicateCandidate['status'],
      reason,
    };
  }

  /** Quem tem exatamente um dos identificadores (cadastro bloqueado). */
  async exactCandidate(
    tx: TenantTransactionClient,
    tenantId: string,
    ids: IdentifierInput,
    excludeId?: string,
  ): Promise<PatientDuplicateCandidate | null> {
    const checks: [PiiField, string][] = [];
    if (ids.cpf) checks.push(['cpf', ids.cpf]);
    if (ids.cns) checks.push(['cns', ids.cns]);
    if (ids.foreignDocument) checks.push(['foreign_document', foreignDocumentValue(ids.foreignDocument)]);
    for (const [field, value] of checks) {
      const index = this.indexOf(field, tenantId, value);
      const where: Prisma.PatientWhereInput =
        field === 'cpf' ? { cpfIndex: index } : field === 'cns' ? { cnsIndex: index } : { foreignDocIndex: index };
      const row = await tx.patient.findFirst({
        where: { ...where, ...(excludeId ? { id: { not: excludeId } } : {}) },
        select: CANDIDATE_SELECT,
      });
      if (row) return this.candidate(row, field);
    }
    return null;
  }

  /**
   * Prováveis duplicados (2.4.3) entre os cadastros com a mesma data de nascimento, fora os
   * inativados como duplicado e os ids excluídos.
   */
  async possibleDuplicates(
    tx: TenantTransactionClient,
    probe: DuplicateProbe,
    exclude: readonly string[] = [],
  ): Promise<PatientDuplicateCandidate[]> {
    if (!probe.birthDate) return [];
    const rows = await tx.patient.findMany({
      where: {
        birthDate: new Date(`${probe.birthDate}T00:00:00.000Z`),
        id: { notIn: [...exclude] },
        // `NOT (motivo = 'duplicate')` seria nulo para quem não tem motivo: o OR mantém os ativos.
        OR: [{ inactivationReason: null }, { inactivationReason: { not: 'duplicate' } }],
      },
      select: { ...CANDIDATE_SELECT, nameKey: true, motherKey: true },
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
      take: 200,
    });
    return rows.flatMap((row) => {
      const reason = possibleDuplicateReason(probe, {
        nameKey: row.nameKey,
        birthDate: isoDateOf(row.birthDate),
        motherKey: row.motherKey,
      });
      return reason ? [this.candidate(row, reason)] : [];
    });
  }
}

const LIST_SELECT = {
  tenantId: true,
  id: true,
  isPatient: true,
  fullName: true,
  socialName: true,
  birthDate: true,
  sex: true,
  cpfCiphertext: true,
  cpfPending: true,
  foreignDocCiphertext: true,
  phone1: true,
  phone2: true,
  status: true,
  registeredUnit: { select: { name: true } },
} satisfies Prisma.PatientSelect;

type RefRowWithPending = Prisma.PatientGetPayload<{ select: typeof LIST_SELECT }>;

const CANDIDATE_SELECT = {
  tenantId: true,
  id: true,
  fullName: true,
  socialName: true,
  birthDate: true,
  cpfCiphertext: true,
  status: true,
  registeredUnit: { select: { name: true } },
} satisfies Prisma.PatientSelect;
