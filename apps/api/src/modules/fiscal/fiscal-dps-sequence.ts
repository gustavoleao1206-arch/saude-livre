import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/*
 * Numeração da DPS por CNPJ, ambiente e série (ADR-0049 §4.7). A sequência só avança (a guarda do banco recusa voltar)
 * e não reinicia na virada do ano; o número da DPS é do emissor e é separado do número oficial da NFS-e. Quem chama já
 * segura a trava `fiscal_settings:<CNPJ>` da transação, que serializa as reservas do CNPJ.
 */

export interface ReserveInput {
  readonly tenantId: string;
  readonly legalEntityId: string;
  readonly environment: 'homologation' | 'production';
  readonly series: string;
  /** O próximo número informado na configuração: a sequência nunca fica abaixo dele. */
  readonly floor: bigint;
  readonly now: Date;
}

/** Reserva o próximo número da série (cria a sequência na primeira vez) e devolve o número reservado. */
export async function reserveDpsNumber(tx: TenantTransactionClient, input: ReserveInput): Promise<bigint> {
  await tx.$executeRaw`
    INSERT INTO fiscal_dps_sequences (tenant_id, legal_entity_id, environment, series, next_number, created_at, updated_at)
    VALUES (${input.tenantId}::uuid, ${input.legalEntityId}::uuid, ${input.environment}, ${input.series},
            ${input.floor}, ${input.now}, ${input.now})
    ON CONFLICT (tenant_id, legal_entity_id, environment, series) DO NOTHING`;
  const [row] = await tx.$queryRaw<{ reserved: bigint }[]>`
    UPDATE fiscal_dps_sequences
       SET next_number = greatest(next_number, ${input.floor}) + 1, updated_at = ${input.now}
     WHERE legal_entity_id = ${input.legalEntityId}::uuid AND environment = ${input.environment}
       AND series = ${input.series}
    RETURNING next_number - 1 AS reserved`;
  if (!row) throw new Error('fiscal_dps_sequences: sequência não encontrada depois de criada');
  return BigInt(row.reserved);
}

/**
 * Ao gravar a configuração: o próximo número pedido para a série e o ambiente vira o piso da sequência (só sobe).
 * Devolve o próximo número que vale (o pedido ou o da sequência, se maior).
 */
export async function raiseDpsFloor(
  tx: TenantTransactionClient,
  input: Omit<ReserveInput, 'floor'> & { readonly requested: bigint },
): Promise<bigint> {
  const [row] = await tx.$queryRaw<{ next: bigint }[]>`
    INSERT INTO fiscal_dps_sequences AS q (tenant_id, legal_entity_id, environment, series, next_number, created_at, updated_at)
    VALUES (${input.tenantId}::uuid, ${input.legalEntityId}::uuid, ${input.environment}, ${input.series},
            ${input.requested}, ${input.now}, ${input.now})
    ON CONFLICT (tenant_id, legal_entity_id, environment, series)
      DO UPDATE SET next_number = greatest(q.next_number, EXCLUDED.next_number),
                    updated_at = CASE WHEN EXCLUDED.next_number > q.next_number THEN EXCLUDED.updated_at ELSE q.updated_at END
    RETURNING next_number AS next`;
  return BigInt(row!.next);
}

/** O próximo número da sequência (nulo: série ainda sem sequência neste ambiente). */
export async function dpsSequenceNext(
  tx: TenantTransactionClient,
  input: { legalEntityId: string; environment: string; series: string },
): Promise<bigint | null> {
  const row = await tx.fiscalDpsSequence.findFirst({
    where: { legalEntityId: input.legalEntityId, environment: input.environment, series: input.series },
    select: { nextNumber: true },
  });
  return row?.nextNumber ?? null;
}
