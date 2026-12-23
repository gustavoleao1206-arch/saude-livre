import { Injectable } from '@nestjs/common';
import { type CompanyContract, type ImportFieldKey } from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { noChanges } from '../catalog/catalog.service.js';
import { CompanyContractsService, fieldError } from './company-contracts.service.js';
import { type PriceLine, priceChanges, priceTables, usableTables, writePriceTable } from './contract-prices.js';
import type { AmendmentRow, ContractRow, ContractState } from './contract-state.js';
import {
  type AmendmentChanges,
  amendmentDateProblem,
  AMENDABLE_KEYS,
  contractColumns,
  type ContractValues,
  servedUnits,
  type StoredTermChange,
  TERM_KEYS,
} from './contract-values.js';

const column = (value: string): Date => new Date(`${value}T00:00:00Z`);

/** O aditivo como a importação o entrega: só os termos que mudam e a tabela inteira que passa a valer. */
export interface NewAmendment {
  readonly importId: string;
  readonly externalNumber: string | null;
  readonly signedOn: string | null;
  readonly effectiveOn: string;
  readonly values: ContractValues;
  /** Nulo: o aditivo não mexe nos preços. */
  readonly table: {
    readonly validFrom: string;
    readonly validTo: string | null;
    readonly before: readonly PriceLine[];
    readonly lines: readonly PriceLine[];
  } | null;
}

/**
 * Aditivos (ADR-0067). O lançamento guarda o antes e o depois; nada vale até outra pessoa aprovar. A aprovação grava os
 * termos, as unidades e a tabela nova numa transação; a tabela e as vendas anteriores ficam como estavam.
 */
@Injectable()
export class ContractAmendmentsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly contracts: CompanyContractsService,
  ) {}

  /** Lança o aditivo na transação de quem chama, com o contrato já travado. */
  async createIn(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    row: ContractRow,
    input: NewAmendment,
  ): Promise<string> {
    if (row.status !== 'active') throw new ProblemException('contract.invalid_transition');
    const state = (await this.contracts.states(tx, auth, [row])).get(row.id)!;
    if (state.amendments.some((a) => a.status === 'pending')) throw new ProblemException('contract.amendment_pending');
    const tables = (await priceTables(tx, [row])).get(row.id) ?? [];
    const problem = amendmentDateProblem(
      { effectiveOn: input.effectiveOn, tableFrom: input.table?.validFrom ?? null },
      state.latest.startsOn!,
      state.amendments,
      usableTables(tables, row.status),
    );
    if (problem) throw fieldError(problem.key, problem.message);
    const terms = AMENDABLE_KEYS.flatMap((key): StoredTermChange[] => {
      const after = input.values[key];
      const before = state.latest[key] ?? null;
      return after === undefined || after === before ? [] : [{ key, before, after }];
    });
    const next: ContractValues = { ...state.latest, ...Object.fromEntries(terms.map((t) => [t.key, t.after])) };
    const changed = (key: ImportFieldKey) => terms.some((t) => t.key === key);
    await this.contracts.assertTerms(tx, auth, next, changed);
    const units = servedUnits(row.unitId, (next.unitIds ?? '').split(',').filter(Boolean));
    const lines = input.table ? await this.contracts.checkedLines(tx, input.table.lines, units, 'prices') : [];
    const prices = input.table ? priceChanges(input.table.before, lines) : { changes: [], kept: 0 };
    if (input.table && lines.length === 0)
      throw fieldError('prices', 'O contrato precisa de ao menos um preço. Encerre o contrato se ele acabou');
    if (terms.length === 0 && prices.changes.length === 0) throw noChanges();
    const stored: AmendmentChanges = { terms, prices: prices.changes, keptPrices: prices.kept };
    const sequence = (state.amendments[0]?.sequence ?? 0) + 1;
    let id: string;
    try {
      ({ id } = await tx.companyContractAmendment.create({
        data: {
          tenantId: auth.session.tenantId,
          contractId: row.id,
          sequence,
          externalNumber: input.externalNumber,
          signedOn: input.signedOn ? column(input.signedOn) : null,
          effectiveOn: column(input.effectiveOn),
          changes: stored as unknown as Prisma.InputJsonValue,
          importId: input.importId,
          createdBy: auth.user.id,
        },
        select: { id: true },
      }));
    } catch (error) {
      if (isUniqueViolation(error)) throw new ProblemException('contract.amendment_pending');
      throw error;
    }
    if (input.table && prices.changes.length > 0) {
      const last = await tx.companyContractPriceTable.aggregate({
        where: { contractId: row.id },
        _max: { sequence: true },
      });
      await writePriceTable(
        tx,
        {
          tenantId: auth.session.tenantId,
          userId: auth.user.id,
          contractId: row.id,
          sequence: (last._max.sequence ?? 0) + 1,
          validFrom: input.table.validFrom,
          validTo: input.table.validTo,
          origin: 'amendment',
          amendmentId: id,
        },
        lines,
      );
    }
    const count = (change: string) => prices.changes.filter((c) => c.change === change).length;
    await this.record(tx, auth, client, row, id, 'contract_amendment.created', {
      sequence,
      effectiveOn: input.effectiveOn,
      fields: terms.map((t) => t.key),
      added: count('added'),
      changed: count('changed'),
      removed: count('removed'),
      kept: prices.kept,
    });
    return id;
  }

  async approve(
    auth: RequestAuth,
    client: ClientInfo,
    contractId: string,
    amendmentId: string,
    version: number,
  ): Promise<CompanyContract> {
    return this.db.run(async (tx) => {
      const { row, state, amendment } = await this.pending(tx, auth, contractId, amendmentId, version);
      if (amendment.createdBy === auth.user.id) throw new ProblemException('contract.self_approval');
      if (row.status !== 'active') throw new ProblemException('contract.invalid_transition');
      const values: ContractValues = Object.fromEntries(amendment.changes.terms.map((t) => [t.key, t.after]));
      // A pessoa ou a unidade pode ter sido desativada entre o lançamento e a aprovação.
      await this.contracts.assertTerms(tx, auth, { ...state.latest, ...values }, (key) => key in values);
      const approved = { approvedBy: auth.user.id, approvedAt: new Date() };
      // O gatilho troca a hora pela da transação: é ela que abre os termos do contrato ativo.
      await tx.companyContractAmendment.update({
        where: { id: amendmentId },
        data: { status: 'approved', ...approved },
      });
      const next = await this.contracts.write(tx, contractId, {
        ...contractColumns(values),
        version: { increment: 1 },
        updatedBy: auth.user.id,
      });
      if (TERM_KEYS.some((key) => key in values)) await this.contracts.writeTerms(tx, auth, contractId, values);
      if (values.unitIds) {
        const later = amendment.effectiveOn > this.contracts.today(auth, row.unitId);
        const units = servedUnits(row.unitId, values.unitIds.split(','));
        await this.contracts.writeUnits(tx, auth, contractId, units.slice(1), later);
      }
      await tx.companyContractPriceTable.updateMany({
        where: { contractId, amendmentId },
        data: { status: 'approved', ...approved },
      });
      await this.record(tx, auth, client, next, amendmentId, 'contract_amendment.approved', {
        sequence: amendment.sequence,
        effectiveOn: amendment.effectiveOn,
      });
      return this.contracts.detail(tx, auth, next);
    });
  }

  async reject(
    auth: RequestAuth,
    client: ClientInfo,
    contractId: string,
    amendmentId: string,
    version: number,
    reason: string,
  ): Promise<CompanyContract> {
    return this.db.run(async (tx) => {
      const { row, amendment } = await this.pending(tx, auth, contractId, amendmentId, version);
      await tx.companyContractAmendment.update({
        where: { id: amendmentId },
        data: { status: 'rejected', rejectedAt: new Date(), rejectedBy: auth.user.id, rejectReason: reason },
      });
      await this.record(tx, auth, client, row, amendmentId, 'contract_amendment.rejected', {
        sequence: amendment.sequence,
        reason,
      });
      return this.contracts.detail(tx, auth, row);
    });
  }

  private async pending(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    contractId: string,
    amendmentId: string,
    version: number,
  ): Promise<{ row: ContractRow; state: ContractState; amendment: AmendmentRow }> {
    const row = await this.contracts.lock(tx, contractId);
    const state = (await this.contracts.states(tx, auth, [row])).get(contractId)!;
    const amendment = state.amendments.find((a) => a.id === amendmentId);
    if (!amendment) throw new ProblemException('resource.not_found');
    assertVersion(row, version);
    if (amendment.status !== 'pending') throw new ProblemException('contract.invalid_transition');
    return { row, state, amendment };
  }

  private async record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    row: ContractRow,
    entityId: string,
    action: 'contract_amendment.created' | 'contract_amendment.approved' | 'contract_amendment.rejected',
    changes: Record<string, unknown>,
  ): Promise<void> {
    const company = await tx.clientCompany.findUniqueOrThrow({
      where: { id: row.companyId },
      select: { cnpj: true },
    });
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: row.unitId,
        unitName: null,
        action,
        entityType: 'contract_amendment',
        entityId,
        entityLabel: this.contracts.label(row, company.cnpj),
        changes,
      },
      tx,
    );
  }
}
