import { canonicalDpsSeries } from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/*
 * Numeração da DPS por CNPJ, ambiente e série (ADR-0049 §4.7). A configuração e o emissor já seguram a
 * trava fiscal_settings do CNPJ. A reserva também é atômica na própria linha da sequência.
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

/**
 * As linhas antigas são imutáveis na chave. Considere todas as grafias da série no ambiente solicitado.
 * Uma reserva legada sem ambiente conhecido protege o número nos dois ambientes até ser conciliada.
 */
export async function dpsSequenceNext(
  tx: TenantTransactionClient,
  input: Pick<ReserveInput, 'legalEntityId' | 'environment' | 'series' | 'floor'>,
): Promise<bigint> {
  const series = canonicalDpsSeries(input.series);
  const [row] = await tx.$queryRaw<{ next: bigint }[]>`
    SELECT greatest(
      ${input.floor},
      (SELECT max(next_number) FROM fiscal_dps_sequences
        WHERE legal_entity_id = ${input.legalEntityId}::uuid AND environment = ${input.environment}
          AND series::int = ${series}::int),
      (SELECT max(dps_number) + 1 FROM fiscal_documents
        WHERE legal_entity_id = ${input.legalEntityId}::uuid AND dps_id IS NOT NULL
          AND dps_environment IS NULL AND dps_series::int = ${series}::int)
    ) AS next`;
  return row!.next;
}

/** Sempre disputa a mesma linha, inclusive na primeira reserva simultânea de "1" e "00001". */
async function advance(tx: TenantTransactionClient, input: ReserveInput, step: 0n | 1n): Promise<bigint> {
  const series = canonicalDpsSeries(input.series);
  const floor = await dpsSequenceNext(tx, input);
  const [row] = await tx.$queryRaw<{ next: bigint }[]>`
    INSERT INTO fiscal_dps_sequences AS q (tenant_id, legal_entity_id, environment, series, next_number, created_at, updated_at)
    VALUES (${input.tenantId}::uuid, ${input.legalEntityId}::uuid, ${input.environment}, ${series},
            ${floor + step}, ${input.now}, ${input.now})
    ON CONFLICT (tenant_id, legal_entity_id, environment, series)
      DO UPDATE SET next_number = greatest(q.next_number, ${floor}) + ${step},
                    updated_at = CASE WHEN ${step} > 0 OR ${floor} > q.next_number THEN EXCLUDED.updated_at ELSE q.updated_at END
    RETURNING next_number AS next`;
  return row!.next;
}

export async function reserveDpsNumber(tx: TenantTransactionClient, input: ReserveInput): Promise<bigint> {
  return (await advance(tx, input, 1n)) - 1n;
}

export function raiseDpsFloor(
  tx: TenantTransactionClient,
  input: Omit<ReserveInput, 'floor'> & { readonly requested: bigint },
): Promise<bigint> {
  return advance(tx, { ...input, floor: input.requested }, 0n);
}
