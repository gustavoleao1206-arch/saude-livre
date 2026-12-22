import { Injectable } from '@nestjs/common';
import {
  type GuardianRelationship,
  isLegalRelationshipValidFor,
  maskCpf,
  maskEmail,
  maskForeignDocument,
  maskPhone,
  normalizePackageParties,
  type PackageParties,
  type PackagePartiesInput,
  type PackageTermDocumentStatus,
  type PartyPerson,
  type ReviewDigest,
  reviewValues,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { type AuditEntry, AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { PackageTermCipher } from '../../core/crypto/package-term.js';
import { parseForeignDocumentValue, PiiCipher } from '../../core/crypto/pii.js';
import { ProblemException, type ProblemFieldError } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { ageFacts, displayNameOf, isoDateOf, todayIn } from '../patients/patient-rules.js';

const PERSON_SELECT = {
  tenantId: true,
  id: true,
  fullName: true,
  socialName: true,
  birthDate: true,
  status: true,
  duplicateOfId: true,
  cpfCiphertext: true,
  foreignDocCiphertext: true,
  phone1: true,
  phone1Whatsapp: true,
  phone2: true,
  phone2Whatsapp: true,
  email: true,
} satisfies Prisma.PatientSelect;
type PersonRow = Prisma.PatientGetPayload<{ select: typeof PERSON_SELECT }>;

export type PartyIds = PackagePartiesInput;
export const NO_PARTIES: PartyIds = {
  contractorPersonId: null,
  legalRepresentativePersonId: null,
  debtAssumedByPersonId: null,
};
const samePartyIds = (a: PartyIds, b: PartyIds): boolean =>
  a.contractorPersonId === b.contractorPersonId &&
  a.legalRepresentativePersonId === b.legalRepresentativePersonId &&
  a.debtAssumedByPersonId === b.debtAssumedByPersonId;

interface ContractRow {
  readonly saleItemId: string;
  readonly contractorPersonId: string | null;
  readonly legalRepresentativePersonId: string | null;
  readonly debtAssumedByPersonId: string | null;
  readonly review: Prisma.JsonValue;
  readonly version: number;
  readonly decidedAt: Date;
  readonly decidedBy: string;
}

type Actor = Omit<AuditEntry, 'action' | 'entityType' | 'entityId' | 'changes'>;
type DraftContractRow = Omit<ContractRow, 'saleItemId'>;
/** A contratação que o item do rascunho recebe e a que ele tinha (para a auditoria). */
export interface DraftContract {
  readonly contract: DraftContractRow | null;
  readonly before: DraftContractRow | null;
}
const idsOf = (c: PartyIds | null): PartyIds => ({
  contractorPersonId: c?.contractorPersonId ?? null,
  legalRepresentativePersonId: c?.legalRepresentativePersonId ?? null,
  debtAssumedByPersonId: c?.debtAssumedByPersonId ?? null,
});

/**
 * ADR-0065: as pessoas de cada pacote. Uma regra só para o orçamento, a venda, os pacotes vendidos e o termo. O cadastro
 * nunca grava nada aqui sozinho, e o vínculo financeiro não vira dívida: só a escolha enviada por quem atende.
 */
@Injectable()
export class SalePartiesService {
  constructor(
    private readonly pii: PiiCipher,
    private readonly cipher: PackageTermCipher,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
  ) {}

  /** As pessoas pelos ids escolhidos, já no cadastro que vale hoje. */
  async people(
    tx: TenantTransactionClient,
    ids: readonly (string | null | undefined)[],
    timezone: string,
  ): Promise<Map<string, PartyPerson>> {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    if (wanted.length === 0) return new Map();
    const rows = await tx.patient.findMany({ where: { id: { in: wanted } }, select: PERSON_SELECT });
    const moved = rows.flatMap((r) => (r.duplicateOfId ? [r.duplicateOfId] : []));
    const current = moved.length
      ? await tx.patient.findMany({ where: { id: { in: moved } }, select: PERSON_SELECT })
      : [];
    const byId = new Map([...rows, ...current].map((r) => [r.id, r]));
    const today = todayIn(timezone, this.clock.now());
    return new Map(
      rows.flatMap((r) => {
        const person = this.person((r.duplicateOfId && byId.get(r.duplicateOfId)) || r, today);
        return [[r.id, person] as const, [person.id, person] as const];
      }),
    );
  }

  private person(row: PersonRow, today: string): PartyPerson {
    const owner = { tenantId: row.tenantId, patientId: row.id };
    const birthDate = isoDateOf(row.birthDate);
    let document: PartyPerson['document'] = null;
    if (row.cpfCiphertext) {
      const cpf = this.pii.open(owner, 'cpf', row.cpfCiphertext);
      document = { open: cpf.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4'), masked: maskCpf(cpf) };
    } else if (row.foreignDocCiphertext) {
      const doc = parseForeignDocumentValue(this.pii.open(owner, 'foreign_document', row.foreignDocCiphertext));
      document = { open: `${doc.number} (${doc.country})`, masked: maskForeignDocument(doc.number) };
    }
    const whatsapp =
      row.phone1 && row.phone1Whatsapp ? row.phone1 : row.phone2 && row.phone2Whatsapp ? row.phone2 : null;
    return {
      id: row.id,
      documentName: row.socialName ? `${row.socialName} (nome civil: ${row.fullName})` : row.fullName,
      displayName: displayNameOf(row),
      birthDate,
      isMinor: ageFacts(birthDate, today).isMinor,
      active: row.status === 'active',
      document,
      contact: whatsapp
        ? { channel: 'whatsapp', value: whatsapp, hint: maskPhone(whatsapp) }
        : row.email
          ? { channel: 'email', value: row.email, hint: maskEmail(row.email) }
          : null,
    };
  }

  /** Vínculos legais que valem hoje para o beneficiário: por pessoa, com o parentesco. */
  async effectiveLegalLinks(
    tx: TenantTransactionClient,
    beneficiary: PartyPerson,
  ): Promise<Map<string, GuardianRelationship>> {
    const links = await tx.patientGuardian.findMany({
      where: { patientId: beneficiary.id, endedAt: null, isLegal: true, guardian: { status: 'active' } },
      select: { guardianId: true, relationship: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return new Map(
      links
        .filter((l) => isLegalRelationshipValidFor(l.relationship as GuardianRelationship, beneficiary.isMinor))
        .map((l) => [l.guardianId, l.relationship as GuardianRelationship]),
    );
  }

  /** Confere as escolhas no servidor: pessoas ativas da rede, maiores de idade e representante com vínculo que vale. */
  async assertParties(
    tx: TenantTransactionClient,
    parties: PartyIds,
    beneficiaryPersonId: string,
    timezone: string,
    base: string,
  ): Promise<PartyIds> {
    const chosen = normalizePackageParties(parties);
    const people = await this.people(tx, [beneficiaryPersonId, ...Object.values(chosen)], timezone);
    const errors: ProblemFieldError[] = [];
    const adult = (id: string | null, field: string, who: string) => {
      if (!id) return;
      const person = people.get(id);
      if (!person || !person.active)
        errors.push({ path: `${base}${field}`, message: `Escolha ${who} com cadastro ativo` });
      else if (person.isMinor) errors.push({ path: `${base}${field}`, message: `Escolha ${who} maior de idade` });
    };
    adult(chosen.contractorPersonId, 'contractorPersonId', 'um contratante');
    adult(chosen.debtAssumedByPersonId, 'debtAssumedByPersonId', 'um responsável financeiro');
    if (chosen.legalRepresentativePersonId) {
      const beneficiary = people.get(beneficiaryPersonId);
      const representative = people.get(chosen.legalRepresentativePersonId);
      const links = beneficiary ? await this.effectiveLegalLinks(tx, beneficiary) : new Map<string, string>();
      if (!representative || !links.has(representative.id)) {
        errors.push({
          path: `${base}legalRepresentativePersonId`,
          message: 'Escolha um representante com vínculo legal que vale hoje para este beneficiário',
        });
      }
    }
    if (errors.length) throw new ProblemException('validation_failed', { errors });
    return chosen;
  }

  /** Resumos dos dados conferidos (HMAC por campo). */
  async review(
    tx: TenantTransactionClient,
    who: { tenantId: string; parties: PartyIds; beneficiaryPersonId: string },
    timezone: string,
  ): Promise<ReviewDigest> {
    const people = await this.people(tx, [who.beneficiaryPersonId, ...Object.values(who.parties)], timezone);
    const values = reviewValues({ ...who, people });
    return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, this.cipher.digest(who.tenantId, k, v)]));
  }

  /** As escolhas gravadas por item. */
  async contractsOf(tx: TenantTransactionClient, itemIds: readonly string[]): Promise<Map<string, ContractRow>> {
    if (itemIds.length === 0) return new Map();
    const rows = await tx.packageContract.findMany({ where: { saleItemId: { in: [...itemIds] } } });
    return new Map(rows.map((r) => [r.saleItemId, r]));
  }

  /**
   * As escolhas que cada item novo do rascunho recebe. O rascunho é regravado inteiro a cada salvamento, e a tela antiga
   * não conhece as partes: sem `parties` no pedido, ficam as do mesmo pacote e beneficiário.
   */
  async forDraft(
    tx: TenantTransactionClient,
    input: {
      items: readonly {
        itemKind: string;
        itemId: string;
        beneficiaryPersonId?: string | null | undefined;
        parties?: Partial<PartyIds> | null | undefined;
      }[];
      previous: readonly { id: string; packageId: string | null; beneficiaryPersonId: string | null }[];
      tenantId: string;
      userId: string;
      timezone: string;
    },
  ): Promise<DraftContract[]> {
    const known = await this.contractsOf(
      tx,
      input.previous.filter((i) => i.packageId).map((i) => i.id),
    );
    const pool = input.previous.flatMap((i) => {
      const contract = known.get(i.id);
      return contract ? [{ key: `${i.packageId}:${i.beneficiaryPersonId}`, contract }] : [];
    });
    const out: DraftContract[] = [];
    for (const [i, item] of input.items.entries()) {
      if (item.itemKind !== 'package' || !item.beneficiaryPersonId) {
        out.push({ contract: null, before: null });
        continue;
      }
      const at = pool.findIndex((p) => p.key === `${item.itemId}:${item.beneficiaryPersonId}`);
      const kept = at >= 0 ? pool.splice(at, 1)[0]!.contract : null;
      if (item.parties === undefined) {
        out.push({ contract: kept, before: kept });
        continue;
      }
      const asked = normalizePackageParties({ ...NO_PARTIES, ...item.parties });
      if (samePartyIds(asked, NO_PARTIES)) out.push({ contract: null, before: kept });
      // A mesma escolha não é conferida de novo: um vínculo que terminou depois aparece como pendência do termo, sem
      // impedir de salvar a venda.
      else if (kept && samePartyIds(asked, kept)) out.push({ contract: kept, before: kept });
      else {
        const base = `items.${i}.parties.`;
        const wanted = await this.assertParties(tx, asked, item.beneficiaryPersonId, input.timezone, base);
        const contract = {
          ...wanted,
          review: (await this.review(
            tx,
            {
              tenantId: input.tenantId,
              parties: wanted,
              beneficiaryPersonId: item.beneficiaryPersonId,
            },
            input.timezone,
          )) as Prisma.JsonObject,
          version: (kept?.version ?? 0) + 1,
          decidedAt: this.clock.now(),
          decidedBy: input.userId,
        };
        out.push({ contract, before: kept });
      }
    }
    return out;
  }

  /** Quem contrata e quem assume a dívida, antes e depois: a mesma trilha das escolhas feitas no termo. */
  async auditDraft(
    tx: TenantTransactionClient,
    actor: Actor,
    saleId: string,
    itemIds: readonly string[],
    contracts: readonly DraftContract[],
  ): Promise<void> {
    for (const [i, { contract, before }] of contracts.entries()) {
      if (contract === before) continue;
      await this.audit.record(
        {
          ...actor,
          action: 'package_contract.parties_set',
          entityType: 'package_contract',
          entityId: itemIds[i]!,
          changes: { saleId, before: idsOf(before), after: idsOf(contract) },
        },
        tx,
      );
    }
  }

  /**
   * O pacote cancelado por inteiro leva junto o termo que ainda esperava assinatura: ninguém assina um contrato que já
   * não existe. O assinado fica guardado. Chamado na mesma transação do cancelamento.
   */
  async cancelSentTerms(tx: TenantTransactionClient, actor: Actor, saleId: string): Promise<void> {
    const items = await tx.saleItem.findMany({
      where: { saleId, itemKind: 'package' },
      select: { id: true, quantity: true, cancelledQuantity: true },
    });
    const gone = items.filter((i) => i.cancelledQuantity >= i.quantity).map((i) => i.id);
    if (gone.length === 0) return;
    const documents = await tx.packageTermDocument.findMany({
      where: { saleItemId: { in: gone }, status: 'sent' },
      select: { id: true, saleItemId: true },
    });
    for (const document of documents) {
      const { count } = await tx.packageTermDocument.updateMany({
        where: { id: document.id, status: 'sent' },
        data: {
          status: 'cancelled',
          cancelledAt: this.clock.now(),
          cancelledBy: actor.actorUserId!,
          cancelReason: 'O pacote foi cancelado na venda',
        },
      });
      if (count === 0) continue;
      await this.audit.record(
        {
          ...actor,
          action: 'package_term.send_cancelled',
          entityType: 'package_term_document',
          entityId: document.id,
          changes: { saleId, saleItemId: document.saleItemId },
        },
        tx,
      );
    }
  }
}

/** Escolhas e situação do termo por item, para a visão da venda (só nomes de exibição). */
export async function packagePartiesView(
  tx: TenantTransactionClient,
  itemIds: readonly string[],
): Promise<Map<string, { parties?: PackageParties; term?: PackageTermDocumentStatus }>> {
  const out = new Map<string, { parties?: PackageParties; term?: PackageTermDocumentStatus }>();
  if (itemIds.length === 0) return out;
  const [contracts, documents] = await Promise.all([
    tx.packageContract.findMany({ where: { saleItemId: { in: [...itemIds] } } }),
    tx.packageTermDocument.findMany({
      where: { saleItemId: { in: [...itemIds] }, status: { in: ['sent', 'signed'] } },
      select: { saleItemId: true, status: true },
    }),
  ]);
  const ids = contracts.flatMap((c) => [c.contractorPersonId, c.legalRepresentativePersonId, c.debtAssumedByPersonId]);
  const people = contracts.length
    ? await tx.patient.findMany({
        where: { id: { in: ids.filter((x): x is string => !!x) } },
        select: { id: true, fullName: true, socialName: true },
      })
    : [];
  const names = new Map(people.map((p) => [p.id, displayNameOf(p)]));
  const ref = (id: string | null) => (id ? { personId: id, name: names.get(id) ?? '' } : null);
  for (const c of contracts) {
    out.set(c.saleItemId, {
      parties: {
        contractor: ref(c.contractorPersonId),
        legalRepresentative: ref(c.legalRepresentativePersonId),
        debtAssumedBy: ref(c.debtAssumedByPersonId),
        version: c.version,
      },
    });
  }
  for (const d of documents) {
    out.set(d.saleItemId, { ...out.get(d.saleItemId), term: d.status as PackageTermDocumentStatus });
  }
  return out;
}
