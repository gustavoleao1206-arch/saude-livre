import { Injectable } from '@nestjs/common';
import {
  type AuditAction,
  AUDIT_ACTION_LABELS,
  type CompaniesSummary,
  type CompanyContract,
  type CompanyHistory,
  contractAlert,
  type ContractAlertKind,
  type ContractDocument,
  type ContractDocumentKind,
  type ContractDocumentList,
  type ContractDocumentProblem,
  type ContractDocumentStatus,
  type ContractResponsibleList,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { CompanyContractsService } from './company-contracts.service.js';
import { companyLabel } from './company-label.js';
import { CONTRACT_SELECT, deadlineInput } from './contract-state.js';

/** Tudo do documento, menos o arquivo e a leitura: o PDF só sai do banco no download e na fila. */
export const DOCUMENT_SELECT = {
  id: true,
  importId: true,
  contractId: true,
  amendmentId: true,
  kind: true,
  main: true,
  fileName: true,
  sizeBytes: true,
  status: true,
  pages: true,
  pagesRead: true,
  pagesFromImage: true,
  problem: true,
  createdAt: true,
  createdBy: true,
} as const satisfies Prisma.CompanyContractDocumentSelect;
export type DocumentRow = Prisma.CompanyContractDocumentGetPayload<{ select: typeof DOCUMENT_SELECT }>;

export const documentView = (row: DocumentRow, userName: ReadonlyMap<string, string>): ContractDocument => ({
  id: row.id,
  kind: row.kind as ContractDocumentKind,
  fileName: row.fileName,
  sizeBytes: row.sizeBytes,
  status: row.status as ContractDocumentStatus,
  pages: row.pages,
  pagesRead: row.pagesRead,
  pagesFromImage: row.pagesFromImage,
  problem: row.problem as ContractDocumentProblem | null,
  amendmentId: row.amendmentId,
  uploaded: { at: row.createdAt.toISOString(), userId: row.createdBy, name: userName.get(row.createdBy) ?? '' },
});

export async function userNames(
  tx: TenantTransactionClient,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const users = await tx.user.findMany({
    where: { id: { in: [...new Set(ids.filter((id): id is string => id !== null))] } },
    select: { id: true, name: true },
  });
  return new Map(users.map((u) => [u.id, u.name]));
}

/** O que entra no histórico: o que mudou. Quem só abriu fica na auditoria. */
const HISTORY_ACTIONS: readonly AuditAction[] = [
  'client_company.created',
  'client_company.updated',
  'client_company.deactivated',
  'client_company.reactivated',
  'company_contract.created',
  'company_contract.updated',
  'company_contract.activated',
  'company_contract.ended',
  'company_contract.cancelled',
  'company_contract.withholding_updated',
  'company_contract.responsible_changed',
  'contract_amendment.created',
  'contract_amendment.approved',
  'contract_amendment.rejected',
  'contract_import.confirmed',
];
const HISTORY_LIMIT = 100;

export interface ContractAlertRow {
  readonly contractId: string;
  readonly kind: ContractAlertKind;
  readonly severity: 'warning' | 'critical';
  readonly at: string;
  readonly unitId: string;
  readonly message: string;
}

export const canManage = (auth: RequestAuth): boolean => networkPermissions(auth.grants).includes('companies.manage');

/** (ADR-0067) Os números do topo, o histórico, os documentos guardados, o responsável e os avisos dos contratos. */
@Injectable()
export class CompanyRecordsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly contracts: CompanyContractsService,
  ) {}

  async summary(auth: RequestAuth, unitId?: string): Promise<CompaniesSummary> {
    const today = this.contracts.today(auth, unitId);
    return this.db.run(async (tx) => {
      const scope: Prisma.CompanyContractWhereInput[] = [await this.contracts.visibleTo(tx, auth)];
      if (unitId) scope.push(await this.contracts.servedBy(tx, auth, [unitId]));
      const count = (filter: 'in_force' | 'expiring') =>
        tx.companyContract.count({ where: { AND: [...scope, this.contracts.validityWhere(filter, today)] } });
      const inUnit = unitId
        ? await tx.companyContract.findMany({
            where: { AND: [...scope, { status: { in: ['draft', 'active'] } }] },
            select: { companyId: true },
          })
        : null;
      const [activeCompanies, contractsInForce, contractsExpiring, importsToReview] = await Promise.all([
        tx.clientCompany.count({
          where: { status: 'active', ...(inUnit ? { id: { in: inUnit.map((k) => k.companyId) } } : {}) },
        }),
        count('in_force'),
        count('expiring'),
        canManage(auth)
          ? tx.companyContractImport.count({ where: { status: { in: ['reading', 'review'] } } })
          : Promise.resolve(null),
      ]);
      return { activeCompanies, contractsInForce, contractsExpiring, importsToReview };
    });
  }

  // ---------------------------------------------------------------- histórico

  async contractHistory(auth: RequestAuth, id: string): Promise<CompanyHistory> {
    return this.db.run(async (tx) => {
      const row = await this.contracts.readRow(tx, auth, id);
      return this.history(tx, [row], null);
    });
  }

  async companyHistory(auth: RequestAuth, id: string): Promise<CompanyHistory> {
    return this.db.run(async (tx) => {
      const company = await tx.clientCompany.findUnique({ where: { id }, select: { id: true } });
      if (!company) throw new ProblemException('resource.not_found');
      const rows = await tx.companyContract.findMany({
        where: { AND: [{ companyId: id }, await this.contracts.visibleTo(tx, auth)] },
        select: { id: true, number: true },
      });
      return this.history(tx, rows, id);
    });
  }

  private async history(
    tx: TenantTransactionClient,
    contracts: readonly { id: string; number: number }[],
    companyId: string | null,
  ): Promise<CompanyHistory> {
    const where = { contractId: { in: contracts.map((c) => c.id) } };
    const [amendments, imports] = await Promise.all([
      tx.companyContractAmendment.findMany({ where, select: { id: true, contractId: true } }),
      tx.companyContractImport.findMany({ where, select: { id: true, contractId: true } }),
    ]);
    const number = new Map(contracts.map((c) => [c.id, c.number]));
    const contractOf = new Map<string, string>([
      ...contracts.map((c) => [c.id, c.id] as const),
      ...amendments.map((a) => [a.id, a.contractId] as const),
      ...imports.map((i) => [i.id, i.contractId!] as const),
    ]);
    const events = await tx.auditEvent.findMany({
      where: {
        entityType: { in: ['client_company', 'company_contract', 'contract_amendment', 'contract_import'] },
        entityId: { in: [...contractOf.keys(), ...(companyId ? [companyId] : [])] },
        action: { in: [...HISTORY_ACTIONS] },
        outcome: 'success',
      },
      orderBy: { id: 'desc' },
      take: HISTORY_LIMIT,
      select: { id: true, occurredAt: true, action: true, entityId: true, actorUserId: true },
    });
    const names = await userNames(
      tx,
      events.map((e) => e.actorUserId),
    );
    return {
      items: events.map((e) => ({
        id: e.id,
        at: e.occurredAt.toISOString(),
        action: AUDIT_ACTION_LABELS[e.action as AuditAction],
        contractNumber: number.get(contractOf.get(e.entityId ?? '') ?? '') ?? null,
        userName: e.actorUserId ? (names.get(e.actorUserId) ?? null) : null,
      })),
    };
  }

  // ---------------------------------------------------------------- documentos

  async contractDocuments(auth: RequestAuth, id: string): Promise<ContractDocumentList> {
    return this.db.run(async (tx) => this.documents(tx, auth, [await this.contracts.readRow(tx, auth, id)]));
  }

  async companyDocuments(auth: RequestAuth, id: string): Promise<ContractDocumentList> {
    return this.db.run(async (tx) => {
      const company = await tx.clientCompany.findUnique({ where: { id }, select: { id: true } });
      if (!company) throw new ProblemException('resource.not_found');
      const rows = await tx.companyContract.findMany({
        where: { AND: [{ companyId: id }, await this.contracts.visibleTo(tx, auth)] },
        select: { id: true, number: true },
      });
      return this.documents(tx, auth, rows);
    });
  }

  private async documents(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    contracts: readonly { id: string; number: number }[],
  ): Promise<ContractDocumentList> {
    const number = new Map(contracts.map((c) => [c.id, c.number]));
    const rows = await tx.companyContractDocument.findMany({
      where: { contractId: { in: [...number.keys()] }, removedAt: null },
      orderBy: { id: 'desc' },
      select: DOCUMENT_SELECT,
    });
    const names = await userNames(
      tx,
      rows.map((r) => r.createdBy),
    );
    return {
      items: rows.map((r) => ({
        document: documentView(r, names),
        contractId: r.contractId!,
        contractNumber: number.get(r.contractId!)!,
        importId: r.importId,
      })),
      canOpen: canManage(auth),
    };
  }

  /** O PDF original, só para quem gere as empresas; cada abertura fica na auditoria. */
  async download(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
  ): Promise<{ data: Uint8Array; fileName: string; sha256: string }> {
    return this.db.run(async (tx) => {
      const row = await tx.companyContractDocument.findUnique({
        where: { id },
        select: { ...DOCUMENT_SELECT, data: true, sha256: true, removedAt: true },
      });
      if (!row || row.removedAt) throw new ProblemException('resource.not_found');
      const contract = row.contractId
        ? await tx.companyContract.findUnique({
            where: { id: row.contractId },
            select: { id: true, number: true, unitId: true, companyId: true },
          })
        : null;
      const company = contract
        ? await tx.clientCompany.findUnique({ where: { id: contract.companyId }, select: { cnpj: true } })
        : null;
      await this.audit.record(
        {
          ...actorOf(auth, client),
          ...(contract ? { unitId: contract.unitId, unitName: null } : {}),
          action: 'company_contract.document_viewed',
          entityType: contract ? 'company_contract' : 'contract_import',
          entityId: contract?.id ?? row.importId,
          entityLabel:
            contract && company ? this.contracts.label(contract, company.cnpj) : 'Importação de contrato em PDF',
          changes: { documentId: row.id, kind: row.kind },
        },
        tx,
      );
      return { data: row.data, fileName: row.fileName, sha256: row.sha256 };
    });
  }

  // ---------------------------------------------------------------- responsável e avisos

  /** Quem pode receber os avisos de um contrato. */
  async responsibles(): Promise<ContractResponsibleList> {
    return this.db.run(async (tx) => {
      const users = await tx.user.findMany({
        where: {
          status: 'active',
          memberships: { some: { role: { permissions: { some: { permissionCode: 'companies.read' } } } } },
        },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      });
      return { items: users.map((u) => ({ userId: u.id, name: u.name })) };
    });
  }

  async setResponsible(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    userId: string | null,
  ): Promise<CompanyContract> {
    return this.db.run(async (tx) => {
      const row = await this.contracts.lock(tx, id);
      const state = (await this.contracts.states(tx, auth, [row])).get(id)!;
      const before = state.latest.responsibleUserId ?? null;
      if (before !== userId) {
        await this.contracts.assertTerms(tx, auth, { responsibleUserId: userId }, () => true);
        await this.contracts.writeTerms(tx, auth, id, { responsibleUserId: userId });
        const company = await tx.clientCompany.findUniqueOrThrow({
          where: { id: row.companyId },
          select: { cnpj: true },
        });
        await this.audit.record(
          {
            ...actorOf(auth, client),
            unitId: row.unitId,
            unitName: null,
            action: 'company_contract.responsible_changed',
            entityType: 'company_contract',
            entityId: id,
            entityLabel: `Contrato nº ${row.number} · ${companyLabel(company.cnpj)}`,
            changes: { before, after: userId },
          },
          tx,
        );
      }
      return this.contracts.detail(tx, auth, row);
    });
  }

  /**
   * Os avisos dos contratos que atendem a unidade: para o responsável escolhido; sem ninguém escolhido, para quem gere
   * as empresas. Só avisa: nada renova nem encerra sozinho.
   */
  async alerts(auth: RequestAuth, unitId: string): Promise<ContractAlertRow[]> {
    const manages = canManage(auth);
    return this.db.run(async (tx) => {
      const rows = await tx.companyContract.findMany({
        where: {
          AND: [
            await this.contracts.visibleTo(tx, auth),
            await this.contracts.servedBy(tx, auth, [unitId]),
            { status: 'active' },
          ],
        },
        select: CONTRACT_SELECT,
      });
      const states = await this.contracts.states(tx, auth, rows);
      const companies = await tx.clientCompany.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.companyId))] } },
        select: { id: true, corporateName: true, tradeName: true },
      });
      const name = new Map(companies.map((c) => [c.id, c.tradeName ?? c.corporateName]));
      const responsibles = [...states.values()].map((s) => s.values.responsibleUserId ?? null);
      const active = await tx.user.findMany({
        where: { id: { in: responsibles.filter((id): id is string => id !== null) }, status: 'active' },
        select: { id: true },
      });
      return [...states.values()].flatMap((state): ContractAlertRow[] => {
        const responsible = state.values.responsibleUserId ?? null;
        // O responsável que saiu não pode levar o aviso junto.
        const mine =
          responsible !== null && active.some((u) => u.id === responsible) ? responsible === auth.user.id : manages;
        const alert = mine ? contractAlert(deadlineInput(state), this.contracts.today(auth, state.row.unitId)) : null;
        if (!alert) return [];
        return [
          {
            contractId: state.row.id,
            kind: `contract_${alert.kind}`,
            severity: alert.severity,
            at: alert.at,
            unitId: state.row.unitId,
            message: `${name.get(state.row.companyId) ?? 'Empresa'}, contrato nº ${state.row.number}: ${alert.message}`,
          },
        ];
      });
    });
  }
}
