import { Injectable } from '@nestjs/common';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { SaleAdjustmentsService } from './sale-adjustments.service.js';
import { type SaleRequestApproveInput, SalesService } from './sales.service.js';

/**
 * Aprovação dos pedidos da venda pelo tipo: desconto (`SalesService`); correção de pagamento e
 * cancelamento com devolução (`SaleAdjustmentsService`).
 */
@Injectable()
export class SaleRequestsDispatcher {
  constructor(
    private readonly sales: SalesService,
    private readonly adjustments: SaleAdjustmentsService,
  ) {}

  async approve(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: SaleRequestApproveInput,
  ): Promise<void> {
    const request = await tx.saleRequest.findUnique({ where: { id }, select: { kind: true } });
    if (!request) throw new ProblemException('resource.not_found');
    if (request.kind === 'discount') return this.sales.approveDiscount(tx, auth, client, id, input);
    return this.adjustments.approve(tx, auth, client, id, input);
  }
}
