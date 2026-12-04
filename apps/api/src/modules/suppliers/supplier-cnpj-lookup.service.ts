import { Inject, Injectable } from '@nestjs/common';
import { type ActiveStatus, SUPPLIER_CNPJ_LOOKUPS_PER_HOUR, type SupplierCnpjLookup } from '@sl/contracts';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { UsageService } from '../../core/usage/usage.service.js';
import {
  CNPJ_LOOKUP_PROVIDER,
  type CnpjCard,
  type CnpjLookupProvider,
  CnpjLookupUnavailableError,
  CnpjNotFoundError,
} from '../organization/cnpj-lookup.provider.js';

/**
 * `POST /suppliers/cnpj-lookup` (ADR-0037): o operador digita só o CNPJ e o cadastro do fornecedor vem preenchido.
 *
 * - Já cadastrado na rede (ativo ou não): volta o cadastro, sem consultar a Receita e sem contar no limite.
 * - Senão, a consulta do cartão CNPJ (ADR-0022, a mesma da pessoa jurídica) roda FORA da transação, com o limite de
 *   `SUPPLIER_CNPJ_LOOKUPS_PER_HOUR` por pessoa contado antes (a consulta é gratuita, mas a BrasilAPI limita o uso).
 * - Nada é gravado: o cadastro só acontece quando o operador confirma (`POST /suppliers`), auditado ali.
 * - Só dados da empresa: o quadro de sócios, o telefone e o e-mail do cartão nem são lidos pelo provedor.
 */
@Injectable()
export class SupplierCnpjLookupService {
  constructor(
    private readonly db: TenantDb,
    private readonly usage: UsageService,
    @Inject(CNPJ_LOOKUP_PROVIDER) private readonly cnpjLookup: CnpjLookupProvider,
  ) {}

  async lookup(auth: RequestAuth, cnpj: string): Promise<SupplierCnpjLookup> {
    const source = this.cnpjLookup.source;
    const existing = await this.db.run(async (tx) => {
      const row = await tx.supplier.findFirst({
        where: { cnpj },
        select: { id: true, corporateName: true, tradeName: true, status: true },
      });
      if (row || !source) return row;
      const check = await this.usage.consume(
        tx,
        { tenantId: auth.session.tenantId, userId: auth.user.id },
        'supplier_cnpj_lookup',
        [{ windowHours: 1, max: SUPPLIER_CNPJ_LOOKUPS_PER_HOUR }],
      );
      if (!check.allowed) {
        throw new ProblemException('supplier.cnpj_lookup_limit_reached', {
          retryAfterSeconds: check.retryAfterSeconds,
        });
      }
      return null;
    });
    if (existing) return { cnpj, existing: { ...existing, status: existing.status as ActiveStatus }, receita: null };
    if (!source) throw new ProblemException('legal_entity.receita_unavailable');
    let card: CnpjCard;
    try {
      card = await this.cnpjLookup.lookup(cnpj);
    } catch (error) {
      if (error instanceof CnpjNotFoundError) throw new ProblemException('legal_entity.receita_not_found');
      if (error instanceof CnpjLookupUnavailableError) throw new ProblemException('legal_entity.receita_unavailable');
      throw error;
    }
    return {
      cnpj,
      existing: null,
      receita: {
        corporateName: card.corporateName,
        tradeName: card.tradeName,
        status: card.status,
        city: card.city,
        uf: card.uf,
        source,
      },
    };
  }
}
