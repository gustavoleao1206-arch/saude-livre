import { createHash } from 'node:crypto';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/**
 * Frasco multidose aberto (ADR-0038). Funções de domínio chamadas DENTRO da transação de quem mexe no lote (a
 * aplicação, o estorno, a perda e a aprovação do inventário). A baixa trava a linha do saldo do lote antes delas: duas
 * aplicações do mesmo lote não abrem dois frascos ao mesmo tempo.
 */

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

/**
 * A dose aplicada sai do frasco aberto e não vencido do lote na unidade (o mais antigo); sem frasco, abre um. Só na
 * apresentação multidose (mais de uma dose por frasco, com a validade depois de aberto). Devolve o frasco usado.
 *
 * ADR-0068: vale a hora da aplicação (`at`), e não a do registro. Registrada depois, a dose sai do frasco que valia naquela
 * hora; o que abriu em seguida serve quando nenhum estava aberto (os registros chegam fora de ordem). Um frasco que já
 * estaria vencido não é aberto: a dose sai só do lote, e a conferência do estoque acerta o que sobrou dele.
 */
export async function useOpenVial(
  tx: TenantTransactionClient,
  args: { tenantId: string; unitId: string; lotId: string; productId: string; userId: string; now: Date; at?: Date },
): Promise<string | null> {
  const at = args.at ?? args.now;
  const product = await tx.vaccineProduct.findUniqueOrThrow({
    where: { id: args.productId },
    select: { dosesPerVial: true, openVialHours: true },
  });
  const perVial = product.dosesPerVial ?? 1;
  if (perVial <= 1 || product.openVialHours === null) return null;
  const expiresAt = new Date(at.getTime() + product.openVialHours * HOUR_MS);
  const [vial] = await tx.$queryRaw<{ id: string; doses_used: number; doses_per_vial: number }[]>`
    SELECT id, doses_used, doses_per_vial FROM stock_open_vials
     WHERE unit_id = ${args.unitId}::uuid AND lot_id = ${args.lotId}::uuid AND status = 'open'
       AND expires_at > ${at} AND opened_at < ${expiresAt}
     ORDER BY (opened_at <= ${at}) DESC, opened_at, id
     LIMIT 1
       FOR UPDATE`;
  if (vial) {
    const used = vial.doses_used + 1;
    await tx.stockOpenVial.update({
      where: { id: vial.id },
      data: { dosesUsed: used, status: used >= vial.doses_per_vial ? 'used_up' : 'open', version: { increment: 1 } },
    });
    return vial.id;
  }
  if (expiresAt <= args.now) return null;
  const created = await tx.stockOpenVial.create({
    data: {
      tenantId: args.tenantId,
      unitId: args.unitId,
      lotId: args.lotId,
      productId: args.productId,
      dosesPerVial: perVial,
      openVialHours: product.openVialHours,
      dosesUsed: 1,
      status: 'open',
      openedAt: at,
      openedBy: args.userId,
      expiresAt,
    },
    select: { id: true },
  });
  return created.id;
}

/**
 * O estorno sem descarte devolve a dose ao frasco, se ele ainda estiver aberto (ou com as doses usadas) e não tiver
 * vencido em `at`. O frasco vencido ou descartado não muda: a dose devolvida fica no saldo do lote, e a conferência acerta.
 */
export async function returnDoseToVial(tx: TenantTransactionClient, openVialId: string, at: Date): Promise<void> {
  const [vial] = await tx.$queryRaw<{ id: string; doses_used: number; status: string; expires_at: Date }[]>`
    SELECT id, doses_used, status, expires_at FROM stock_open_vials WHERE id = ${openVialId}::uuid FOR UPDATE`;
  if (!vial || vial.status === 'discarded' || vial.expires_at <= at || vial.doses_used <= 0) return;
  await tx.stockOpenVial.update({
    where: { id: vial.id },
    data: { dosesUsed: vial.doses_used - 1, status: 'open', version: { increment: 1 } },
  });
}

/**
 * ADR-0068: o registro de uma dose deste frasco foi corrigido. Com a hora certa (`correctedTo`), a dose continua nele se os
 * horários fecham; se ela foi a que abriu o frasco, a abertura e a validade passam a contar da hora certa. Sem a hora, ou
 * fora da validade, a dose não era deste frasco e sai da conta dele. O frasco de onde nenhuma dose saiu nunca foi aberto:
 * fecha sem perda, e as doses do lote continuam boas. O já baixado (perda ou inventário) não muda.
 *
 * Diz se a dose continua no frasco. Chamada depois da baixa, com a linha do saldo travada.
 */
export async function correctVialUse(
  tx: TenantTransactionClient,
  args: {
    openVialId: string;
    applicationId: string;
    appliedAt: Date;
    correctedTo: Date | null;
    userId: string;
    now: Date;
  },
): Promise<boolean> {
  const [vial] = await tx.$queryRaw<
    { id: string; doses_used: number; status: string; opened_at: Date; open_vial_hours: number }[]
  >`SELECT id, doses_used, status, opened_at, open_vial_hours FROM stock_open_vials
     WHERE id = ${args.openVialId}::uuid FOR UPDATE`;
  if (!vial || vial.status === 'discarded') return true;
  // Os outros usos do frasco. O registro substituído por uma correção não é um uso: vale o que o substituiu. O que entrou
  // com hora anterior à abertura chegou fora de ordem, e não foi ele que abriu o frasco (`useOpenVial`).
  const [others] = await tx.$queryRaw<{ first: Date | null; last: Date | null; opening: Date | null }[]>`
    SELECT min(a.applied_at) AS first, max(a.applied_at) AS last,
           min(a.applied_at) FILTER (WHERE a.applied_at >= ${new Date(vial.opened_at.getTime() - MINUTE_MS)}) AS opening
      FROM vaccine_applications a
     WHERE a.open_vial_id = ${vial.id}::uuid AND a.id <> ${args.applicationId}::uuid
       AND NOT EXISTS (SELECT 1 FROM vaccine_applications n
                        WHERE n.tenant_id = a.tenant_id AND n.rectifies_id = a.id)`;
  // A abertura guarda a hora do servidor, e a aplicação sem hora informada, a do banco: a diferença é de instantes.
  const opener = Math.abs(vial.opened_at.getTime() - args.appliedAt.getTime()) <= MINUTE_MS;
  const window = vial.open_vial_hours * HOUR_MS;
  const rest = opener ? (others!.opening ?? others!.first) : vial.opened_at;
  const reopened = (openedAt: Date) =>
    openedAt.getTime() === vial.opened_at.getTime()
      ? {}
      : { openedAt, expiresAt: new Date(openedAt.getTime() + window) };

  if (args.correctedTo) {
    const to = args.correctedTo.getTime();
    const opening = opener ? Math.min(rest?.getTime() ?? to, to) : vial.opened_at.getTime();
    const first = Math.min(others!.first?.getTime() ?? to, to);
    const last = Math.max(others!.last?.getTime() ?? to, to);
    if (last < opening + window && first + window > opening) {
      const data = reopened(new Date(opening));
      if (Object.keys(data).length) {
        await tx.stockOpenVial.update({ where: { id: vial.id }, data: { ...data, version: { increment: 1 } } });
      }
      return true;
    }
  }

  const used = Math.max(0, vial.doses_used - 1);
  await tx.stockOpenVial.update({
    where: { id: vial.id },
    data: used
      ? { dosesUsed: used, status: 'open', ...(rest ? reopened(rest) : {}), version: { increment: 1 } }
      : {
          dosesUsed: 0,
          status: 'discarded',
          closedAt: args.now,
          closedBy: args.userId,
          closeReason: 'not_opened',
          version: { increment: 1 },
        },
  });
  return false;
}

/**
 * O frasco que a perda vai fechar, travado antes do lançamento. Com `openVialId`, precisa ser um frasco aberto deste
 * lote nesta unidade. Sem ele, a perda pelo motivo "Frasco aberto vencido" fecha o vencido mais antigo do lote.
 */
export async function vialForLoss(
  tx: TenantTransactionClient,
  args: { unitId: string; lotId: string; openVialId: string | null; reason: string; now: Date },
): Promise<string | null> {
  if (args.openVialId) {
    const [vial] = await tx.$queryRaw<{ id: string; unit_id: string; lot_id: string; status: string }[]>`
      SELECT id, unit_id, lot_id, status FROM stock_open_vials WHERE id = ${args.openVialId}::uuid FOR UPDATE`;
    if (!vial || vial.unit_id !== args.unitId || vial.lot_id !== args.lotId || vial.status !== 'open') {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'openVialId', message: 'Escolha um frasco aberto deste lote' }],
      });
    }
    return vial.id;
  }
  if (args.reason !== 'opened_vial_expired') return null;
  const [vial] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM stock_open_vials
     WHERE unit_id = ${args.unitId}::uuid AND lot_id = ${args.lotId}::uuid AND status = 'open'
       AND expires_at <= ${args.now}
     ORDER BY expires_at, id
     LIMIT 1
       FOR UPDATE`;
  return vial?.id ?? null;
}

/** Fecha o frasco pela perda lançada (ou pelo pedido de perda, acima do limite). */
export async function closeVialByLoss(
  tx: TenantTransactionClient,
  args: { openVialId: string; movementId: string | null; requestId: string | null; userId: string; now: Date },
): Promise<void> {
  await tx.stockOpenVial.update({
    where: { id: args.openVialId },
    data: {
      status: 'discarded',
      closedAt: args.now,
      closedBy: args.userId,
      closeReason: 'loss',
      lossMovementId: args.movementId,
      lossRequestId: args.movementId ? null : args.requestId,
      version: { increment: 1 },
    },
  });
}

/** A aprovação do inventário fecha os frascos vencidos dos lotes contados: a contagem já acertou o físico. */
export async function closeExpiredVialsByInventory(
  tx: TenantTransactionClient,
  args: { unitId: string; lotIds: readonly string[]; inventoryId: string; userId: string; now: Date },
): Promise<number> {
  if (args.lotIds.length === 0) return 0;
  const result = await tx.stockOpenVial.updateMany({
    where: { unitId: args.unitId, lotId: { in: [...args.lotIds] }, status: 'open', expiresAt: { lte: args.now } },
    data: {
      status: 'discarded',
      closedAt: args.now,
      closedBy: args.userId,
      closeReason: 'inventory',
      inventoryId: args.inventoryId,
      version: { increment: 1 },
    },
  });
  return result.count;
}

/**
 * Identificador estável do aviso da unidade num dia (a conferência do dia, o inventário atrasado). O aviso não aponta
 * uma entidade; com o dia no identificador, o "visto" da central de avisos vale só para aquele dia.
 */
export function unitDayAlertId(kind: string, unitId: string, day: string): string {
  const hex = createHash('sha256').update(`${kind}:${unitId}:${day}`).digest('hex');
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
