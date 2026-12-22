import { randomBytes, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  cancellationPendencies,
  centsToMoney,
  currentParties,
  moneyToCents,
  PACKAGE_CONTRACTS_MAX,
  type PackageContractList,
  type PackageContractRow,
  type PackagePartiesUpdateInput,
  type PackageTermContent,
  type PackageTermDocument,
  type PackageTermDocumentStatus,
  type PackageTermPrint,
  type PackageTermSettings,
  type PackageTermSigner,
  type PackageTermSignerRole,
  type PackageTermUnitSettings,
  type PackageTermUnitSettingsInput,
  type PackageTermView,
  partiesLocked,
  type PaymentMethod,
  reviewChanges,
  type ReviewDigest,
  type SaleStatus,
  signerView,
  termContent,
  type TermFacts,
  termPendencies,
  type TermSigner,
  termSigners,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { PackageTermCipher, sha256Hex } from '../../core/crypto/package-term.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { IdentifierRevealService } from '../../core/usage/identifier-reveal.service.js';
import { todayIn } from '../patients/patient-rules.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { packageEntitlementRows } from '../sales/sale-packages.js';
import { NO_PARTIES, type PartyIds, SalePartiesService } from '../sales/sale-parties.service.js';
import { loadSale, type SaleRow } from '../sales/sale-views.js';
import { currentPrices } from '../sales/sales-config.service.js';
import { personAliases, SalesService } from '../sales/sales.service.js';
import { userNames } from '../stock/stock-views.js';
import { SignatureProvider } from './signature-provider.js';

type SaleItemRow = SaleRow['items'][number];
type DocumentRow = Prisma.PackageTermDocumentGetPayload<{ include: { signers: true } }>;
type ContractRow = Prisma.PackageContractGetPayload<object>;

/**
 * O que fica cifrado no envio: o documento, a versão mascarada da tela e o destino completo de cada convite. O valor
 * aleatório entra no SHA-256: sem ele, quem visse a tela mascarada poderia testar CPFs até o código bater.
 */
interface StoredTerm {
  readonly salt: string;
  readonly document: PackageTermContent;
  readonly screen: PackageTermContent;
  readonly destinations: Partial<Record<PackageTermSignerRole, string>>;
}

const documentHash = (t: Pick<StoredTerm, 'salt' | 'document'>): string =>
  sha256Hex(`${t.salt}.${JSON.stringify(t.document)}`);
const m2 = (v: { toFixed(d: number): string }): string => v.toFixed(2);
const isoDay = (d: Date): string => d.toISOString().slice(0, 10);
const LIVE = ['sent', 'signed'];
const SIGNER_ORDER: PackageTermSignerRole[] = ['contractor', 'clinic', 'financial_guardian'];

const joinAddress = (a: {
  street: string | null;
  number: string | null;
  complement: string | null;
  district: string | null;
  postalCode: string | null;
  city: string | null;
  uf: string | null;
}): string | null => {
  if (!a.street) return null;
  const cep = a.postalCode?.replace(/^(\d{5})(\d{3})$/, '$1-$2');
  const line = [a.street, a.number, a.complement, a.district].filter(Boolean).join(', ');
  return [line, [a.city, a.uf].filter(Boolean).join('/'), cep ? `CEP ${cep}` : ''].filter(Boolean).join(' · ');
};

/**
 * ADR-0065: o termo de cada pacote, montado no servidor com o cadastro e a contratação. A mesma montagem serve ao
 * orçamento, a Vendas e Caixa, aos Pacotes vendidos e a /pacotes/termo.
 */
@Injectable()
export class PackageTermsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly parties: SalePartiesService,
    private readonly sales: SalesService,
    private readonly cipher: PackageTermCipher,
    private readonly signature: SignatureProvider,
    private readonly reveals: IdentifierRevealService,
  ) {}

  // ---------------------------------------------------------------- leitura

  async view(auth: RequestAuth, saleId: string, itemId: string): Promise<PackageTermView> {
    return this.db.run(async (tx) => {
      const { sale, item } = await this.load(tx, auth, saleId, itemId);
      return this.viewOf(tx, auth, sale, item);
    });
  }

  /** A venda da unidade em que a pessoa lê vendas, com o item de pacote dela. Outra coisa é "não encontrado". */
  private async load(tx: TenantTransactionClient, auth: RequestAuth, saleId: string, itemId: string) {
    const sale = await loadSale(tx, saleId, (unitId) => hasAt(auth.grants, unitId, 'sales.read'));
    return { sale, item: this.packageItem(sale, itemId) };
  }

  private packageItem(sale: SaleRow, itemId: string): SaleItemRow {
    const item = sale.items.find((i) => i.id === itemId && i.itemKind === 'package');
    if (!item?.beneficiaryPersonId || !item.packageVersionId || !item.packageTermId || sale.status === 'discarded') {
      throw new ProblemException('resource.not_found');
    }
    return item;
  }

  private async viewOf(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    sale: SaleRow,
    item: SaleItemRow,
  ): Promise<PackageTermView> {
    const contract = await tx.packageContract.findFirst({ where: { saleItemId: item.id } });
    const facts = await this.facts(tx, sale, item, contract);
    const review = await this.reviewOf(tx, sale, item, contract, facts);
    const documents = await tx.packageTermDocument.findMany({
      where: { saleItemId: item.id },
      include: { signers: true },
      orderBy: { sentAt: 'desc' },
    });
    const live = documents.find((d) => LIVE.includes(d.status)) ?? null;
    const names = await userNames(
      tx,
      documents.flatMap((d) => [d.sentBy, ...(d.cancelledBy ? [d.cancelledBy] : [])]),
    );
    const view = (d: DocumentRow) => this.documentView(d, names, d === live ? review : null);
    const payer = sale.payerPersonId ? facts.people.get(sale.payerPersonId) : undefined;
    const signers = termSigners(facts);
    return {
      saleId: sale.id,
      saleItemId: item.id,
      saleStatus: sale.status as SaleStatus,
      saleVersion: sale.version,
      unitId: sale.unitId,
      payer: payer ? { personId: payer.id, name: payer.displayName } : null,
      partiesVersion: contract?.version ?? 0,
      parties: facts.parties,
      content: live ? this.stored(live).screen : termContent(facts, false),
      pendencies: live ? cancellationPendencies(facts) : termPendencies(facts),
      changedSinceReview: live || !contract ? [] : reviewChanges(contract.review, review),
      signers: live ? this.signersOf(live) : signers.map(signerView),
      fingerprint: this.fingerprint(sale.tenantId, facts, signers),
      document: live ? view(live) : null,
      history: documents.filter((d) => d !== live).map(view),
      signature: this.signature.mode,
      canWrite: hasAt(auth.grants, sale.unitId, 'sales.write'),
    };
  }

  private partyIds(contract: ContractRow | null): PartyIds {
    return contract
      ? {
          contractorPersonId: contract.contractorPersonId,
          legalRepresentativePersonId: contract.legalRepresentativePersonId,
          debtAssumedByPersonId: contract.debtAssumedByPersonId,
        }
      : NO_PARTIES;
  }

  private async facts(
    tx: TenantTransactionClient,
    sale: SaleRow,
    item: SaleItemRow,
    contract: ContractRow | null,
  ): Promise<TermFacts> {
    const chosen = this.partyIds(contract);
    const [unit, entity, setting, version, term, pack] = await Promise.all([
      tx.unit.findUniqueOrThrow({ where: { id: sale.unitId } }),
      tx.legalEntity.findUniqueOrThrow({ where: { id: sale.legalEntityId } }),
      tx.packageTermSetting.findFirst({ where: { unitId: sale.unitId } }),
      tx.vaccinePackageVersion.findUniqueOrThrow({
        where: { id: item.packageVersionId! },
        select: { usageMonths: true, unitIds: true },
      }),
      tx.packageTerm.findUniqueOrThrow({ where: { id: item.packageTermId! }, select: { version: true, body: true } }),
      tx.vaccinePackage.findUniqueOrThrow({ where: { id: item.packageId! }, select: { name: true } }),
    ]);
    const people = await this.parties.people(
      tx,
      [item.beneficiaryPersonId, sale.payerPersonId, ...Object.values(chosen)],
      unit.timezone,
    );
    const parties = currentParties(chosen, people);
    const beneficiary = people.get(item.beneficiaryPersonId!);
    const saleDate = sale.confirmedAt ? todayIn(unit.timezone, sale.confirmedAt) : null;
    const representative = setting?.representativeUserId
      ? await tx.user.findFirst({
          // Quem saiu da unidade não assina mais por ela.
          where: {
            id: setting.representativeUserId,
            status: 'active',
            memberships: { some: { OR: [{ unitId: null }, { unitId: sale.unitId }] } },
          },
          select: { id: true, name: true, email: true },
        })
      : null;
    const [doses, units, legalLinks] = await Promise.all([
      this.doses(tx, sale, item, saleDate ?? todayIn(unit.timezone, this.clock.now())),
      this.usageUnits(tx, sale, unit.name, version.unitIds),
      beneficiary ? this.parties.effectiveLegalLinks(tx, beneficiary) : new Map(),
    ]);
    const paid =
      moneyToCents(m2(sale.paidTotal)) -
      moneyToCents(m2(sale.refundedTotal)) -
      moneyToCents(m2(sale.refundPendingTotal));
    // O termo é do que foi contratado: o cancelamento de doses muda o total da venda, não o do contrato.
    const contracted = doses.contractedCents ?? moneyToCents(m2(item.total));
    return {
      saleNumber: sale.number,
      saleStatus: sale.status,
      saleDate,
      unit: {
        name: unit.name,
        corporateName: entity.corporateName,
        cnpj: entity.cnpj,
        address:
          joinAddress(unit) ??
          joinAddress({
            street: entity.receitaStreet,
            number: entity.receitaNumber,
            complement: entity.receitaComplement,
            district: entity.receitaDistrict,
            postalCode: entity.receitaPostalCode,
            city: entity.receitaCity,
            uf: entity.receitaUf,
          }),
        phone: setting?.contactPhone ?? null,
        email: setting?.contactEmail ?? null,
      },
      clinic: representative
        ? {
            userId: representative.id,
            name: representative.name,
            role: setting!.representativeRole!,
            email: representative.email,
          }
        : null,
      parties,
      people,
      beneficiaryPersonId: item.beneficiaryPersonId!,
      payerPersonId: sale.payerPersonId,
      legalLinks,
      packageName: pack.name,
      units,
      usageMonths: version.usageMonths,
      endsOn: doses.endsOn,
      lines: doses.lines,
      total: centsToMoney(contracted),
      cancelledDoses: doses.cancelled,
      saleTotal: centsToMoney(moneyToCents(m2(sale.total)) - moneyToCents(m2(item.total)) + contracted),
      otherItems: sale.items.length > 1,
      openCents: moneyToCents(m2(sale.total)) - paid,
      payments: sale.payments
        .filter((p) => !p.correctedAt)
        .map((p) => ({
          method: p.method as PaymentMethod,
          amount: m2(p.amount),
          installments: p.installments ?? 1,
          paidOn: todayIn(unit.timezone, p.receivedAt),
        })),
      term,
    };
  }

  /**
   * As doses contratadas: da venda confirmada, os direitos gravados (inclusive os cancelados depois, que contam à parte);
   * do orçamento, a mesma conta da confirmação.
   */
  private async doses(tx: TenantTransactionClient, sale: SaleRow, item: SaleItemRow, day: string) {
    let rows: { vaccineId: string; position: number; cents: bigint }[];
    let endsOn: string | null = null;
    let contractedCents: bigint | null = null;
    let cancelled: TermFacts['cancelledDoses'] = 'none';
    if (sale.confirmedAt) {
      const saved = await tx.doseEntitlement.findMany({
        where: { saleItemId: item.id },
        orderBy: [{ packageItemPosition: 'asc' }, { doseIndex: 'asc' }, { id: 'asc' }],
        select: {
          vaccineId: true,
          packageItemPosition: true,
          allocatedAmount: true,
          usableUntil: true,
          status: true,
        },
      });
      rows = saved.map((d) => ({
        vaccineId: d.vaccineId,
        position: d.packageItemPosition ?? 0,
        cents: d.allocatedAmount ? moneyToCents(m2(d.allocatedAmount)) : 0n,
      }));
      const ends = saved.flatMap((d) => (d.usableUntil ? [isoDay(d.usableUntil)] : [])).sort();
      endsOn = ends[0] ?? null;
      const out = saved.filter((d) => d.status === 'cancelled').length;
      if (out > 0) cancelled = out === saved.length ? 'all' : 'some';
      if (out > 0 && saved.every((d) => d.allocatedAmount))
        contractedCents = rows.reduce((sum, r) => sum + r.cents, 0n);
    } else {
      const prices = await currentPrices(tx, sale.unitId, this.clock.now());
      try {
        const planned = await packageEntitlementRows(tx, sale, item, prices, day);
        rows = planned.map((d) => ({
          vaccineId: d.vaccineId,
          position: d.packageItemPosition ?? 0,
          cents: moneyToCents(d.allocatedAmount as string),
        }));
      } catch (error) {
        // Sem o preço avulso de uma vacina, a prévia sai sem a tabela; a venda avisa ao confirmar.
        if (!(error instanceof ProblemException)) throw error;
        rows = [];
      }
    }
    const names = await tx.vaccine.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.vaccineId))] } },
      select: { id: true, name: true },
    });
    const name = new Map(names.map((v) => [v.id, v.name]));
    const lines = new Map<string, { vaccineName: string; doses: number; unitCents: bigint }>();
    for (const r of rows) {
      const key = `${r.position}:${r.vaccineId}:${r.cents}`;
      const line = lines.get(key);
      if (line) line.doses += 1;
      else lines.set(key, { vaccineName: name.get(r.vaccineId) ?? '', doses: 1, unitCents: r.cents });
    }
    return { lines: [...lines.values()], endsOn, contractedCents, cancelled };
  }

  /** A unidade da venda e as autorizadas pela versão, do mesmo CNPJ (ou de outro, com a chave da rede ligada). */
  private async usageUnits(tx: TenantTransactionClient, sale: SaleRow, own: string, unitIds: readonly string[]) {
    if (unitIds.length === 0) return [own];
    const rows = await tx.$queryRaw<{ name: string }[]>`
      SELECT u.name FROM units u
       WHERE u.id = ANY (${[...unitIds]}::uuid[]) AND u.id <> ${sale.unitId}::uuid
         AND (u.legal_entity_id = ${sale.legalEntityId}::uuid OR intercompany_enabled(u.tenant_id))
       ORDER BY u.name`;
    return [own, ...rows.map((r) => r.name)];
  }

  private async reviewOf(
    tx: TenantTransactionClient,
    sale: SaleRow,
    item: SaleItemRow,
    contract: ContractRow | null,
    facts: TermFacts,
  ): Promise<ReviewDigest> {
    if (!contract) return {};
    const unit = await tx.unit.findUniqueOrThrow({ where: { id: sale.unitId }, select: { timezone: true } });
    return this.parties.review(
      tx,
      { tenantId: sale.tenantId, parties: facts.parties, beneficiaryPersonId: item.beneficiaryPersonId! },
      unit.timezone,
    );
  }

  private fingerprint(tenantId: string, facts: TermFacts, signers: readonly TermSigner[]): string {
    const all = JSON.stringify([
      termContent(facts, true),
      signers.map((s) => [s.role, s.personId, s.userId, s.contact?.channel, s.contact?.value]),
    ]);
    return this.cipher.digest(tenantId, 'fingerprint', all);
  }

  private stored(d: DocumentRow): StoredTerm {
    const text = this.cipher.open({ tenantId: d.tenantId, documentId: d.id }, d.contentSealed);
    const stored = JSON.parse(text) as StoredTerm;
    if (documentHash(stored) !== d.contentSha256) {
      throw new Error('O termo guardado não confere com o SHA-256 gravado no envio');
    }
    return stored;
  }

  private signersOf(d: DocumentRow): PackageTermSigner[] {
    const { document } = this.stored(d);
    const name: Record<PackageTermSignerRole, string> = {
      contractor: document.contractor?.name ?? '',
      clinic: document.clinicRepresentative?.name ?? '',
      financial_guardian: document.financialGuardian?.name ?? '',
    };
    return SIGNER_ORDER.flatMap((role) => {
      const s = d.signers.find((x) => x.role === role);
      return s
        ? [
            {
              role,
              name: name[role],
              channel: s.channel as 'whatsapp' | 'email',
              destination: s.destinationHint,
              signedAt: s.signedAt?.toISOString() ?? null,
            },
          ]
        : [];
    });
  }

  private documentView(
    d: DocumentRow,
    names: ReadonlyMap<string, string>,
    review: ReviewDigest | null,
  ): PackageTermDocument {
    return {
      id: d.id,
      status: d.status as PackageTermDocumentStatus,
      sent: { at: d.sentAt.toISOString(), userId: d.sentBy, name: names.get(d.sentBy) ?? '' },
      signedAt: d.signedAt?.toISOString() ?? null,
      cancelled:
        d.cancelledAt && d.cancelledBy
          ? {
              at: d.cancelledAt.toISOString(),
              userId: d.cancelledBy,
              name: names.get(d.cancelledBy) ?? '',
              reason: d.cancelReason ?? '',
            }
          : null,
      signers: this.signersOf(d),
      sha256: d.contentSha256,
      changedSince: review ? reviewChanges(d.review, review) : [],
    };
  }

  // ---------------------------------------------------------------- as escolhas

  /** Grava as escolhas (ou confere de novo os mesmos nomes). Enviado ou assinado, recusa: primeiro cancela o envio. */
  async setParties(
    auth: RequestAuth,
    client: ClientInfo,
    saleId: string,
    itemId: string,
    input: PackagePartiesUpdateInput,
  ): Promise<PackageTermView> {
    return this.db.run(async (tx) => {
      const sale = await this.sales.writable(tx, auth, saleId);
      const item = this.packageItem(sale, itemId);
      if (!['draft', 'awaiting_approval', 'confirmed'].includes(sale.status)) {
        throw new ProblemException('sale.invalid_transition');
      }
      const timezone = this.timezone(auth, sale.unitId);
      const live = await tx.packageTermDocument.findFirst({
        where: { saleItemId: item.id, status: { in: LIVE } },
        select: { status: true },
      });
      if (live && partiesLocked(live.status as PackageTermDocumentStatus)) {
        throw new ProblemException('package_term.locked');
      }
      const before = await tx.packageContract.findFirst({ where: { saleItemId: item.id } });
      if ((before?.version ?? 0) !== input.version) throw new ProblemException('resource.version_conflict');
      const parties = await this.parties.assertParties(
        tx,
        input.parties,
        item.beneficiaryPersonId!,
        timezone,
        'parties.',
      );
      const review = (await this.parties.review(
        tx,
        { tenantId: sale.tenantId, parties, beneficiaryPersonId: item.beneficiaryPersonId! },
        timezone,
      )) as Prisma.InputJsonObject;
      const data = { ...parties, review, decidedAt: this.clock.now(), decidedBy: auth.user.id };
      if (before) {
        await tx.packageContract.update({ where: { id: before.id }, data: { ...data, version: { increment: 1 } } });
      } else {
        await tx.packageContract.create({ data: { ...data, tenantId: sale.tenantId, saleItemId: item.id } });
      }
      // O rascunho aberto em outra tela traz as escolhas antigas: com a versão nova, ele avisa em vez de apagar estas.
      if (sale.status === 'draft') {
        await tx.sale.update({
          where: { id: sale.id },
          data: { version: { increment: 1 }, updatedBy: auth.user.id },
        });
        sale.version += 1;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unitId,
          unitName: null,
          action: 'package_contract.parties_set',
          entityType: 'package_contract',
          entityId: item.id,
          changes: { saleId: sale.id, before: this.partyIds(before), after: parties },
        },
        tx,
      );
      return this.viewOf(tx, auth, sale, item);
    });
  }

  private timezone(auth: RequestAuth, unitId: string): string {
    return auth.units.find((u) => u.id === unitId)?.timezone ?? 'America/Sao_Paulo';
  }

  // ---------------------------------------------------------------- impressão

  async print(
    auth: RequestAuth,
    client: ClientInfo,
    saleId: string,
    itemId: string,
    documentId: string | null,
  ): Promise<PackageTermPrint> {
    const outcome = await this.db.run(async (tx): Promise<PackageTermPrint | { limited: number }> => {
      const { sale, item } = await this.load(tx, auth, saleId, itemId);
      // O papel traz o CPF completo: só quem vende na unidade imprime, dentro do mesmo limite de "Mostrar completo" da
      // ficha, e a auditoria guarda de quem foram os documentos.
      if (!hasAt(auth.grants, sale.unitId, 'sales.write')) throw new ProblemException('access.forbidden');
      const document = await tx.packageTermDocument.findFirst({
        where: { saleItemId: item.id, ...(documentId ? { id: documentId } : { status: { in: LIVE } }) },
        include: { signers: true },
      });
      if (documentId && !document) throw new ProblemException('resource.not_found');
      let out: PackageTermPrint;
      if (document) {
        out = {
          content: this.stored(document).document,
          kind: 'original',
          status: document.status as PackageTermDocumentStatus,
          sha256: document.contentSha256,
          signers: this.signersOf(document),
        };
      } else {
        const contract = await tx.packageContract.findFirst({ where: { saleItemId: item.id } });
        const facts = await this.facts(tx, sale, item, contract);
        const confirmed = sale.number !== null;
        const complete = termPendencies(facts).every((p) => p.blocks !== 'print');
        out = {
          // O orçamento sai mascarado: criar rascunhos não serve para ler o CPF de ninguém.
          content: termContent(facts, confirmed),
          kind: !confirmed ? 'draft' : complete ? 'original' : 'incomplete',
          status: null,
          sha256: null,
          signers: termSigners(facts).map(signerView),
        };
      }
      const shown =
        out.kind === 'draft'
          ? []
          : [out.content.contractor, out.content.financialGuardian].flatMap((p) => (p?.document ? [p.personId] : []));
      const limited = await this.reveals.consume(tx, auth, client, shown.length);
      if (limited) return limited;
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unitId,
          unitName: null,
          action: 'package_term.printed',
          entityType: document ? 'package_term_document' : 'package_contract',
          entityId: document?.id ?? item.id,
          changes: { saleId: sale.id, kind: out.kind, status: out.status, personIds: shown },
        },
        tx,
      );
      return out;
    });
    if ('limited' in outcome) {
      throw new ProblemException('patient.usage_limit_reached', { retryAfterSeconds: outcome.limited });
    }
    return outcome;
  }

  // ---------------------------------------------------------------- envio e assinatura

  async send(
    auth: RequestAuth,
    client: ClientInfo,
    saleId: string,
    itemId: string,
    fingerprint: string,
  ): Promise<PackageTermView> {
    return this.db.run(async (tx) => {
      const sale = await this.sales.writable(tx, auth, saleId);
      const item = this.packageItem(sale, itemId);
      const mode = this.signature.mode;
      if (mode === 'unavailable') throw new ProblemException('package_term.signature_unavailable');
      const live = await tx.packageTermDocument.findFirst({
        where: { saleItemId: item.id, status: { in: LIVE } },
        select: { id: true },
      });
      if (live) throw new ProblemException('package_term.locked');
      const contract = await tx.packageContract.findFirst({ where: { saleItemId: item.id } });
      const facts = await this.facts(tx, sale, item, contract);
      const pendencies = termPendencies(facts);
      if (pendencies.length) {
        throw new ProblemException('package_term.incomplete', {
          errors: pendencies.map((p) => ({ path: p.code, message: p.label })),
        });
      }
      const signers = termSigners(facts);
      if (this.fingerprint(sale.tenantId, facts, signers) !== fingerprint) {
        throw new ProblemException('package_term.changed');
      }
      const id = randomUUID();
      const stored: StoredTerm = {
        salt: randomBytes(16).toString('hex'),
        document: termContent(facts, true),
        screen: termContent(facts, false),
        destinations: Object.fromEntries(signers.map((s) => [s.role, s.contact!.value])),
      };
      await tx.packageTermDocument.create({
        data: {
          tenantId: sale.tenantId,
          id,
          saleItemId: item.id,
          unitId: sale.unitId,
          provider: mode,
          contentSealed: this.cipher.seal({ tenantId: sale.tenantId, documentId: id }, JSON.stringify(stored)),
          contentSha256: documentHash(stored),
          review: await this.reviewOf(tx, sale, item, contract, facts),
          sentAt: this.clock.now(),
          sentBy: auth.user.id,
        },
      });
      await tx.packageTermSigner.createMany({
        data: signers.map((s) => ({
          tenantId: sale.tenantId,
          documentId: id,
          role: s.role,
          personId: s.personId,
          userId: s.userId,
          channel: s.contact!.channel,
          destinationHint: s.contact!.hint,
        })),
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unitId,
          unitName: null,
          action: 'package_term.sent',
          entityType: 'package_term_document',
          entityId: id,
          changes: { saleId: sale.id, saleItemId: item.id, provider: mode, signers: signers.map((s) => s.role) },
        },
        tx,
      );
      return this.viewOf(tx, auth, sale, item);
    });
  }

  /** Invalida os convites que ainda aguardam. O documento e as assinaturas já dadas ficam guardados. */
  async cancel(
    auth: RequestAuth,
    client: ClientInfo,
    saleId: string,
    itemId: string,
    input: { documentId: string; reason: string },
  ): Promise<PackageTermView> {
    return this.db.run(async (tx) => {
      const sale = await this.sales.writable(tx, auth, saleId);
      const item = this.packageItem(sale, itemId);
      const document = await tx.packageTermDocument.findFirst({
        where: { id: input.documentId, saleItemId: item.id },
        select: { id: true },
      });
      if (!document) throw new ProblemException('resource.not_found');
      const { count } = await tx.packageTermDocument.updateMany({
        where: { id: document.id, status: 'sent' },
        data: {
          status: 'cancelled',
          cancelledAt: this.clock.now(),
          cancelledBy: auth.user.id,
          cancelReason: input.reason,
        },
      });
      if (count === 0) throw new ProblemException('package_term.not_cancellable');
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unitId,
          unitName: null,
          action: 'package_term.send_cancelled',
          entityType: 'package_term_document',
          entityId: document.id,
          changes: { saleId: sale.id, saleItemId: item.id, reason: input.reason },
        },
        tx,
      );
      return this.viewOf(tx, auth, sale, item);
    });
  }

  /**
   * Registra a assinatura que o PROVEDOR confirmou, com o comprovante dele. Não existe rota HTTP para isto: ninguém da
   * clínica registra o aceite em nome de outra pessoa. Com a última assinatura, o documento fica assinado.
   */
  async recordSignature(
    tx: TenantTransactionClient,
    input: { tenantId: string; documentId: string; role: PackageTermSignerRole; receipt: string; signedAt: Date },
  ): Promise<{ signed: boolean }> {
    await tx.$queryRaw`SELECT id FROM package_term_documents WHERE id = ${input.documentId}::uuid FOR UPDATE`;
    const owner = { tenantId: input.tenantId, documentId: input.documentId };
    const { count } = await tx.packageTermSigner.updateMany({
      where: { documentId: input.documentId, role: input.role, signedAt: null, document: { status: 'sent' } },
      data: { signedAt: input.signedAt, receiptSealed: this.cipher.sealReceipt(owner, input.role, input.receipt) },
    });
    if (count === 0) return { signed: false };
    const pending = await tx.packageTermSigner.count({ where: { documentId: input.documentId, signedAt: null } });
    if (pending === 0) {
      await tx.packageTermDocument.update({
        where: { id: input.documentId },
        data: { status: 'signed', signedAt: input.signedAt },
      });
    }
    const document = await tx.packageTermDocument.findUniqueOrThrow({
      where: { id: input.documentId },
      select: { saleItemId: true, unitId: true, status: true },
    });
    // Quem assina é a pessoa, pelo provedor: o evento não tem usuário da clínica como autor.
    await this.audit.record(
      {
        tenantId: input.tenantId,
        action: 'package_term.signed',
        outcome: 'success',
        actorUserId: null,
        unitId: document.unitId,
        entityType: 'package_term_document',
        entityId: input.documentId,
        changes: { saleItemId: document.saleItemId, role: input.role, status: document.status },
      },
      tx,
    );
    return { signed: pending === 0 };
  }

  // ---------------------------------------------------------------- "Ver pacotes e termos"

  async contractsOf(auth: RequestAuth, client: ClientInfo, personId: string): Promise<PackageContractList> {
    const units = unitsWith(auth.grants, auth.units, 'sales.read');
    if (units.length === 0) throw new ProblemException('access.forbidden');
    return this.db.run(async (tx) => {
      const person = await tx.patient.findUnique({ where: { id: personId }, select: { id: true } });
      if (!person) throw new ProblemException('resource.not_found');
      const ids = await personAliases(tx, personId);
      const rows = await tx.$queryRaw<(Omit<PackageContractRow, 'total'> & { total: string })[]>`
        SELECT s.id AS "saleId", i.id AS "saleItemId", s.number AS "saleNumber", s.status AS "saleStatus",
               s.unit_id AS "unitId", u.name AS "unitName", k.name AS "packageName",
               coalesce(nullif(b.social_name, ''), b.full_name) AS "beneficiaryName",
               array_remove(ARRAY[
                 CASE WHEN i.beneficiary_person_id = ANY (${ids}::uuid[]) THEN 'beneficiary' END,
                 CASE WHEN c.contractor_person_id = ANY (${ids}::uuid[]) THEN 'contractor' END,
                 CASE WHEN s.payer_person_id = ANY (${ids}::uuid[]) THEN 'payer' END,
                 CASE WHEN c.debt_assumed_by_person_id = ANY (${ids}::uuid[]) THEN 'financial_guardian' END], NULL) AS roles,
               to_char(coalesce(s.confirmed_at, s.created_at) AT TIME ZONE u.timezone, 'YYYY-MM-DD') AS date,
               i.total::text AS total,
               (SELECT d.status FROM package_term_documents d
                 WHERE d.tenant_id = i.tenant_id AND d.sale_item_id = i.id AND d.status IN ('sent', 'signed')) AS term
          FROM sale_items i
          JOIN sales s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id
          JOIN units u ON u.tenant_id = s.tenant_id AND u.id = s.unit_id
          JOIN vaccine_packages k ON k.tenant_id = i.tenant_id AND k.id = i.package_id
          JOIN patients b ON b.tenant_id = i.tenant_id AND b.id = i.beneficiary_person_id
          LEFT JOIN package_contracts c ON c.tenant_id = i.tenant_id AND c.sale_item_id = i.id
         WHERE i.item_kind = 'package' AND s.status <> 'discarded' AND s.unit_id = ANY (${units}::uuid[])
           AND (i.beneficiary_person_id = ANY (${ids}::uuid[]) OR s.payer_person_id = ANY (${ids}::uuid[])
             OR c.contractor_person_id = ANY (${ids}::uuid[]) OR c.debt_assumed_by_person_id = ANY (${ids}::uuid[]))
         ORDER BY coalesce(s.confirmed_at, s.created_at) DESC, i.id
         LIMIT ${PACKAGE_CONTRACTS_MAX + 1}`;
      const items = rows.slice(0, PACKAGE_CONTRACTS_MAX);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: auth.requestUnitId ?? null,
          unitName: null,
          action: 'package_contract.listed',
          entityType: 'patient',
          entityId: personId,
          changes: { packages: items.length },
        },
        tx,
      );
      return { items, truncated: rows.length > PACKAGE_CONTRACTS_MAX };
    });
  }

  // ---------------------------------------------------------------- dados da unidade no termo

  async settings(): Promise<PackageTermSettings> {
    return this.db.run(async (tx) => ({ units: await this.unitSettings(tx) }));
  }

  private async unitSettings(tx: TenantTransactionClient, unitId?: string): Promise<PackageTermUnitSettings[]> {
    const units = await tx.unit.findMany({
      where: { status: 'active', ...(unitId ? { id: unitId } : {}) },
      include: { legalEntity: { select: { corporateName: true, cnpj: true } } },
      orderBy: { name: 'asc' },
    });
    const [saved, members] = await Promise.all([
      tx.packageTermSetting.findMany({ where: { unitId: { in: units.map((u) => u.id) } } }),
      tx.membership.findMany({
        where: { user: { status: 'active' } },
        select: { unitId: true, user: { select: { id: true, name: true } } },
      }),
    ]);
    const chosen = await tx.user.findMany({
      where: { id: { in: saved.flatMap((s) => (s.representativeUserId ? [s.representativeUserId] : [])) } },
      select: { id: true, name: true },
    });
    return units.map((u) => {
      const s = saved.find((x) => x.unitId === u.id);
      const user = chosen.find((x) => x.id === s?.representativeUserId);
      const people = new Map(
        members.filter((m) => m.unitId === null || m.unitId === u.id).map((m) => [m.user.id, m.user.name]),
      );
      return {
        unitId: u.id,
        unitName: u.name,
        corporateName: u.legalEntity.corporateName,
        cnpj: u.legalEntity.cnpj,
        address: joinAddress(u),
        representative: user
          ? { userId: user.id, name: user.name, role: s!.representativeRole!, active: people.has(user.id) }
          : null,
        contactPhone: s?.contactPhone ?? null,
        contactEmail: s?.contactEmail ?? null,
        version: s?.version ?? 0,
        candidates: [...people]
          .map(([userId, name]) => ({ userId, name }))
          .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
      };
    });
  }

  async saveSettings(
    auth: RequestAuth,
    client: ClientInfo,
    unitId: string,
    input: PackageTermUnitSettingsInput,
  ): Promise<PackageTermUnitSettings> {
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM units WHERE id = ${unitId}::uuid FOR UPDATE`;
      const [unit] = await this.unitSettings(tx, unitId);
      if (!unit) throw new ProblemException('resource.not_found');
      if (unit.version !== input.version) throw new ProblemException('resource.version_conflict');
      if (input.representativeUserId && !unit.candidates.some((c) => c.userId === input.representativeUserId)) {
        throw new ProblemException('validation_failed', {
          errors: [{ path: 'representativeUserId', message: 'Escolha uma pessoa ativa com acesso a esta unidade' }],
        });
      }
      const { version, ...values } = input;
      const data = { ...values, updatedAt: this.clock.now(), updatedBy: auth.user.id };
      if (version === 0) {
        await tx.packageTermSetting.create({ data: { ...data, tenantId: auth.session.tenantId, unitId } });
      } else {
        await tx.packageTermSetting.updateMany({ where: { unitId }, data: { ...data, version: { increment: 1 } } });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId,
          unitName: unit.unitName,
          action: 'package_term.settings_changed',
          entityType: 'package_term_settings',
          entityId: unitId,
          changes: {
            representativeUserId: input.representativeUserId,
            hasPhone: !!input.contactPhone,
            hasEmail: !!input.contactEmail,
          },
        },
        tx,
      );
      return (await this.unitSettings(tx, unitId))[0]!;
    });
  }
}
