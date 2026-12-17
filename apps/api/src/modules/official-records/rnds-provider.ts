import { createHash } from 'node:crypto';
import type { OfficialRecordEnvironment } from '@sl/contracts';

export const RNDS_PROVIDER = Symbol('RNDS_PROVIDER');

/**
 * O que o transmissor recebe para registrar uma aplicação (Registro de Imunobiológico Administrado, ADR-0013). Sem nome
 * nem CPF: o transmissor real monta o recurso FHIR lendo o cadastro cifrado, com o certificado do estabelecimento.
 */
export interface RndsSubmission {
  /** A rede do envio (o transmissor real lê a aplicação nela). */
  readonly tenantId: string;
  readonly outboxId: string;
  readonly kind: 'register' | 'cancel';
  readonly applicationId: string;
  readonly lotNumber: string;
  /** Tentativa em curso (1 na primeira). */
  readonly attempt: number;
  /** Uma resposta ambígua deve produzir apenas consultas, nunca outro POST. */
  readonly reconcileOnly?: boolean;
  /** Identificador do registro, para o cancelamento. */
  readonly registeredId: string | null;
}

export type RndsResult =
  | { readonly ok: true; readonly environment: OfficialRecordEnvironment; readonly externalId: string }
  | { readonly ok: false; readonly retryable: boolean; readonly code: string; readonly message: string };

/** Transmissor por adaptador, como o emissor de NFS-e (ADR-0015). */
export interface RndsProvider {
  readonly name: 'simulated' | 'disabled' | 'fhir';
  readonly environment?: OfficialRecordEnvironment;
  submit(input: RndsSubmission): Promise<RndsResult>;
}

/** Lote cujo primeiro envio o simulado recusa, para testar o erro e o reprocessar. */
export const SIMULATED_RNDS_FAILING_LOT_PREFIX = 'RNDSFALHA';

/**
 * Simulado (fora de produção): confirma na hora com o identificador fictício `SIM-RNDS-…`, sem valor oficial. Recusa
 * a primeira tentativa de um lote que começa com `RNDSFALHA` (como o SI-PNI recusa um lote não cadastrado); a partir
 * da segunda, confirma, como depois de o lote ser acertado.
 */
export class SimulatedRndsProvider implements RndsProvider {
  readonly name = 'simulated' as const;
  readonly environment = 'simulated' as const;

  submit(input: RndsSubmission): Promise<RndsResult> {
    if (
      input.kind === 'register' &&
      input.attempt === 1 &&
      input.lotNumber.toUpperCase().startsWith(SIMULATED_RNDS_FAILING_LOT_PREFIX)
    ) {
      return Promise.resolve({
        ok: false,
        retryable: false,
        code: 'SIM-LOTE',
        message: 'Lote não localizado no SI-PNI (simulação). Confira o lote e reprocesse o envio.',
      });
    }
    const digits = createHash('sha256').update(`${input.kind}:${input.applicationId}`).digest('hex').slice(0, 24);
    return Promise.resolve({
      ok: true,
      environment: 'simulated',
      externalId: `SIM-RNDS-${input.kind === 'cancel' ? 'C' : 'R'}-${digits.toUpperCase()}`,
    });
  }
}

/** Desligado (produção até o credenciamento): a fila guarda os envios e não os processa. */
export class DisabledRndsProvider implements RndsProvider {
  readonly name = 'disabled' as const;

  submit(): Promise<RndsResult> {
    return Promise.reject(new Error('Envio à RNDS desligado'));
  }
}
