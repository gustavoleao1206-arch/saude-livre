import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  CONTRACT_DOCUMENT_MAX_BYTES,
  CONTRACT_IMPORT_MAX_DOCUMENTS,
  type ContractDocument,
  type ContractDocumentKind,
  type ContractDocumentStatus,
  type ContractImport,
  type ContractImportKind,
  type ContractImportListItem,
  type ContractImportListQueryParsed,
  type ContractImportPage,
  type ContractImportStatus,
  type ContractImportUpdateParsed,
  type ContractImportUploadQuery,
  type ContractImportUploadResult,
  type ContractParty,
  type ContractPriceKind,
  type ImportFieldKey,
  type ImportPriceRow,
  importFieldInfo,
  priceTableOn,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import {
  CONTRACT_READING_VERSION,
  type ContractReading,
  EMPTY_READING,
} from '../../core/documents/contract-reading.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { addressOf, ClientCompaniesService, type ClientCompanyRow } from './client-companies.service.js';
import { CompanyContractsService } from './company-contracts.service.js';
import { DOCUMENT_SELECT, documentView, userNames } from './company-records.service.js';
import { ContractAmendmentsService } from './contract-amendments.service.js';
import { checkField } from './contract-import-fields.js';
import type { CatalogItem } from './contract-import-items.js';
import { type Identified, identifyParties, type OwnUnit } from './contract-import-parties.js';
import { ContractImportQueueService } from './contract-import-queue.service.js';
import {
  type AmendedContract,
  buildReview,
  COMPANY_COLUMNS,
  type CompanyContractRef,
  type Corrections,
  inheritedId,
  inheritPrices,
  type Review,
  type ReviewDocument,
  sameNumber,
} from './contract-import-review.js';
import { packageCompositions, type PriceLine, priceTables, usableTables } from './contract-prices.js';
import { CONTRACT_SELECT, type ContractRow } from './contract-state.js';
import { AMENDABLE_KEYS, type ContractValues } from './contract-values.js';
import { groupBy } from './group-by.js';

const IMPORT_SELECT = {
  id: true,
  kind: true,
  status: true,
  companyId: true,
  contractId: true,
  linkConfirmed: true,
  corrections: true,
  version: true,
  createdAt: true,
  createdBy: true,
  updatedAt: true,
} as const satisfies Prisma.CompanyContractImportSelect;
type ImportRow = Prisma.CompanyContractImportGetPayload<{ select: typeof IMPORT_SELECT }>;

const READING_SELECT = { ...DOCUMENT_SELECT, reading: true } as const;
type DocumentRow = Prisma.CompanyContractDocumentGetPayload<{ select: typeof READING_SELECT }>;

const LABEL = 'Importação de contrato em PDF';
const isOpen = (status: string): boolean => status === 'reading' || status === 'review';
const correctionsOf = (row: Pick<ImportRow, 'corrections'>): Corrections => (row.corrections ?? {}) as Corrections;

/** A leitura guardada. A de uma versão anterior do leitor não vale: a tela oferece ler de novo. */
function readingOf(json: unknown): ContractReading {
  const reading = json as ContractReading | null;
  return reading?.version === CONTRACT_READING_VERSION ? reading : EMPTY_READING;
}

/** Um PDF começa com `%PDF-`, às vezes depois de alguns bytes soltos. */
const isPdf = (data: Buffer): boolean => data.subarray(0, 1024).includes('%PDF-');

interface Assembled {
  readonly row: ImportRow;
  readonly kind: ContractImportKind;
  readonly documents: readonly DocumentRow[];
  readonly parties: Identified;
  readonly company: ClientCompanyRow | null;
  readonly contract: AmendedContract | null;
  readonly contractRow: ContractRow | null;
  readonly review: Review;
}

/**
 * A importação do contrato em PDF (ADR-0067): os arquivos, a revisão e a confirmação. Tudo com `companies.manage` de rede.
 * A leitura é da fila; aqui a revisão é refeita a cada consulta com o que foi lido, o que a pessoa corrigiu e o cadastro.
 * Confirmar grava a empresa, o contrato em rascunho (ou o aditivo a aprovar), os preços e os documentos numa transação, e
 * não mexe em caixa, estoque, contas a receber nem nota.
 */
@Injectable()
export class ContractImportsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly queue: ContractImportQueueService,
    private readonly companies: ClientCompaniesService,
    private readonly contracts: CompanyContractsService,
    private readonly amendments: ContractAmendmentsService,
  ) {}

  // ---------------------------------------------------------------- arquivos

  async upload(
    auth: RequestAuth,
    client: ClientInfo,
    query: ContractImportUploadQuery,
    file: { readonly name: string; readonly data: Buffer },
  ): Promise<ContractImportUploadResult> {
    if (file.data.length === 0 || file.data.length > CONTRACT_DOCUMENT_MAX_BYTES || !isPdf(file.data))
      throw new ProblemException('contract_import.file_invalid');
    const sha256 = createHash('sha256').update(file.data).digest('hex');
    let result: ContractImportUploadResult;
    try {
      result = await this.db.run((tx) =>
        query.importId
          ? this.attach(tx, auth, client, query.importId, query, { ...file, sha256 })
          : this.open(tx, auth, client, query, { ...file, sha256 }),
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Dois envios do mesmo arquivo ao mesmo tempo: o segundo recebe a importação do primeiro.
      const known = await this.db.run((tx) => this.known(tx, sha256, query.importId));
      if (!known) throw error;
      return known;
    }
    if (!result.duplicate) this.queue.wake();
    return result;
  }

  /** O mesmo arquivo, já enviado: na mesma importação ou como o contrato principal de outra. */
  private async known(
    tx: TenantTransactionClient,
    sha256: string,
    importId?: string,
  ): Promise<ContractImportUploadResult | null> {
    const doc = await tx.companyContractDocument.findFirst({
      where: { sha256, removedAt: null, OR: [{ main: true }, ...(importId ? [{ importId }] : [])] },
      orderBy: { id: 'desc' },
      select: { id: true, importId: true },
    });
    if (!doc) return null;
    const row = await tx.companyContractImport.findUniqueOrThrow({
      where: { id: doc.importId },
      select: IMPORT_SELECT,
    });
    const contract =
      row.status === 'confirmed'
        ? await tx.companyContract.findUnique({ where: { id: row.contractId! }, select: { number: true } })
        : null;
    return {
      importId: row.id,
      documentId: doc.id,
      duplicate: true,
      status: row.status as ContractImportStatus,
      contractId: contract ? row.contractId : null,
      contractNumber: contract?.number ?? null,
    };
  }

  private async open(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    query: ContractImportUploadQuery,
    file: { readonly name: string; readonly data: Buffer; readonly sha256: string },
  ): Promise<ContractImportUploadResult> {
    const known = await this.known(tx, file.sha256);
    if (known) return known;
    if (query.companyId) {
      const company = await tx.clientCompany.findUnique({ where: { id: query.companyId }, select: { id: true } });
      if (!company) throw new ProblemException('resource.not_found');
    }
    if (query.contractId) {
      const contract = await this.contracts.readRow(tx, auth, query.contractId);
      if (contract.status !== 'active')
        throw new ProblemException('contract.invalid_transition', {
          detail: 'O aditivo é para o contrato ativo. No rascunho, edite o contrato direto.',
        });
    }
    const kind: ContractImportKind = query.contractId || query.kind === 'amendment' ? 'amendment' : 'contract';
    const documentKind = query.kind ?? (kind === 'amendment' ? 'amendment' : 'contract');
    const row = await tx.companyContractImport.create({
      data: {
        tenantId: auth.session.tenantId,
        kind,
        companyId: query.companyId ?? null,
        contractId: query.contractId ?? null,
        // Quem começou pela ficha do contrato quer um aditivo, diga o que disser o título do PDF.
        corrections: query.contractId ? { kind } : {},
        createdBy: auth.user.id,
      },
      select: { id: true },
    });
    const documentId = await this.store(tx, auth, client, row.id, documentKind, true, file);
    return {
      importId: row.id,
      documentId,
      duplicate: false,
      status: 'reading',
      contractId: null,
      contractNumber: null,
    };
  }

  private async attach(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    importId: string,
    query: ContractImportUploadQuery,
    file: { readonly name: string; readonly data: Buffer; readonly sha256: string },
  ): Promise<ContractImportUploadResult> {
    const row = await this.lockOpen(tx, importId);
    const documents = await tx.companyContractDocument.findMany({
      where: { importId, removedAt: null },
      select: { id: true, sha256: true, main: true, kind: true },
    });
    const same = documents.find((d) => d.sha256 === file.sha256);
    if (same)
      return {
        importId,
        documentId: same.id,
        duplicate: true,
        status: row.status as ContractImportStatus,
        contractId: null,
        contractNumber: null,
      };
    const replaced = query.replaces ? documents.find((d) => d.id === query.replaces) : undefined;
    if (query.replaces && !replaced) throw new ProblemException('resource.not_found');
    if (!replaced && documents.length >= CONTRACT_IMPORT_MAX_DOCUMENTS)
      throw new ProblemException('contract_import.too_many_files');
    if (replaced) await this.take(tx, auth, replaced.id);
    const kind = query.kind ?? (replaced?.kind as ContractDocumentKind | undefined) ?? 'other';
    const main = replaced?.main ?? documents.length === 0;
    const documentId = await this.store(tx, auth, client, importId, kind, main, file, replaced?.id);
    const corrections = correctionsOf(row);
    await tx.companyContractImport.update({
      where: { id: importId },
      data: {
        status: 'reading',
        corrections: {
          ...corrections,
          ...(replaced ? { prices: inheritPrices(corrections.prices, replaced.id, documentId) } : {}),
          // O tipo escolhido no envio ("Anexar tabela") vale mais que o que a leitura achar.
          ...(query.kind ? { documentKinds: { ...corrections.documentKinds, [documentId]: query.kind } } : {}),
        },
        version: { increment: 1 },
        updatedBy: auth.user.id,
      },
    });
    return { importId, documentId, duplicate: false, status: 'reading', contractId: null, contractNumber: null };
  }

  private async store(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    importId: string,
    kind: ContractDocumentKind,
    main: boolean,
    file: { readonly name: string; readonly data: Buffer; readonly sha256: string },
    replaces?: string,
  ): Promise<string> {
    const { id } = await tx.companyContractDocument.create({
      data: {
        tenantId: auth.session.tenantId,
        importId,
        kind,
        main,
        fileName: file.name,
        sizeBytes: file.data.length,
        sha256: file.sha256,
        data: new Uint8Array(file.data),
        createdBy: auth.user.id,
      },
      select: { id: true },
    });
    await this.record(
      tx,
      auth,
      client,
      importId,
      replaces ? 'contract_import.file_replaced' : 'contract_import.file_added',
      {
        documentId: id,
        ...(replaces ? { replaces } : {}),
        kind,
        sizeBytes: file.data.length,
      },
    );
    return id;
  }

  private async take(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<void> {
    await tx.companyContractDocument.update({
      where: { id },
      data: { removedAt: this.clock.now(), removedBy: auth.user.id },
    });
  }

  /** Tira um anexo da importação. O arquivo continua guardado, fora das telas. */
  async removeDocument(auth: RequestAuth, client: ClientInfo, id: string, documentId: string, version: number) {
    return this.db.run(async (tx) => {
      const row = await this.lockOpen(tx, id);
      assertVersion(row, version);
      const documents = await tx.companyContractDocument.findMany({
        where: { importId: id, removedAt: null },
        select: { id: true, main: true, status: true },
      });
      const doc = documents.find((d) => d.id === documentId);
      if (!doc) throw new ProblemException('resource.not_found');
      if (doc.main)
        throw new ProblemException('validation_failed', {
          detail: 'O contrato principal não sai da importação. Substitua o arquivo ou descarte a importação.',
        });
      await this.take(tx, auth, documentId);
      const waiting = documents.some((d) => d.id !== documentId && (d.status === 'queued' || d.status === 'reading'));
      await this.record(tx, auth, client, id, 'contract_import.updated', { fields: [], prices: 0 });
      return this.touch(tx, auth, id, { status: waiting ? 'reading' : 'review' });
    });
  }

  /** Lê de novo os documentos que não foram lidos por inteiro. As correções da pessoa ficam. */
  async reread(auth: RequestAuth, client: ClientInfo, id: string, version: number) {
    const result = await this.db.run(async (tx) => {
      const row = await this.lockOpen(tx, id);
      assertVersion(row, version);
      const again = await tx.companyContractDocument.updateMany({
        where: {
          importId: id,
          removedAt: null,
          status: { in: ['read', 'failed'] },
          problem: { not: null },
        },
        data: { status: 'queued', problem: null, attempts: 0, readingAt: null, pagesRead: 0, pagesFromImage: 0 },
      });
      if (again.count === 0) return this.view(tx, auth, await this.assemble(tx, auth, row));
      await this.record(tx, auth, client, id, 'contract_import.updated', { fields: [], prices: 0 });
      return this.touch(tx, auth, id, { status: 'reading' });
    });
    this.queue.wake();
    return result;
  }

  // ---------------------------------------------------------------- leitura

  async list(auth: RequestAuth, query: ContractImportListQueryParsed): Promise<ContractImportPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('company_contract_imports', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await tx.companyContractImport.findMany({
        where: {
          status: { in: query.status === 'open' ? ['reading', 'review'] : [query.status] },
          ...(after ? { id: { lt: after.id } } : {}),
        },
        select: IMPORT_SELECT,
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('company_contract_imports', owner, { name: last.id, id: last.id }),
      );
      const ids = page.items.map((r) => r.id);
      const documents = await tx.companyContractDocument.findMany({
        where: { importId: { in: ids }, removedAt: null },
        orderBy: { id: 'asc' },
        select: DOCUMENT_SELECT,
      });
      // Só as partes, sem trazer a leitura inteira de cada contrato.
      const read = ids.length
        ? await tx.$queryRaw<{ id: string; importId: string; parties: ContractReading['parties'] | null }[]>`
            SELECT id, import_id AS "importId", reading->'parties' AS parties FROM company_contract_documents
             WHERE import_id = ANY(${ids}::uuid[]) AND removed_at IS NULL AND reading IS NOT NULL ORDER BY id`
        : [];
      const own = await this.ownEntities(tx);
      const [names, companies, contracts] = await Promise.all([
        userNames(tx, [...page.items.map((r) => r.createdBy), ...documents.map((d) => d.createdBy)]),
        tx.clientCompany.findMany({
          where: { id: { in: page.items.flatMap((r) => r.companyId ?? []) } },
          select: { id: true, corporateName: true, tradeName: true },
        }),
        tx.companyContract.findMany({
          where: { id: { in: page.items.flatMap((r) => r.contractId ?? []) } },
          select: { id: true, number: true, companyId: true },
        }),
      ]);
      const holders = await tx.clientCompany.findMany({
        where: { id: { in: contracts.map((c) => c.companyId) } },
        select: { id: true, corporateName: true, tradeName: true },
      });
      const company = new Map([...companies, ...holders].map((c) => [c.id, c.tradeName ?? c.corporateName]));
      const contract = new Map(contracts.map((c) => [c.id, c]));
      return {
        items: page.items.map((row): ContractImportListItem => {
          const linked = contract.get(row.contractId ?? '');
          const parties = read
            .filter((r) => r.importId === row.id)
            .map((r) => ({ id: r.id, reading: { parties: r.parties ?? [] } }));
          const chosen = correctionsOf(row).fields;
          const client = identifyParties(parties, own, chosen?.cnpj ?? null, null).client;
          return this.core(
            row,
            documents.filter((d) => d.importId === row.id).map((d) => documentView(d, names)),
            company.get(linked?.companyId ?? '') ??
              chosen?.corporateName ??
              client?.name ??
              company.get(row.companyId ?? '') ??
              null,
            linked?.number ?? null,
            names,
          );
        }),
        nextCursor: page.nextCursor,
      };
    });
  }

  private core(
    row: ImportRow,
    documents: ContractDocument[],
    companyName: string | null,
    contractNumber: number | null,
    names: ReadonlyMap<string, string>,
  ): ContractImportListItem {
    return {
      id: row.id,
      kind: row.kind as ContractImportKind,
      status: row.status as ContractImportStatus,
      title: companyName ?? documents[0]?.fileName ?? LABEL,
      contractNumber,
      documents,
      created: { at: row.createdAt.toISOString(), userId: row.createdBy, name: names.get(row.createdBy) ?? '' },
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async get(auth: RequestAuth, id: string): Promise<ContractImport> {
    return this.db.run(async (tx) => {
      const row = await tx.companyContractImport.findUnique({ where: { id }, select: IMPORT_SELECT });
      if (!row) throw new ProblemException('resource.not_found');
      return this.view(tx, auth, await this.assemble(tx, auth, row));
    });
  }

  private ownEntities(tx: TenantTransactionClient) {
    return tx.legalEntity.findMany({ select: { id: true, cnpj: true, corporateName: true, tradeName: true } });
  }

  /** Tudo de que a revisão precisa, e a revisão pronta. */
  private async assemble(tx: TenantTransactionClient, auth: RequestAuth, row: ImportRow): Promise<Assembled> {
    const corrections = correctionsOf(row);
    const kind = row.kind as ContractImportKind;
    const documents = await tx.companyContractDocument.findMany({
      where: { importId: row.id, removedAt: null },
      orderBy: [{ main: 'desc' }, { id: 'asc' }],
      select: READING_SELECT,
    });
    const reviewed = documents.map((d): ReviewDocument => ({
      id: d.id,
      kind: d.kind as ContractDocumentKind,
      status: d.status as ContractDocumentStatus,
      reading: readingOf(d.reading),
    }));
    const [entities, units, started] = await Promise.all([
      this.ownEntities(tx),
      tx.unit.findMany({
        orderBy: { name: 'asc' },
        select: { id: true, name: true, district: true, city: true, status: true, legalEntityId: true },
      }),
      row.companyId ? tx.clientCompany.findUnique({ where: { id: row.companyId }, select: { cnpj: true } }) : null,
    ]);
    const cnpjOf = new Map(entities.map((e) => [e.id, e.cnpj]));
    const ownUnits = units.map((u): OwnUnit => ({
      ...u,
      active: u.status === 'active',
      cnpj: cnpjOf.get(u.legalEntityId) ?? '',
    }));
    const parties = identifyParties(reviewed, entities, corrections.fields?.cnpj ?? null, started?.cnpj ?? null);
    const found = parties.cnpj ? await this.companies.findByCnpj(tx, parties.cnpj) : null;
    const companyContracts = found ? await this.contractsOf(tx, auth, found.id) : [];
    const target = kind === 'amendment' ? this.amendmentTarget(row, reviewed, companyContracts) : null;
    const dates = [
      corrections.fields?.effectiveOn ??
        reviewed.flatMap((d) => d.reading.facts.effectiveOn ?? d.reading.facts.signedOn ?? [])[0]?.value,
      corrections.fields?.tableValidFrom ?? reviewed.flatMap((d) => d.reading.facts.tableValidFrom ?? [])[0]?.value,
    ];
    const amended = target ? await this.amended(tx, auth, target, dates) : null;
    const responsible = await this.contracts.mayFollow(tx, row.createdBy);
    const review = buildReview({
      kind,
      documents: reviewed,
      corrections,
      parties,
      units: ownUnits,
      activeUnitId: auth.requestUnitId ?? auth.activeUnitId,
      responsibleUserId: responsible ? row.createdBy : null,
      catalog: await this.catalog(tx),
      company: found ? { id: found.id, active: found.status === 'active', values: companyValues(found) } : null,
      companyContracts,
      contract: amended?.contract ?? null,
      linkConfirmed: row.linkConfirmed,
    });
    return {
      row,
      kind,
      documents,
      parties,
      company: found,
      contract: amended?.contract ?? null,
      contractRow: amended?.row ?? null,
      review,
    };
  }

  /** Itens ativos do cadastro, com os apelidos e os nomes comerciais das vacinas. */
  private async catalog(tx: TenantTransactionClient): Promise<CatalogItem[]> {
    const where = { status: 'active' };
    const [vaccines, services, packages, aliases, products] = await Promise.all([
      tx.vaccine.findMany({ where, select: { id: true, name: true, abbreviation: true } }),
      tx.saleService.findMany({ where, select: { id: true, name: true } }),
      tx.vaccinePackage.findMany({ where, select: { id: true, name: true } }),
      tx.vaccineAlias.findMany({ select: { vaccineId: true, alias: true } }),
      tx.vaccineProduct.findMany({ where, select: { vaccineId: true, tradeName: true } }),
    ]);
    const compositions = await packageCompositions(
      tx,
      packages.map((p) => p.id),
    );
    const other = groupBy(
      [
        ...aliases.map((a) => [a.vaccineId, a.alias] as const),
        ...products.map((p) => [p.vaccineId, p.tradeName] as const),
      ],
      ([id]) => id,
    );
    const item = (itemKind: ContractPriceKind, itemId: string, name: string): CatalogItem => ({
      itemKind,
      itemId,
      name,
      aliases: [],
    });
    return [
      ...vaccines.map((v) => ({
        ...item('vaccine', v.id, v.name),
        aliases: [...(v.abbreviation ? [v.abbreviation] : []), ...(other.get(v.id) ?? []).map(([, name]) => name)],
      })),
      ...services.map((s) => item('service', s.id, s.name)),
      ...packages.map((p) => ({ ...item('package', p.id, p.name), composition: compositions.get(p.id) ?? [] })),
    ];
  }

  private async contractsOf(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    companyId: string,
  ): Promise<CompanyContractRef[]> {
    const rows = await tx.companyContract.findMany({
      where: { companyId, status: { not: 'cancelled' } },
      orderBy: { number: 'desc' },
      select: CONTRACT_SELECT,
    });
    const states = await this.contracts.states(tx, auth, rows);
    return rows.map((r) => {
      const { values } = states.get(r.id)!;
      return {
        id: r.id,
        number: r.number,
        externalNumber: values.externalNumber ?? null,
        startsOn: values.startsOn!,
        endsOn: values.endsOn ?? null,
        status: r.status as CompanyContractRef['status'],
        current: r.status === 'active',
      };
    });
  }

  /** O contrato escolhido; sem escolha, o ativo com o número citado ou o único ativo da empresa. A pessoa confirma. */
  private amendmentTarget(
    row: ImportRow,
    documents: readonly ReviewDocument[],
    contracts: readonly CompanyContractRef[],
  ): string | null {
    if (row.contractId) return row.contractId;
    const active = contracts.filter((c) => c.current);
    const number = documents.flatMap((d) => d.reading.facts.contractRef ?? [])[0]?.value ?? null;
    const same = active.filter((c) => sameNumber(c.externalNumber, number));
    if (same.length === 1) return same[0]!.id;
    return active.length === 1 ? active[0]!.id : null;
  }

  private async amended(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    id: string,
    /** A data do aditivo e a da tabela nova, quando lidas ou escolhidas. */
    dates: readonly (string | null | undefined)[],
  ): Promise<{ contract: AmendedContract; row: ContractRow }> {
    const row = await this.contracts.readRow(tx, auth, id);
    const state = (await this.contracts.states(tx, auth, [row])).get(id)!;
    const company = await tx.clientCompany.findUniqueOrThrow({
      where: { id: row.companyId },
      select: { cnpj: true, corporateName: true, tradeName: true },
    });
    const starts = state.latest.startsOn!;
    const today = this.contracts.today(auth, row.unitId);
    // A base é a tabela que estaria valendo quando a nova começar: o aditivo parcial preserva o resto dela.
    const known = dates.filter((d): d is string => !!d && checkField('effectiveOn', d).ok);
    const day = [...(known.length > 0 ? known : [today]), starts].sort().at(-1)!;
    const tables = usableTables((await priceTables(tx, [row])).get(id) ?? [], row.status);
    const table = priceTableOn(tables, day) ?? tables[0] ?? null;
    return {
      row,
      contract: {
        id,
        number: row.number,
        companyName: company.tradeName ?? company.corporateName,
        companyCnpj: company.cnpj,
        values: state.latest,
        lines: table?.items ?? [],
        pendingAmendment: state.amendments.some((a) => a.status === 'pending'),
        amendments: state.amendments,
        tables,
      },
    };
  }

  private async view(tx: TenantTransactionClient, auth: RequestAuth, a: Assembled): Promise<ContractImport> {
    const { row, review, contract } = a;
    const names = await userNames(tx, [row.createdBy, ...a.documents.map((d) => d.createdBy)]);
    const documents = a.documents.map(({ reading: _reading, ...d }) => documentView(d, names));
    let result: ContractImport['result'] = null;
    if (row.status === 'confirmed') {
      const done = await tx.companyContract.findUniqueOrThrow({
        where: { id: row.contractId! },
        select: { id: true, number: true, companyId: true },
      });
      const amendment = await tx.companyContractAmendment.findFirst({
        where: { importId: row.id },
        select: { id: true },
      });
      result = {
        companyId: done.companyId,
        contractId: done.id,
        contractNumber: done.number,
        amendmentId: amendment?.id ?? null,
      };
    }
    const named = review.fields.find((f) => f.key === 'corporateName')?.value ?? a.parties.client?.name ?? null;
    return {
      ...this.core(
        row,
        documents,
        contract?.companyName ?? a.company?.tradeName ?? a.company?.corporateName ?? named,
        result?.contractNumber ?? contract?.number ?? null,
        names,
      ),
      version: row.version,
      parties: a.parties.parties.map((p) => ({
        cnpj: p.cnpj,
        name: p.name,
        role: p.role,
        roleText: p.roleText,
        ours: p.ours,
        source: { documentId: p.documentId, page: p.source.page, quote: p.source.quote, boxes: [...p.source.boxes] },
      })),
      company: a.company
        ? {
            id: a.company.id,
            cnpj: a.company.cnpj,
            corporateName: a.company.corporateName,
            tradeName: a.company.tradeName,
            active: a.company.status === 'active',
          }
        : null,
      contract: contract
        ? {
            id: contract.id,
            number: contract.number,
            companyName: contract.companyName,
            startsOn: contract.values.startsOn!,
            endsOn: contract.values.endsOn ?? null,
          }
        : null,
      linkConfirmed: row.linkConfirmed,
      ...review,
      ...(isOpen(row.status) ? {} : { blockers: [] }),
      result,
    };
  }

  // ---------------------------------------------------------------- revisão

  async update(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: ContractImportUpdateParsed,
  ): Promise<ContractImport> {
    return this.db.run(async (tx) => {
      const row = await this.lockOpen(tx, id);
      assertVersion(row, input.version);
      const before = correctionsOf(row);
      const fields = { ...before.fields };
      const prices = { ...before.prices };
      for (const key of input.reset ?? []) delete fields[key];
      const errors: { path: string; message: string }[] = [];
      for (const [key, raw] of Object.entries(input.fields ?? {}) as [ImportFieldKey, string | null][]) {
        const check = checkField(key, raw);
        if (check.ok) fields[key] = check.value;
        else errors.push({ path: `fields.${key}`, message: check.message });
      }
      if (input.clientCnpj) fields.cnpj = input.clientCnpj;
      if (errors.length > 0) throw new ProblemException('validation_failed', { errors });
      for (const rowId of [...(input.resetPrices ?? []), ...(input.prices ?? []).map((p) => p.id)]) {
        delete prices[rowId];
        delete prices[inheritedId(rowId)];
      }
      for (const line of input.prices ?? []) prices[line.id] = line;
      const documentIds = Object.keys(input.documentKinds ?? {});
      if (documentIds.length > 0) {
        const own = await tx.companyContractDocument.count({
          where: { importId: id, removedAt: null, id: { in: documentIds } },
        });
        if (own !== documentIds.length) throw new ProblemException('resource.not_found');
      }
      const corrections: Corrections = {
        ...before,
        fields,
        prices,
        ...(input.kind ? { kind: input.kind } : {}),
        documentKinds: { ...before.documentKinds, ...input.documentKinds },
      };
      if (JSON.stringify(corrections).length > 900_000)
        throw new ProblemException('validation_failed', {
          detail: 'A revisão ficou grande demais. Divida em duas tabelas.',
        });
      let contractId = input.contractId === undefined ? row.contractId : input.contractId;
      if (input.contractId) {
        const contract = await this.contracts.readRow(tx, auth, input.contractId);
        if (contract.status !== 'active')
          throw new ProblemException('contract.invalid_transition', { detail: 'O aditivo é para o contrato ativo.' });
      }
      const kind = input.kind ?? (row.kind as ContractImportKind);
      if (kind === 'contract') contractId = null;
      // Trocar o contrato pede uma confirmação nova.
      const linkConfirmed =
        kind === 'amendment' &&
        contractId !== null &&
        (input.linkConfirmed ?? (contractId === row.contractId && row.linkConfirmed));
      for (const documentId of documentIds)
        await tx.companyContractDocument.update({
          where: { id: documentId },
          data: { kind: input.documentKinds![documentId]! },
        });
      await this.record(tx, auth, client, id, 'contract_import.updated', {
        fields: [
          ...new Set([
            ...Object.keys(input.fields ?? {}),
            ...(input.reset ?? []),
            ...(input.clientCnpj ? ['cnpj'] : []),
          ]),
        ],
        prices: (input.prices?.length ?? 0) + (input.resetPrices?.length ?? 0),
      });
      return this.touch(tx, auth, id, {
        corrections: corrections as unknown as Prisma.InputJsonValue,
        kind,
        contractId,
        linkConfirmed,
      });
    });
  }

  async discard(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<ContractImport> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, id);
      if (row.status === 'discarded') return this.view(tx, auth, await this.assemble(tx, auth, row));
      if (!isOpen(row.status)) throw new ProblemException('contract_import.closed');
      assertVersion(row, version);
      const now = this.clock.now();
      const by = auth.user.id;
      // Fora das telas e sem prender o arquivo: dá para importar o mesmo PDF de novo.
      await tx.companyContractDocument.updateMany({
        where: { importId: id, removedAt: null },
        data: { removedAt: now, removedBy: by },
      });
      await this.record(tx, auth, client, id, 'contract_import.discarded', {});
      return this.touch(tx, auth, id, { status: 'discarded', discardedAt: now, discardedBy: by });
    });
  }

  // ---------------------------------------------------------------- confirmação

  /** Grava tudo de uma vez. Repetido, devolve o mesmo resultado. */
  async confirm(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<ContractImport> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, id);
      if (row.status === 'confirmed') return this.view(tx, auth, await this.assemble(tx, auth, row));
      if (row.status === 'discarded') throw new ProblemException('contract_import.closed');
      assertVersion(row, version);
      const target = row.contractId && row.kind === 'amendment' ? await this.contracts.lock(tx, row.contractId) : null;
      const a = await this.assemble(tx, auth, row);
      const { blockers } = a.review;
      if (blockers.some((b) => b.target === 'reading')) throw new ProblemException('contract_import.still_reading');
      if (blockers.length > 0)
        throw new ProblemException('contract_import.incomplete', {
          errors: blockers.slice(0, 50).map((b) => ({ path: b.target, message: b.message })),
        });
      const { contractId, companyId, amendmentId } =
        a.kind === 'amendment' && target
          ? {
              ...(await this.confirmAmendment(tx, auth, client, a, target)),
              contractId: target.id,
              companyId: target.companyId,
            }
          : { ...(await this.confirmContract(tx, auth, client, a)), amendmentId: null };
      await tx.companyContractDocument.updateMany({
        where: { importId: id, removedAt: null },
        data: { contractId, amendmentId },
      });
      const { added, changed, removed } = a.review.plan.prices;
      await this.record(tx, auth, client, id, 'contract_import.confirmed', {
        contractId,
        company: a.review.plan.company,
        documents: a.documents.length,
        prices: added + changed + removed,
      });
      return this.touch(tx, auth, id, {
        status: 'confirmed',
        companyId,
        contractId,
        confirmedAt: this.clock.now(),
        confirmedBy: auth.user.id,
      });
    });
  }

  private async confirmContract(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    a: Assembled,
  ): Promise<{ contractId: string; companyId: string }> {
    const value = valuesOf(a.review);
    const company = {
      corporateName: value.corporateName!,
      tradeName: value.tradeName ?? null,
      stateRegistration: value.stateRegistration ?? null,
      municipalRegistration: value.municipalRegistration ?? null,
      billingEmail: value.billingEmail ?? null,
      contactName: value.contactName ?? null,
      contactEmail: value.contactEmail ?? null,
      contactPhone: value.contactPhone ?? null,
      address: {
        postalCode: value.postalCode ?? null,
        street: value.street ?? null,
        number: value.number ?? null,
        complement: value.complement ?? null,
        district: value.district ?? null,
        city: value.city ?? null,
        uf: (value.uf ?? null) as ReturnType<typeof addressOf>['uf'],
      },
    };
    let companyId: string;
    if (a.company) {
      const current = await this.companies.lock(tx, a.company.id);
      // Alguém mexeu no cadastro entre a conferência e a confirmação.
      if (current.version !== a.company.version) throw new ProblemException('resource.version_conflict');
      await this.companies.changeIn(tx, auth, client, current, company);
      companyId = current.id;
    } else {
      companyId = (await this.companies.createIn(tx, auth, client, { cnpj: value.cnpj!, ...company })).id;
    }
    const lines = linesOf(a.review.prices);
    const terms = Object.fromEntries(
      Object.entries(value).filter(([key]) => !COMPANY_COLUMNS.includes(key as ImportFieldKey)),
    ) as ContractValues;
    const row = await this.contracts.createDraft(tx, auth, client, {
      companyId,
      unitId: value.unitId!,
      unitIds: (value.unitIds ?? '').split(',').filter(Boolean),
      modality: 'prepaid',
      values: terms,
      parties: a.parties.parties.map(({ cnpj, name, role }): ContractParty => ({ cnpj, name, role })),
      ...(lines.length > 0
        ? {
            table: {
              validFrom: value.tableValidFrom ?? value.startsOn!,
              validTo: value.tableValidTo ?? null,
              origin: 'import' as const,
              lines,
            },
          }
        : {}),
    });
    return { contractId: row.id, companyId };
  }

  private async confirmAmendment(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    a: Assembled,
    target: ContractRow,
  ): Promise<{ amendmentId: string }> {
    const value = valuesOf(a.review);
    const { added, changed, removed } = a.review.plan.prices;
    const amendmentId = await this.amendments.createIn(tx, auth, client, target, {
      importId: a.row.id,
      externalNumber: value.amendmentNumber ?? null,
      signedOn: value.signedOn ?? null,
      effectiveOn: value.effectiveOn!,
      values: Object.fromEntries(AMENDABLE_KEYS.map((key) => [key, value[key] ?? null])),
      table:
        added + changed + removed > 0
          ? {
              validFrom: value.tableValidFrom ?? value.effectiveOn!,
              validTo: value.tableValidTo ?? null,
              before: a.contract!.lines,
              lines: linesOf(a.review.prices, a.contract!.lines),
            }
          : null,
    });
    return { amendmentId };
  }

  // ---------------------------------------------------------------- apoio

  private async lock(tx: TenantTransactionClient, id: string): Promise<ImportRow> {
    await tx.$queryRaw`SELECT id FROM company_contract_imports WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.companyContractImport.findUnique({ where: { id }, select: IMPORT_SELECT });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  private async lockOpen(tx: TenantTransactionClient, id: string): Promise<ImportRow> {
    const row = await this.lock(tx, id);
    if (!isOpen(row.status)) throw new ProblemException('contract_import.closed');
    return row;
  }

  private async touch(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    id: string,
    data: Prisma.CompanyContractImportUncheckedUpdateInput,
  ): Promise<ContractImport> {
    const row = await tx.companyContractImport.update({
      where: { id },
      data: { ...data, version: { increment: 1 }, updatedBy: auth.user.id },
      select: IMPORT_SELECT,
    });
    return this.view(tx, auth, await this.assemble(tx, auth, row));
  }

  private async record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    entityId: string,
    action:
      | 'contract_import.file_added'
      | 'contract_import.file_replaced'
      | 'contract_import.updated'
      | 'contract_import.confirmed'
      | 'contract_import.discarded',
    changes: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      { ...actorOf(auth, client), action, entityType: 'contract_import', entityId, entityLabel: LABEL, changes },
      tx,
    );
  }
}

const companyValues = (row: ClientCompanyRow): Partial<Record<ImportFieldKey, string | null>> => ({
  cnpj: row.cnpj,
  corporateName: row.corporateName,
  tradeName: row.tradeName,
  stateRegistration: row.stateRegistration,
  municipalRegistration: row.municipalRegistration,
  billingEmail: row.billingEmail,
  contactName: row.contactName,
  contactEmail: row.contactEmail,
  contactPhone: row.contactPhone,
  ...addressOf(row),
});

const valuesOf = (review: Review): Partial<Record<ImportFieldKey, string | null>> =>
  Object.fromEntries(
    review.fields.map((f) => [
      f.key,
      f.value === null && importFieldInfo(f.key).type === 'boolean' ? 'false' : f.value,
    ]),
  );

/** As linhas que passam a valer, cada uma com o documento e a página de onde veio. */
function linesOf(rows: readonly ImportPriceRow[], current: readonly PriceLine[] = []): PriceLine[] {
  return rows.flatMap((row): PriceLine[] => {
    if (row.removed || !row.itemKind || !row.itemId || row.price === null) return [];
    const kept = row.source
      ? undefined
      : current.find((l) => l.itemKind === row.itemKind && l.itemId === row.itemId && l.unitId === row.unitId);
    return [
      {
        itemKind: row.itemKind,
        itemId: row.itemId,
        unitId: row.unitId,
        quantity: row.quantity,
        price: row.price,
        listPrice: row.listPrice,
        discountPercent: row.discountPercent,
        paymentMethod: row.paymentMethod,
        description: row.description,
        documentId: row.source?.documentId ?? kept?.documentId ?? null,
        documentPage: row.source?.page ?? kept?.documentPage ?? null,
      },
    ];
  });
}
