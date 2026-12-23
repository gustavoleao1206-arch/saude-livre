import { OFFICIAL_RECORD_REVIEW_CODES } from '@sl/contracts';
import type { PiiCipher } from '../../../core/crypto/pii.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';

/**
 * O envio ao DataSUS quando o registro de uma dose é corrigido (ADR-0068). A fila é a mesma e a regra é a do estorno
 * seguido de um novo registro: o que ainda não saiu não sai mais; o que já saiu ganha o pedido de cancelamento, que
 * espera a decisão de uma pessoa; e o registro certo entra na fila uma vez, parado enquanto a RNDS puder ter o anterior.
 * Nada é transmitido aqui.
 *
 * O dono da fila é o envio ao DataSUS (ADR-0066). Quando a regra do estorno mudar lá, muda aqui também.
 */
export async function requeueRectified(
  tx: TenantTransactionClient,
  pii: PiiCipher,
  input: { tenantId: string; unitId: string; patientId: string; fromId: string; toId: string; now: Date },
): Promise<void> {
  const sends = await tx.$queryRaw<
    {
      id: string;
      kind: string;
      status: string;
      last_error_code: string | null;
      decision: string | null;
      context_sealed: Uint8Array | null;
      deadline_hours: number;
    }[]
  >`
    SELECT id, kind, status, last_error_code, decision, context_sealed, deadline_hours FROM rnds_outbox
     WHERE application_id = ${input.fromId}::uuid ORDER BY id FOR UPDATE`;
  const register = sends.find((o) => o.kind === 'register');
  // A registrada por outra via não tem o que excluir por aqui, mas o registro certo nasce parado (`previous_record`), como
  // no estorno: o outro sistema ficou com o dado errado, e uma pessoa decide.
  if (!register) return;
  const unsent = (o: (typeof sends)[number]) =>
    ['pending', 'error'].includes(o.status) && !OFFICIAL_RECORD_REVIEW_CODES.includes(o.last_error_code ?? '');
  for (const o of sends.filter((s) => s.kind !== 'cancel' && unsent(s))) {
    await tx.rndsOutbox.update({ where: { id: o.id }, data: { status: 'skipped', updatedAt: input.now } });
  }
  if (!unsent(register) && register.status !== 'skipped') {
    await tx.rndsOutbox.create({
      data: { tenantId: input.tenantId, applicationId: input.fromId, unitId: input.unitId, kind: 'cancel' },
    });
  }
  // O contexto (condição e grupo) é da dose: vai com o número do registro novo, porque a abertura confere os dois. Vale o
  // da retificação oficial, quando houve uma: é a resposta que uma pessoa já corrigiu (a mesma ordem do `ria-assembler`).
  // Recusada e abandonada (`keep`), vale a que a RNDS aceitou: a recusada pararia o registro novo sem conserto na tela.
  const owner = { tenantId: input.tenantId, patientId: input.patientId };
  const sealed =
    sends.find((o) => o.kind === 'replace' && o.decision !== 'keep')?.context_sealed ?? register.context_sealed;
  const context = sealed
    ? {
        ...(JSON.parse(pii.openNote(owner, 'application_note', sealed)) as Record<string, unknown>),
        applicationId: input.toId,
      }
    : null;
  await tx.rndsOutbox.create({
    data: {
      tenantId: input.tenantId,
      applicationId: input.toId,
      unitId: input.unitId,
      kind: 'register',
      deadlineHours: register.deadline_hours,
      contextSealed: context ? pii.sealNote(owner, 'application_note', JSON.stringify(context)) : null,
    },
  });
}
