import { randomInt, randomUUIDv7 } from 'node:crypto';
import {
  ageOn,
  CONSENT_PURPOSES,
  type ConsentChannel,
  type ConsentPurpose,
  type ForeignDocumentInput,
  type GuardianRelationship,
  isValidCpf,
  isValidCns,
  normalizePhone,
} from '@sl/contracts';
import { BlindIndex, foreignDocumentValue, PiiCipher } from '../../core/crypto/pii.js';
import type { Env } from '../../core/config/env.js';
import { runInTenantTransaction, type TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { nameColumns } from '../../modules/patients/patient-rules.js';

/*
 * (M02) Termos de consentimento e pessoas da rede criados pelo `admin:bootstrap`:
 * - rede real: os termos nascem como RASCUNHO, para a assessoria jurídica revisar antes de o
 *   administrador publicar (2.4.6);
 * - demonstração (`--demo`): termos publicados e cerca de 20 pessoas FICTÍCIAS, com CPFs e CNS
 *   gerados aqui (dígitos verificadores calculados; nenhuma lista externa), famílias com
 *   responsáveis, um estrangeiro, um curatelado, um duplicado, um falecido e cadastros com pendência.
 */

const DRAFT_NOTICE =
  '[RASCUNHO — texto provisório; precisa da revisão da assessoria jurídica antes da publicação.]\n\n';

const TERM_BODIES: Record<ConsentPurpose, string> = {
  vaccination_reminders:
    'Autorizo a rede a me enviar lembretes das próximas doses e das campanhas de vacinação pelos canais ' +
    'que eu escolher. Posso revogar a qualquer momento, em qualquer unidade.',
  promotions:
    'Autorizo a rede a me enviar ofertas e promoções de vacinas e serviços pelos canais que eu escolher. ' +
    'Esta autorização é opcional e pode ser revogada a qualquer momento, em qualquer unidade.',
  // M11 (0.12.0): texto curto; a minuta completa está em `.ai/legal/termo-historico-vacinal-minuta.md`.
  vaccine_history_offers:
    'Autorizo a rede a usar o meu histórico de vacinas, e o do menor sob minha responsabilidade, para me ' +
    'avisar das doses recomendadas pelo calendário e me oferecer essas vacinas, com o preço da unidade, ' +
    'pelos canais que eu escolher. Posso revogar a qualquer momento, respondendo SAIR ou em qualquer unidade.',
};

export interface PatientSeedContext {
  readonly tenantId: string;
  readonly adminId: string;
  readonly unitIds: readonly string[];
  readonly now: Date;
}

/** Rede real: os dois termos como rascunho (texto provisório, sem validade até a revisão). */
export async function seedConsentTermDrafts(owner: PrismaClient, ctx: PatientSeedContext): Promise<number> {
  await runInTenantTransaction(owner, { tenantId: ctx.tenantId }, async (tx) => {
    for (const purpose of CONSENT_PURPOSES) {
      await tx.consentTerm.create({
        data: {
          tenantId: ctx.tenantId,
          purpose,
          version: 1,
          status: 'draft',
          body: `${DRAFT_NOTICE}${TERM_BODIES[purpose]}`,
          createdAt: ctx.now,
          createdBy: ctx.adminId,
        },
      });
    }
  });
  return CONSENT_PURPOSES.length;
}

// ---------------------------------------------------------------- dados fictícios

function syntheticCpf(): string {
  for (;;) {
    const base = Array.from({ length: 9 }, () => randomInt(10));
    const dv = (ds: number[]) => {
      const r = (ds.reduce((acc, d, i) => acc + d * (ds.length + 1 - i), 0) * 10) % 11;
      return r === 10 ? 0 : r;
    };
    const d1 = dv(base);
    const cpf = `${base.join('')}${d1}${dv([...base, d1])}`;
    if (isValidCpf(cpf)) return cpf;
  }
}

function syntheticCns(): string {
  for (;;) {
    const head = `8${Array.from({ length: 13 }, () => randomInt(10)).join('')}`;
    const sum = head.split('').reduce((acc, d, i) => acc + Number(d) * (15 - i), 0);
    const last = (11 - (sum % 11)) % 11;
    const cns = `${head}${last}`;
    if (last < 10 && isValidCns(cns)) return cns;
  }
}

/** `AAAA-MM-DD` de `years` anos e `days` dias atrás. */
const bornAgo = (now: Date, years: number, days = 0): string => {
  const d = new Date(Date.UTC(now.getUTCFullYear() - years, now.getUTCMonth(), now.getUTCDate() - days));
  return d.toISOString().slice(0, 10);
};

interface DemoPerson {
  readonly key: string;
  readonly fullName: string;
  readonly socialName?: string;
  readonly birth: [years: number, days?: number];
  readonly sex: 'female' | 'male' | 'not_informed';
  readonly isPatient?: boolean;
  readonly motherName?: string;
  readonly cpf?: boolean;
  readonly cpfPending?: boolean;
  readonly cns?: boolean;
  readonly foreign?: ForeignDocumentInput;
  readonly phone?: string;
  readonly whatsapp?: boolean;
  readonly email?: string;
  readonly unit: number;
}

const PEOPLE: readonly DemoPerson[] = [
  {
    key: 'juliana',
    fullName: 'Juliana Cavalcanti Moura',
    birth: [32, 40],
    sex: 'female',
    cpf: true,
    cns: true,
    phone: '82 98811-2001',
    whatsapp: true,
    email: 'juliana.demo@rede-demo.test',
    unit: 0,
  },
  {
    key: 'pedro',
    fullName: 'Pedro Cavalcanti Moura',
    birth: [4, 120],
    sex: 'male',
    motherName: 'Juliana Cavalcanti Moura',
    cpfPending: true,
    unit: 0,
  },
  {
    key: 'livia',
    fullName: 'Lívia Cavalcanti Moura',
    birth: [0, 200],
    sex: 'female',
    motherName: 'Juliana Cavalcanti Moura',
    cpf: true,
    unit: 0,
  },
  {
    key: 'ricardo',
    fullName: 'Ricardo Albuquerque Lins',
    birth: [41, 10],
    sex: 'male',
    cpf: true,
    phone: '81 99712-3002',
    whatsapp: true,
    unit: 1,
  },
  {
    key: 'sofia',
    fullName: 'Sofia Albuquerque Lins',
    birth: [12, 75],
    sex: 'female',
    motherName: 'Patrícia Albuquerque Lins',
    cpf: true,
    cns: true,
    unit: 1,
  },
  {
    key: 'teresa',
    fullName: 'Teresa Albuquerque',
    birth: [68, 300],
    sex: 'female',
    isPatient: true,
    cpf: true,
    phone: '81 3221-4003',
    unit: 1,
  },
  {
    key: 'severino',
    fullName: 'Severino Barbosa Neto',
    birth: [82, 15],
    sex: 'male',
    cpf: true,
    cns: true,
    phone: '71 98102-5004',
    unit: 2,
  },
  {
    key: 'marcos',
    fullName: 'Marcos Barbosa',
    birth: [51, 60],
    sex: 'male',
    isPatient: false,
    cpf: true,
    phone: '71 99203-6005',
    whatsapp: true,
    email: 'marcos.demo@rede-demo.test',
    unit: 2,
  },
  {
    key: 'lucia',
    fullName: 'Lucía Fernández',
    birth: [28, 90],
    sex: 'female',
    foreign: { type: 'passport', country: 'AR', number: 'AAB123456' },
    phone: '+54 9 11 2345-6789',
    whatsapp: true,
    unit: 3,
  },
  {
    key: 'clara',
    fullName: 'Carlos Eduardo Feitosa',
    socialName: 'Clara Feitosa',
    birth: [24, 33],
    sex: 'not_informed',
    cpf: true,
    phone: '85 98444-7007',
    whatsapp: true,
    unit: 3,
  },
  { key: 'antonio', fullName: 'Antônio Gusmão', birth: [60, 5], sex: 'male', cpf: true, unit: 0 },
  // Duplicado já unificado: o CNS foi levado para o cadastro correto (2.4.7); o duplicado ficou sem documento.
  {
    key: 'mariajose',
    fullName: 'Maria José da Silva',
    birth: [45, 210],
    sex: 'female',
    cpf: true,
    cns: true,
    phone: '82 98555-8008',
    unit: 0,
  },
  {
    key: 'mariajose2',
    fullName: 'Maria Jose da Silva',
    birth: [45, 210],
    sex: 'female',
    cpfPending: false,
    phone: '82 98555-8008',
    unit: 1,
  },
  {
    key: 'jose',
    fullName: 'José Pereira Holanda',
    birth: [90, 100],
    sex: 'male',
    cpf: true,
    phone: '82 3326-9009',
    unit: 0,
  },
  {
    key: 'helena',
    fullName: 'Helena Dantas Rocha',
    birth: [37, 250],
    sex: 'female',
    cpf: true,
    phone: '79 99876-1010',
    whatsapp: true,
    email: 'helena.demo@rede-demo.test',
    unit: 2,
  },
  {
    key: 'davi',
    fullName: 'Davi Dantas Rocha',
    birth: [7, 18],
    sex: 'male',
    motherName: 'Helena Dantas Rocha',
    cpf: true,
    unit: 2,
  },
  {
    key: 'bia',
    fullName: 'Beatriz Dantas Rocha',
    birth: [7, 18],
    sex: 'female',
    motherName: 'Helena Dantas Rocha',
    cpfPending: true,
    unit: 2,
  },
  {
    key: 'joao',
    fullName: 'João Victor Lima',
    birth: [19, 140],
    sex: 'male',
    cpf: true,
    phone: '84 99111-2011',
    unit: 3,
  },
  {
    key: 'ana',
    fullName: 'Ana Luiza Holanda Prado',
    birth: [55, 12],
    sex: 'female',
    cpf: true,
    cns: true,
    phone: '83 98222-3012',
    whatsapp: true,
    unit: 1,
  },
];

const LINKS: readonly {
  dependent: string;
  guardian: string;
  relationship: GuardianRelationship;
  isLegal: boolean;
  isFinancial: boolean;
}[] = [
  { dependent: 'pedro', guardian: 'juliana', relationship: 'mother', isLegal: true, isFinancial: true },
  { dependent: 'livia', guardian: 'juliana', relationship: 'mother', isLegal: true, isFinancial: true },
  { dependent: 'sofia', guardian: 'ricardo', relationship: 'father', isLegal: true, isFinancial: false },
  { dependent: 'sofia', guardian: 'teresa', relationship: 'grandparent', isLegal: false, isFinancial: true },
  { dependent: 'severino', guardian: 'marcos', relationship: 'curator', isLegal: true, isFinancial: true },
  { dependent: 'davi', guardian: 'helena', relationship: 'mother', isLegal: true, isFinancial: true },
  { dependent: 'bia', guardian: 'helena', relationship: 'mother', isLegal: true, isFinancial: true },
];

const CONSENTS: readonly {
  person: string;
  purpose: ConsentPurpose;
  channels: ConsentChannel[];
  by?: string;
}[] = [
  { person: 'juliana', purpose: 'vaccination_reminders', channels: ['whatsapp', 'email'] },
  { person: 'juliana', purpose: 'promotions', channels: ['email'] },
  { person: 'pedro', purpose: 'vaccination_reminders', channels: ['whatsapp'], by: 'juliana' },
  { person: 'livia', purpose: 'vaccination_reminders', channels: ['whatsapp'], by: 'juliana' },
  { person: 'sofia', purpose: 'vaccination_reminders', channels: ['whatsapp', 'sms'], by: 'ricardo' },
  { person: 'severino', purpose: 'vaccination_reminders', channels: ['phone_call'], by: 'marcos' },
  { person: 'helena', purpose: 'vaccination_reminders', channels: ['whatsapp'] },
  { person: 'helena', purpose: 'promotions', channels: [] },
  { person: 'davi', purpose: 'vaccination_reminders', channels: ['whatsapp'], by: 'helena' },
  { person: 'ana', purpose: 'promotions', channels: ['whatsapp', 'sms'] },
];

/**
 * Demonstração: termos publicados (com os CNPJs ativos como controladores) e as pessoas fictícias,
 * cifradas como a API grava (subchave de dados pessoais e índice cego da rede).
 */
export async function seedDemoPatients(
  owner: PrismaClient,
  env: Pick<Env, 'DATA_ENCRYPTION_KEY' | 'BLIND_INDEX_KEY'>,
  ctx: PatientSeedContext,
): Promise<{ people: number; links: number; consents: number }> {
  const cipher = new PiiCipher(env);
  const blind = new BlindIndex(env);
  const today = ctx.now.toISOString().slice(0, 10);
  const ids = new Map(PEOPLE.map((p) => [p.key, randomUUIDv7()]));
  const idOf = (key: string) => ids.get(key)!;
  const bytes = (b: Uint8Array) => b as Uint8Array<ArrayBuffer>;

  await runInTenantTransaction(owner, { tenantId: ctx.tenantId }, async (tx) => {
    const controllers = (
      await tx.legalEntity.findMany({ where: { status: 'active' }, select: { cnpj: true, corporateName: true } })
    ).map((l) => ({ cnpj: l.cnpj, corporateName: l.corporateName }));
    const terms = new Map<ConsentPurpose, string>();
    for (const purpose of CONSENT_PURPOSES) {
      const term = await tx.consentTerm.create({
        data: {
          tenantId: ctx.tenantId,
          purpose,
          version: 1,
          status: 'draft',
          body: `[Demonstração — sem validade jurídica.]\n\n${TERM_BODIES[purpose]}`,
          createdAt: ctx.now,
          createdBy: ctx.adminId,
        },
        select: { id: true },
      });
      await tx.consentTerm.update({
        where: { id: term.id },
        data: { status: 'published', publishedAt: ctx.now, publishedBy: ctx.adminId, controllers },
      });
      terms.set(purpose, term.id);
    }

    for (const person of PEOPLE) {
      const id = idOf(person.key);
      const owner_ = { tenantId: ctx.tenantId, patientId: id };
      const cpf = person.cpf ? syntheticCpf() : null;
      const cns = person.cns ? syntheticCns() : null;
      const doc = person.foreign ? foreignDocumentValue(person.foreign) : null;
      const birthDate = bornAgo(ctx.now, ...person.birth);
      const phone = person.phone ? normalizePhone(person.phone) : null;
      await tx.patient.create({
        data: {
          tenantId: ctx.tenantId,
          id,
          isPatient: person.isPatient ?? true,
          fullName: person.fullName,
          socialName: person.socialName ?? null,
          ...nameColumns({
            fullName: person.fullName,
            socialName: person.socialName ?? null,
            motherName: person.motherName ?? null,
          }),
          birthDate: new Date(`${birthDate}T00:00:00.000Z`),
          sex: person.sex,
          motherName: person.motherName ?? null,
          cpfCiphertext: cpf ? bytes(cipher.seal(owner_, 'cpf', cpf)) : null,
          cpfIndex: cpf ? bytes(blind.of('cpf', ctx.tenantId, cpf)) : null,
          cpfPending: person.cpfPending === true && ageOn(birthDate, today) < 18,
          cnsCiphertext: cns ? bytes(cipher.seal(owner_, 'cns', cns)) : null,
          cnsIndex: cns ? bytes(blind.of('cns', ctx.tenantId, cns)) : null,
          foreignDocType: person.foreign?.type ?? null,
          foreignDocCountry: person.foreign?.country ?? null,
          foreignDocCiphertext: doc ? bytes(cipher.seal(owner_, 'foreign_document', doc)) : null,
          foreignDocIndex: doc ? bytes(blind.of('foreign_document', ctx.tenantId, doc)) : null,
          phone1: phone,
          phone1Whatsapp: phone !== null && person.whatsapp === true,
          email: person.email ?? null,
          registeredUnitId: ctx.unitIds[person.unit % ctx.unitIds.length]!,
          createdAt: ctx.now,
          createdBy: ctx.adminId,
          updatedAt: ctx.now,
          updatedBy: ctx.adminId,
        },
      });
    }
    for (const link of LINKS) {
      await tx.patientGuardian.create({
        data: {
          tenantId: ctx.tenantId,
          patientId: idOf(link.dependent),
          guardianId: idOf(link.guardian),
          relationship: link.relationship,
          isLegal: link.isLegal,
          isFinancial: link.isFinancial,
          createdAt: ctx.now,
          createdBy: ctx.adminId,
        },
      });
    }
    for (const consent of CONSENTS) {
      await tx.consentEvent.create({
        data: {
          tenantId: ctx.tenantId,
          patientId: idOf(consent.person),
          purpose: consent.purpose,
          channels: consent.channels,
          termId: consent.channels.length > 0 ? terms.get(consent.purpose)! : null,
          givenBy: consent.by ? 'guardian' : 'self',
          givenByGuardianId: consent.by ? idOf(consent.by) : null,
          method: consent.by ? 'signed_form' : 'verbal_in_person',
          recordedBy: ctx.adminId,
          unitId: ctx.unitIds[0]!,
          recordedAt: ctx.now,
        },
      });
    }
    await inactivate(tx, idOf('mariajose2'), ctx, { reason: 'duplicate', duplicateOfId: idOf('mariajose') });
    await inactivate(tx, idOf('jose'), ctx, { reason: 'deceased', deceasedOn: bornAgo(ctx.now, 0, 30) });
  });
  return { people: PEOPLE.length, links: LINKS.length, consents: CONSENTS.length };
}

async function inactivate(
  tx: TenantTransactionClient,
  id: string,
  ctx: PatientSeedContext,
  how: { reason: 'duplicate'; duplicateOfId: string } | { reason: 'deceased'; deceasedOn: string },
): Promise<void> {
  await tx.patient.update({
    where: { id },
    data: {
      status: 'inactive',
      inactivationReason: how.reason,
      duplicateOfId: how.reason === 'duplicate' ? how.duplicateOfId : null,
      deceasedOn: how.reason === 'deceased' ? new Date(`${how.deceasedOn}T00:00:00.000Z`) : null,
      inactivatedAt: ctx.now,
      inactivatedBy: ctx.adminId,
      version: 2,
      updatedAt: ctx.now,
      updatedBy: ctx.adminId,
    },
  });
}
