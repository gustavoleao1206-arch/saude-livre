import { Injectable } from '@nestjs/common';
import {
  type ApplicationDose,
  type ConsentChannel,
  type CrmContact,
  type CrmContactHistoryQueryParsed,
  type CrmContactListItem,
  type CrmContactListPage,
  type CrmContactListQueryParsed,
  type CrmContactOutcome,
  type CrmContactPage,
  type CrmContactVoidReason,
  type CrmDueLine,
  type CrmList,
  type CrmPurchasedDose,
  type CrmVaccinePrice,
  type GuardianRelationship,
  type ScheduleDose,
  type VaccineCardGroup,
  CRM_CONTACT_VOID_WINDOW_HOURS,
  CRM_LIST_PURPOSE,
  CrmContactCreateRequestSchema,
  VACCINATION_SCHEDULE_VERSION,
  vaccinationStatus,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { ConsentsService } from '../patients/consents.service.js';
import {
  ageFacts,
  consentStatuses,
  displayNameOf,
  isLegalEffective,
  isoDateOf,
  type LatestConsent,
  recordApplies,
  todayIn,
} from '../patients/patient-rules.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { currentPrices, priceKey } from '../sales/sales-config.service.js';
import { compareItems, type ContactData, contactFacts, inCooldown, sortKeyOf, visibleContact } from './crm-rules.js';

export type CrmContactCreateInput = z.output<typeof CrmContactCreateRequestSchema>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

/** Situações do direito de dose que ainda vão ser aplicadas. */
const OPEN_ENTITLEMENT = ['pending', 'scheduled', 'reserved'];
/**
 * (M07a) Doses compradas que ainda precisam de contato: só as pendentes. A agendada ou reservada já tem horário e sai
 * da lista; nas oportunidades, qualquer dose a aplicar da linha continua tirando a linha.
 */
const TO_CONTACT = 'pending';

const NO_CONTACT = { phone: false, whatsapp: false, email: false } as const;
const hasAnyContact = (c: ContactData) => c.phone1 !== null || c.phone2 !== null || c.email !== null;

type ConsentRow = {
  patientId: string;
  channels: string[];
  givenBy: string;
  givenByGuardianId: string | null;
  recordedAt: Date;
};

type PersonRow = ContactData & {
  id: string;
  fullName: string;
  socialName: string | null;
  birthDate: Date | null;
  status: string;
  duplicateOfId: string | null;
  registeredUnitId: string;
};

const PERSON_SELECT = {
  id: true,
  fullName: true,
  socialName: true,
  birthDate: true,
  status: true,
  duplicateOfId: true,
  registeredUnitId: true,
  phone1: true,
  phone1Whatsapp: true,
  phone2: true,
  phone2Whatsapp: true,
  email: true,
} as const;

/** Uma pessoa da lista, antes de cortar a página. */
type Entry = { key: string; id: string; item: CrmContactListItem };

/**
 * M11 — CRM comercial, modo A (ADR-0017): a lista de contatos da recepção, calculada na hora pelo cartão de
 * vacinas, e o registro de cada contato. Nada é enviado pelo sistema.
 */
@Injectable()
export class CrmService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly consents: ConsentsService,
  ) {}

  // ================================================================ lista

  async contactList(
    auth: RequestAuth,
    client: ClientInfo,
    query: CrmContactListQueryParsed,
  ): Promise<CrmContactListPage> {
    if (!unitsWith(auth.grants, auth.units, 'crm.read').includes(query.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você vê a lista do CRM');
    }
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('crm_contact_list', owner, query.cursor) : null;
    const now = this.clock.now();
    const today = todayIn(this.timezoneOf(auth, query.unitId), now);
    return this.db.run(async (tx) => {
      let entries = await this.evaluate(tx, query.unitId, query.list, today, now, null, query.origin === 'package');
      if (query.group) {
        entries = entries
          .map((e) => ({ ...e, item: { ...e.item, lines: e.item.lines.filter((l) => l.group === query.group) } }))
          .filter((e) => e.item.lines.length > 0)
          .map((e) => ({ ...e, key: sortKeyOf(e.item) }))
          .sort(compareItems);
      }
      // Mantenha irmãos e outros beneficiários do mesmo contato juntos na lista específica.
      if (query.origin === 'package') {
        entries = entries.map((entry) => ({ ...entry, key: entry.item.contact.personId })).sort(compareItems);
      }
      if (after) entries = entries.filter((e) => compareItems(e, { key: after.name, id: after.id }) > 0);
      const page = pageFrom(entries, query.limit, (last) =>
        this.cursors.encodeName('crm_contact_list', owner, { name: last.key, id: last.id }),
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'crm.contact_list_viewed',
          entityType: 'unit',
          entityId: query.unitId,
          entityLabel: null,
          changes: { list: query.list, results: page.items.length },
        },
        tx,
      );
      return {
        items: page.items.map((e) => e.item),
        nextCursor: page.nextCursor,
        evaluatedOn: today,
        scheduleVersion: VACCINATION_SCHEDULE_VERSION,
      };
    });
  }

  // ================================================================ registro do contato

  async register(auth: RequestAuth, client: ClientInfo, input: CrmContactCreateInput): Promise<CrmContact> {
    if (!unitsWith(auth.grants, auth.units, 'crm.contact').includes(input.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você registra contatos do CRM');
    }
    const now = this.clock.now();
    const today = todayIn(this.timezoneOf(auth, input.unitId), now);
    return this.db.run(async (tx) => {
      // Trava a pessoa: o consentimento lido é o que vale até o fim (a revogação concorrente espera).
      await tx.$executeRaw`SELECT 1 FROM patients WHERE id = ${input.personId}::uuid FOR UPDATE`;
      const [entry] = await this.evaluate(
        tx,
        input.unitId,
        input.list,
        today,
        now,
        input.personId,
        input.origin === 'package',
      );
      if (!entry) throw new ProblemException('crm.not_in_list');
      if (!entry.item.channels.includes(input.channel)) throw new ProblemException('crm.channel_not_allowed');
      const lines = new Set(entry.item.lines.map((l) => l.group));
      if (input.groups.some((g) => !lines.has(g))) {
        throw fieldError('groups', 'Escolha só as vacinas da lista desta pessoa');
      }
      const consentEventId =
        input.outcome === 'opted_out'
          ? await this.consents.revokeFromCrm(tx, auth, client, input.personId, CRM_LIST_PURPOSE[input.list])
          : null;
      const row = await tx.crmContact.create({
        data: {
          tenantId: auth.session.tenantId,
          unitId: input.unitId,
          patientId: input.personId,
          contactedPersonId: entry.item.contact.personId,
          list: input.list,
          channel: input.channel,
          outcome: input.outcome,
          cardGroups: input.groups,
          consentEventId,
          createdBy: auth.user.id,
          createdAt: now,
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'crm.contact_registered',
          entityType: 'patient',
          entityId: input.personId,
          entityLabel: null,
          changes: {
            list: input.list,
            channel: input.channel,
            outcome: input.outcome,
            consentRevoked: consentEventId !== null,
          },
        },
        tx,
      );
      return (await this.views(tx, [row]))[0]!;
    });
  }

  /**
   * Anula o registro do contato (0.23.0, C-23, G12): o autor nas primeiras 24 horas; depois, ou num registro de
   * outra pessoa, quem tem `crm.void` na unidade. Motivo de lista fechada; o registro fica no histórico, marcado,
   * e sai da lista e do resfriamento. A revogação gravada junto não volta (só pela autorização do titular).
   */
  async voidContact(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    reason: CrmContactVoidReason,
  ): Promise<CrmContact> {
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM crm_contacts WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.crmContact.findUnique({ where: { id } });
      if (!row || !unitsWith(auth.grants, auth.units, 'crm.contact').includes(row.unitId)) {
        throw new ProblemException('resource.not_found');
      }
      if (row.voidedAt) return (await this.views(tx, [row]))[0]!;
      const byAuthor =
        row.createdBy === auth.user.id &&
        now.getTime() - row.createdAt.getTime() <= CRM_CONTACT_VOID_WINDOW_HOURS * 60 * 60 * 1000;
      if (!byAuthor && !hasAt(auth.grants, row.unitId, 'crm.void')) throw new ProblemException('crm.void_not_allowed');
      const voided = await tx.crmContact.update({
        where: { id },
        data: { voidedAt: now, voidedBy: auth.user.id, voidReason: reason },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: row.unitId,
          unitName: null,
          action: 'crm.contact_voided',
          entityType: 'patient',
          entityId: row.patientId,
          entityLabel: null,
          changes: { contactId: id, list: row.list, outcome: row.outcome, reason, byAuthor },
        },
        tx,
      );
      return (await this.views(tx, [voided]))[0]!;
    });
  }

  async history(auth: RequestAuth, query: CrmContactHistoryQueryParsed): Promise<CrmContactPage> {
    if (!unitsWith(auth.grants, auth.units, 'crm.read').includes(query.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você vê a lista do CRM');
    }
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('crm_contacts', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await tx.crmContact.findMany({
        where: {
          unitId: query.unitId,
          ...(query.personId ? { patientId: query.personId } : {}),
          ...(after ? { id: { lt: after.id } } : {}),
        },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('crm_contacts', owner, { name: last.id, id: last.id }),
      );
      return { items: await this.views(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  // ================================================================ cálculo da lista

  /**
   * A lista de uma unidade (ou só uma pessoa, no registro do contato), já em ordem. Sob demanda (ADR-0017):
   * pessoa ativa que não pediu para não receber (o cadastro autoriza, ADR-0043) → unidade da pessoa (C9) → doses (rede inteira, sem estornadas nem
   * anuladas, juntando os cadastros marcados como duplicados dela) → `vaccinationStatus` → linhas que ela já
   * pode tomar → doses compradas ou oportunidades → janela de 30 dias.
   */
  private async evaluate(
    tx: TenantTransactionClient,
    unitId: string,
    list: CrmList,
    today: string,
    now: Date,
    onlyPersonId: string | null,
    packagesOnly = false,
  ): Promise<Entry[]> {
    if (packagesOnly && list !== 'purchased') throw fieldError('origin', 'Escolha a lista de doses compradas');
    const purpose = CRM_LIST_PURPOSE[list];
    // ADR-0043: o cadastro autoriza a comunicação. Entram as pessoas ativas; só sai quem pediu para não
    // receber (último registro da finalidade sem canais). Nas doses compradas, só quem tem dose a contatar
    // vendida nesta unidade (ela ou um cadastro duplicado dela).
    let scope: string[] | null = onlyPersonId ? [onlyPersonId] : null;
    if (!onlyPersonId && list === 'purchased') {
      const buyers = await tx.doseEntitlement.findMany({
        where: {
          soldUnitId: unitId,
          status: TO_CONTACT,
          beneficiaryPersonId: { not: null },
          ...(packagesOnly ? { packageItemPosition: { not: null } } : {}),
        },
        select: { beneficiaryPersonId: true },
        distinct: ['beneficiaryPersonId'],
      });
      if (buyers.length === 0) return [];
      const found = await tx.patient.findMany({
        where: { id: { in: buyers.map((b) => b.beneficiaryPersonId!) } },
        select: { id: true, duplicateOfId: true },
      });
      scope = [...new Set(found.map((f) => f.duplicateOfId ?? f.id))];
    }
    // Só quem é paciente: o responsável cadastrado só como responsável é contatado pela criança, não entra na lista.
    const active = (await tx.patient.findMany({
      where: { status: 'active', isPatient: true, ...(scope ? { id: { in: scope } } : {}) },
      select: PERSON_SELECT,
    })) as PersonRow[];
    if (active.length === 0) return [];
    const consentRows = await tx.$queryRaw<ConsentRow[]>`
      SELECT DISTINCT ON (patient_id)
             patient_id AS "patientId", channels, given_by AS "givenBy",
             given_by_guardian_id AS "givenByGuardianId", recorded_at AS "recordedAt"
        FROM consent_events
       WHERE purpose = ${purpose}
         AND patient_id = ANY(${active.map((p) => p.id)}::uuid[])
       ORDER BY patient_id, recorded_at DESC, id DESC`;
    const recordOf = new Map(consentRows.map((r) => [r.patientId, r]));
    const people = active.filter((p) => (recordOf.get(p.id)?.channels.length ?? 1) > 0);
    if (people.length === 0) return [];
    const ids = people.map((p) => p.id);

    // Cadastros marcados como duplicados de cada pessoa: as doses e as vendas deles contam para ela.
    const duplicates = await tx.patient.findMany({
      where: { duplicateOfId: { in: ids } },
      select: { id: true, duplicateOfId: true },
    });
    const mainOf = new Map<string, string>(ids.map((id) => [id, id]));
    for (const d of duplicates) mainOf.set(d.id, d.duplicateOfId!);
    const allIds = [...mainOf.keys()];

    // Os vínculos vigentes (responsável legal efetivo do menor) e quem pode atender: quem registrou a
    // autorização ou, pelo cadastro, o responsável legal do menor.
    const links = await tx.patientGuardian.findMany({
      where: { patientId: { in: ids }, endedAt: null },
      select: {
        patientId: true,
        guardianId: true,
        relationship: true,
        isLegal: true,
        guardian: { select: { status: true } },
      },
    });
    const guardianIds = [
      ...new Set([
        ...consentRows.map((r) => r.givenByGuardianId).filter((g): g is string => !!g),
        ...links.map((l) => l.guardianId),
      ]),
    ];
    const guardians = new Map(
      (
        (await tx.patient.findMany({
          where: { id: { in: guardianIds } },
          select: PERSON_SELECT,
        })) as PersonRow[]
      ).map((g) => [g.id, g]),
    );

    // Unidade de cada pessoa (C9): última aplicação; senão, última venda em que é beneficiária; senão, o cadastro.
    const unitOf = new Map<string, string>();
    if (list === 'offers') {
      const lastApplication = await tx.$queryRaw<{ personId: string; unitId: string }[]>`
        SELECT DISTINCT ON (patient_person_id) patient_person_id AS "personId", unit_id AS "unitId"
          FROM vaccine_applications
         WHERE patient_person_id = ANY(${allIds}::uuid[]) AND reversed_at IS NULL
         ORDER BY patient_person_id, applied_at DESC, id DESC`;
      const lastSale = await tx.$queryRaw<{ personId: string; unitId: string }[]>`
        SELECT DISTINCT ON (beneficiary_person_id) beneficiary_person_id AS "personId", sold_unit_id AS "unitId"
          FROM dose_entitlements
         WHERE beneficiary_person_id = ANY(${allIds}::uuid[])
         ORDER BY beneficiary_person_id, created_at DESC, id DESC`;
      // Entre a pessoa e os duplicados dela, vale a mais recente: as consultas já vêm uma por cadastro.
      const pick = async (rows: { personId: string; unitId: string }[], table: 'applications' | 'sales') => {
        if (rows.length === 0) return;
        const byMain = new Map<string, { personId: string; unitId: string }[]>();
        for (const r of rows) byMain.set(mainOf.get(r.personId)!, [...(byMain.get(mainOf.get(r.personId)!) ?? []), r]);
        for (const [main, found] of byMain) {
          if (unitOf.has(main)) continue;
          if (found.length === 1) {
            unitOf.set(main, found[0]!.unitId);
            continue;
          }
          unitOf.set(
            main,
            await this.latestUnit(
              tx,
              table,
              found.map((r) => r.personId),
            ),
          );
        }
      };
      await pick(lastApplication, 'applications');
      await pick(lastSale, 'sales');
      for (const p of people) if (!unitOf.has(p.id)) unitOf.set(p.id, p.registeredUnitId);
    }

    // Doses (rede inteira) e direitos ainda a aplicar.
    const applications = await tx.vaccineApplication.findMany({
      where: { patientPersonId: { in: allIds }, reversedAt: null },
      select: { patientPersonId: true, vaccineId: true, dose: true, appliedAt: true, unitId: true },
    });
    const externalDoses = await tx.externalDose.findMany({
      where: { patientPersonId: { in: allIds }, voidedAt: null },
      select: { patientPersonId: true, cardGroup: true, alsoCovers: true, dose: true, appliedOn: true },
    });
    // M09 (Q2): a dose de pacote com o prazo de uso vencido sai das doses compradas (o valor volta pelo cancelamento).
    const entitlements = await tx.doseEntitlement.findMany({
      where: {
        beneficiaryPersonId: { in: allIds },
        status: { in: OPEN_ENTITLEMENT },
        OR: [{ usableUntil: null }, { usableUntil: { gte: new Date(`${today}T00:00:00Z`) } }],
      },
      select: {
        id: true,
        saleId: true,
        vaccineId: true,
        doseIndex: true,
        packageItemPosition: true,
        soldUnitId: true,
        beneficiaryPersonId: true,
        status: true,
      },
      orderBy: [{ createdAt: 'asc' }, { doseIndex: 'asc' }, { id: 'asc' }],
    });
    const vaccineIds = [...new Set([...applications.map((a) => a.vaccineId), ...entitlements.map((e) => e.vaccineId)])];
    const vaccines = new Map(
      (
        await tx.vaccine.findMany({
          where: { id: { in: vaccineIds } },
          select: { id: true, name: true, cardGroup: true, alsoCovers: true },
        })
      ).map((v) => [v.id, v]),
    );
    const groupsOf = (vaccineId: string): VaccineCardGroup[] => {
      const v = vaccines.get(vaccineId);
      return v ? ([...(v.cardGroup ? [v.cardGroup] : []), ...v.alsoCovers] as VaccineCardGroup[]) : [];
    };
    const zones = new Map(
      (await tx.unit.findMany({ select: { id: true, timezone: true } })).map((u) => [u.id, u.timezone]),
    );
    const dosesOf = new Map<string, ScheduleDose[]>();
    const push = (personId: string, dose: ScheduleDose) => {
      const main = mainOf.get(personId)!;
      dosesOf.set(main, [...(dosesOf.get(main) ?? []), dose]);
    };
    for (const a of applications) {
      push(a.patientPersonId, {
        groups: groupsOf(a.vaccineId),
        dose: a.dose as ApplicationDose,
        on: todayIn(zones.get(a.unitId) ?? 'America/Sao_Paulo', a.appliedAt),
      });
    }
    for (const d of externalDoses) {
      push(d.patientPersonId, {
        groups: [...(d.cardGroup ? [d.cardGroup] : []), ...d.alsoCovers] as VaccineCardGroup[],
        dose: d.dose as ApplicationDose,
        on: isoDateOf(d.appliedOn)!,
      });
    }
    const openOf = new Map<string, typeof entitlements>();
    for (const e of entitlements) {
      const main = mainOf.get(e.beneficiaryPersonId!)!;
      openOf.set(main, [...(openOf.get(main) ?? []), e]);
    }
    const sales = new Map(
      (
        await tx.sale.findMany({
          where: { id: { in: [...new Set(entitlements.map((e) => e.saleId))] } },
          select: { id: true, number: true },
        })
      ).map((s) => [s.id, s.number]),
    );

    // Contatos recentes (janela de 30 dias) e o último de cada pessoa, em qualquer unidade.
    const contacts = await tx.$queryRaw<
      { patientId: string; outcome: CrmContactOutcome; channel: ConsentChannel; createdAt: Date }[]
    >`
      SELECT DISTINCT ON (patient_id) patient_id AS "patientId", outcome, channel, created_at AS "createdAt"
        FROM crm_contacts
       WHERE patient_id = ANY(${ids}::uuid[]) AND voided_at IS NULL
       ORDER BY patient_id, created_at DESC, id DESC`;
    const recentReached = await tx.crmContact.findMany({
      where: {
        patientId: { in: ids },
        outcome: { in: ['will_come', 'bought', 'not_interested'] },
        createdAt: { gte: new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000) },
        voidedAt: null,
      },
      select: { patientId: true, outcome: true, createdAt: true },
    });
    const cooling = new Set(
      recentReached.filter((c) => inCooldown(c.outcome as CrmContactOutcome, c.createdAt, now)).map((c) => c.patientId),
    );
    const lastContactOf = new Map(contacts.map((c) => [c.patientId, c]));

    const prices = list === 'offers' ? await this.offerPrices(tx, unitId, now) : new Map<string, CrmVaccinePrice[]>();

    const entries: Entry[] = [];
    for (const person of people) {
      if (cooling.has(person.id)) continue;
      if (list === 'offers' && unitOf.get(person.id) !== unitId) continue;
      const record = recordOf.get(person.id);
      const { age, isMinor } = ageFacts(isoDateOf(person.birthDate), today);
      const latest: LatestConsent | undefined = record && {
        channels: record.channels as ConsentChannel[],
        givenBy: record.givenBy as 'self' | 'guardian',
        givenByGuardianId: record.givenByGuardianId,
        recordedAt: record.recordedAt,
      };
      // Responsáveis legais efetivos, a mãe primeiro (ADR-0040).
      const legal = links
        .filter(
          (l) =>
            l.patientId === person.id &&
            isLegalEffective(
              {
                relationship: l.relationship as GuardianRelationship,
                isLegal: l.isLegal,
                guardianActive: l.guardian.status === 'active',
              },
              isMinor,
            ),
        )
        .sort((a, b) => Number(b.relationship === 'mother') - Number(a.relationship === 'mother'));
      const effective = new Set(legal.map((l) => l.guardianId));
      const facts = { active: true, isMinor, effectiveLegalGuardianIds: effective };
      // Quem atende: quem registrou a autorização que ainda vale; pelo cadastro (ADR-0043), o menor é
      // contatado pelo responsável legal com algum contato e, sem ele, pelo contato do próprio cadastro.
      const contactPerson =
        latest && recordApplies(latest, { ...facts, contact: NO_CONTACT }) && latest.givenBy === 'guardian'
          ? guardians.get(latest.givenByGuardianId!)
          : isMinor
            ? (legal.map((l) => guardians.get(l.guardianId)).find((g) => g && hasAnyContact(g)) ?? person)
            : person;
      if (!contactPerson) continue;
      // O "pode contatar?" do M02, com o contato de quem vai atender.
      const channels = consentStatuses(new Map(latest ? [[purpose, latest]] : []), {
        ...facts,
        contact: contactFacts(contactPerson),
      })
        .filter((s) => s.purpose === purpose && s.canContact)
        .map((s) => s.channel);
      if (channels.length === 0) continue;

      const status = vaccinationStatus({
        birthDate: isoDateOf(person.birthDate),
        today,
        doses: dosesOf.get(person.id) ?? [],
      });
      const open = openOf.get(person.id) ?? [];
      const lines: CrmDueLine[] = [];
      for (const due of status.items.filter((i) => i.status === 'due')) {
        const bought = open.filter((e) => groupsOf(e.vaccineId).includes(due.group));
        if (list === 'offers') {
          if (bought.length > 0) continue;
          lines.push({ ...due, prices: prices.get(due.group) ?? [], purchased: [] });
        } else {
          // Se a mesma linha do cartão já tem retorno, a próxima dose pendente
          // continua no saldo comercial, sem nova abordagem sobre a mesma indicação.
          if (packagesOnly && bought.some((e) => e.status !== TO_CONTACT)) continue;
          const here = bought.filter(
            (e) =>
              e.soldUnitId === unitId && e.status === TO_CONTACT && (!packagesOnly || e.packageItemPosition !== null),
          );
          if (here.length === 0) continue;
          lines.push({
            group: due.group,
            dose: due.dose,
            dueFrom: due.dueFrom,
            note: due.note,
            prices: [],
            purchased: here.map((e): CrmPurchasedDose => ({
              entitlementId: e.id,
              saleId: e.saleId,
              saleNumber: sales.get(e.saleId) ?? 1,
              vaccineId: e.vaccineId,
              vaccineName: vaccines.get(e.vaccineId)?.name ?? '',
              doseIndex: e.doseIndex,
            })),
          });
        }
      }
      if (lines.length === 0) continue;

      const visible = visibleContact(contactPerson, channels);
      const last = lastContactOf.get(person.id);
      const item: CrmContactListItem = {
        person: { id: person.id, name: displayNameOf(person), age },
        contact: {
          personId: contactPerson.id,
          name: displayNameOf(contactPerson),
          relation: contactPerson.id === person.id ? 'self' : 'guardian',
          phones: visible.phones,
          email: visible.email,
        },
        channels,
        lines,
        lastContact: last ? { at: last.createdAt.toISOString(), outcome: last.outcome, channel: last.channel } : null,
      };
      entries.push({ key: sortKeyOf(item), id: person.id, item });
    }
    return entries.sort(compareItems);
  }

  /** A unidade do registro mais recente entre a pessoa e os duplicados dela. */
  private async latestUnit(
    tx: TenantTransactionClient,
    table: 'applications' | 'sales',
    personIds: string[],
  ): Promise<string> {
    const rows =
      table === 'applications'
        ? await tx.$queryRaw<{ unitId: string }[]>`
            SELECT unit_id AS "unitId" FROM vaccine_applications
             WHERE patient_person_id = ANY(${personIds}::uuid[]) AND reversed_at IS NULL
             ORDER BY applied_at DESC, id DESC LIMIT 1`
        : await tx.$queryRaw<{ unitId: string }[]>`
            SELECT sold_unit_id AS "unitId" FROM dose_entitlements
             WHERE beneficiary_person_id = ANY(${personIds}::uuid[])
             ORDER BY created_at DESC, id DESC LIMIT 1`;
    return rows[0]!.unitId;
  }

  /** As vacinas ativas de cada linha do cartão com o preço vigente na unidade (C7), da mais barata à mais cara. */
  private async offerPrices(
    tx: TenantTransactionClient,
    unitId: string,
    now: Date,
  ): Promise<Map<string, CrmVaccinePrice[]>> {
    const table = await currentPrices(tx, unitId, now);
    const vaccines = await tx.vaccine.findMany({
      where: { status: 'active', cardGroup: { not: null } },
      select: { id: true, name: true, cardGroup: true },
      orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
    });
    const out = new Map<string, CrmVaccinePrice[]>();
    for (const v of vaccines) {
      const price = table.get(priceKey('vaccine', v.id));
      if (!price) continue;
      out.set(v.cardGroup!, [
        ...(out.get(v.cardGroup!) ?? []),
        { vaccineId: v.id, vaccineName: v.name, price: price.price },
      ]);
    }
    for (const list of out.values()) list.sort((a, b) => Number(a.price) - Number(b.price));
    return out;
  }

  // ================================================================ apoio

  private timezoneOf(auth: RequestAuth, unitId: string): string {
    return auth.units.find((u) => u.id === unitId)?.timezone ?? 'America/Sao_Paulo';
  }

  private async views(
    tx: TenantTransactionClient,
    rows: Awaited<ReturnType<TenantTransactionClient['crmContact']['findMany']>>,
  ): Promise<CrmContact[]> {
    const personIds = [...new Set(rows.flatMap((r) => [r.patientId, r.contactedPersonId]))];
    const people = new Map(
      (
        await tx.patient.findMany({
          where: { id: { in: personIds } },
          select: { id: true, fullName: true, socialName: true },
        })
      ).map((p) => [p.id, displayNameOf(p)]),
    );
    const users = new Map(
      (
        await tx.user.findMany({
          where: { id: { in: [...new Set(rows.flatMap((r) => [r.createdBy, ...(r.voidedBy ? [r.voidedBy] : [])]))] } },
          select: { id: true, name: true },
        })
      ).map((u) => [u.id, u.name]),
    );
    return rows.map((r) => ({
      id: r.id,
      unitId: r.unitId,
      list: r.list as CrmList,
      person: { personId: r.patientId, name: people.get(r.patientId) ?? '' },
      contacted: {
        personId: r.contactedPersonId,
        name: people.get(r.contactedPersonId) ?? '',
        relation: r.contactedPersonId === r.patientId ? 'self' : 'guardian',
      },
      channel: r.channel as ConsentChannel,
      outcome: r.outcome as CrmContactOutcome,
      groups: r.cardGroups as VaccineCardGroup[],
      consentRevoked: r.consentEventId !== null,
      created: { at: r.createdAt.toISOString(), userId: r.createdBy, name: users.get(r.createdBy) ?? '' },
      voided:
        r.voidedAt && r.voidedBy && r.voidReason
          ? {
              at: r.voidedAt.toISOString(),
              userId: r.voidedBy,
              name: users.get(r.voidedBy) ?? '',
              reason: r.voidReason as CrmContactVoidReason,
            }
          : null,
    }));
  }
}
