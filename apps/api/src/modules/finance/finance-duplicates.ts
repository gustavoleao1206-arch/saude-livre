import { moneyToCents, sameDocumentNumber } from '@sl/contracts';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { sql } from '../../core/tenancy/sql.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { plainSql, plainText } from './plain-text.js';

interface Payee {
  readonly legalEntityId: string;
  readonly supplierId?: string | null | undefined;
  readonly counterpartyName: string;
}
interface Found {
  readonly id: string;
  readonly unitId: string;
  readonly groupId: string | null;
  readonly documentNumber: string | null;
  readonly dueOn: Date | null;
  readonly status: string;
  readonly amount: string;
  readonly total: string;
}

/**
 * As contas a pagar do mesmo CNPJ comprador e do mesmo fornecedor. O fornecedor é o do cadastro (e outro cadastro com o mesmo
 * CNPJ) ou, no lançamento por escrito, o mesmo nome sem acento nem maiúscula. Só as que valem, pagas ou não.
 */
async function samePayee(tx: TenantTransactionClient, payee: Payee, only: 'document' | 'no_due'): Promise<Found[]> {
  const name = plainText(payee.counterpartyName);
  return tx.$queryRaw<Found[]>`
    SELECT t.id::text, t.unit_id::text AS "unitId", t.group_id::text AS "groupId", t.document_number AS "documentNumber",
           t.due_on AS "dueOn", t.status, t.amount::text AS amount,
           (SELECT sum(x.amount) FROM finance_titles x WHERE x.status <> 'cancelled'
               AND (x.id = t.id OR x.group_id = t.group_id))::text AS total
      FROM finance_titles t
     WHERE t.direction = 'payable' AND t.legal_entity_id = ${payee.legalEntityId}::uuid AND t.status <> 'cancelled'
       AND (${only === 'document'} AND t.document_number IS NOT NULL
            OR ${only === 'no_due'} AND t.due_on IS NULL AND t.status IN ('to_review', 'open', 'approved'))
       AND (${plainSql(sql`t.counterparty_name`)} = ${name}
            OR t.supplier_id IN (SELECT o.id FROM suppliers s JOIN suppliers o ON o.id = s.id OR o.cnpj = s.cnpj
                                  WHERE s.id = ${payee.supplierId ?? null}::uuid))
     ORDER BY t.id DESC LIMIT 500`;
}

/** As contas com o mesmo número de documento do mesmo fornecedor, da mais recente para a mais antiga. */
export async function sameDocument(
  tx: TenantTransactionClient,
  payee: Payee,
  documentNumber: string,
): Promise<Found[]> {
  return (await samePayee(tx, payee, 'document')).filter((r) => sameDocumentNumber(r.documentNumber, documentNumber));
}

/**
 * (ADR-0071) Uma compra é uma conta só: antes de lançar outra, procura a que já existe. Conta com o mesmo número do mesmo
 * fornecedor, em qualquer situação, ou, sem número, com o mesmo valor e ainda sem vencimento (a nota que chegou sem boleto, ou
 * o saldo dela que ainda espera boleto).
 * Achar não prova: a pessoa abre a que existe ou confirma que é outra compra.
 */
export async function assertNotDuplicated(
  tx: TenantTransactionClient,
  tenantId: string,
  readableUnits: readonly string[],
  input: Payee & { readonly documentNumber: string | null; readonly amount: string },
): Promise<void> {
  // Dois envios da mesma compra ao mesmo tempo: o segundo espera e encontra a conta do primeiro.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sl:purchase:${tenantId}:${input.legalEntityId}:${plainText(input.counterpartyName)}`}, 0))`;
  const byNumber = input.documentNumber ? await sameDocument(tx, input, input.documentNumber) : [];
  const byAmount = input.documentNumber
    ? []
    : (await samePayee(tx, input, 'no_due')).filter((r) =>
        [r.total, r.amount].some((v) => moneyToCents(v) === moneyToCents(input.amount)),
      );
  const found = byNumber[0] ?? byAmount[0];
  if (!found) return;
  // A conta de uma unidade que a pessoa não lê: avisa, sem dizer qual é.
  const visible = readableUnits.includes(found.unitId);
  throw new ProblemException('finance.possible_duplicate', {
    detail: !visible
      ? 'Outra unidade deste CNPJ já lançou uma conta parecida. Fale com quem cuida do Financeiro dela.'
      : byNumber.length > 0
        ? 'Já existe uma conta deste fornecedor com este número. Se chegou o boleto dela, vincule o boleto à conta.'
        : 'Já existe uma conta deste fornecedor com este valor, ainda sem vencimento. Se chegou o boleto dela, vincule o boleto à conta.',
    ...(visible ? { existingId: found.id } : {}),
  });
}
