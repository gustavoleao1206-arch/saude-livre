import { createHash } from 'node:crypto';
import type { OfficialRecordEnvironment } from '@sl/contracts';
import type { RiaMissing, RiaRecord } from './ria-bundle.js';

export const RNDS_PROVIDER = Symbol('RNDS_PROVIDER');

export type RndsKind = 'register' | 'replace' | 'cancel';

/** A aplicação pronta para o documento, sem a credencial (o transmissor a acrescenta). */
export type RndsRecord = Omit<RiaRecord, 'requesterId' | 'generatedAt'>;

/** O que a fila entrega ao transmissor (ADR-0013 e ADR-0066). Os dados decifrados ficam só em memória. */
export interface RndsSubmission {
  readonly tenantId: string;
  readonly unitId: string;
  readonly outboxId: string;
  readonly kind: RndsKind;
  readonly applicationId: string;
  readonly record: RndsRecord;
  /** Tentativa em curso (1 na primeira). */
  readonly attempt: number;
  /** Resultado incerto: só consulta, nunca outro envio. */
  readonly reconcileOnly: boolean;
  /** O documento aceito que a retificação substitui, ou o que a exclusão apaga. */
  readonly registeredId: string | null;
  /** O identificador de solicitante com que o registro procurado saiu (a credencial pode ter mudado depois). */
  readonly sentRequesterId: string | null;
  /**
   * Chamada logo antes de cada envio ou exclusão: guarda o que vai sair e confere se ainda pode. `false` = nada sai. Sem
   * isso, uma resposta perdida seria conferida contra um cadastro que pode já ter mudado.
   */
  sending(sent: RndsSending): Promise<boolean>;
}

/** O que vai sair agora: o solicitante e o documento (nulo na exclusão). */
export interface RndsSending {
  readonly requesterId: string;
  readonly bundle: Record<string, unknown> | null;
}

export type RndsResult =
  | {
      readonly ok: true;
      readonly environment: OfficialRecordEnvironment;
      readonly externalId: string;
    }
  | {
      readonly ok: false;
      /**
       * - `rejected`: a RNDS (ou a conferência local) recusou; espera correção;
       * - `transient`: passageiro, e com certeza nada foi gravado lá; repete com intervalo;
       * - `uncertain`: pode ter sido gravado; só consulta;
       * - `absent`: a RNDS respondeu que o registro não existe (na exclusão, que ele continua em vigor);
       * - `channel`: a unidade perdeu o acesso; a tentativa não conta.
       */
      readonly outcome: 'rejected' | 'transient' | 'uncertain' | 'absent' | 'channel';
      readonly code: string;
      /** Códigos oficiais da RNDS, para o suporte. */
      readonly official?: string | null;
      readonly httpStatus?: number | null;
      readonly retryAfterMs?: number | null;
      /** Na exclusão: a RNDS não mostra mais nenhum registro com este identificador. */
      readonly gone?: boolean;
      /** Recusado na conferência local: nada saiu, e a tentativa não conta. */
      readonly missing?: readonly RiaMissing[];
      readonly local?: boolean;
    };

/** Uma unidade pronta para transmitir nesta rodada. */
export interface RndsSession {
  submit(input: RndsSubmission): Promise<RndsResult>;
}

/** Transmissor por adaptador, como o emissor de NFS-e (ADR-0015). */
export interface RndsProvider {
  readonly name: 'simulated' | 'disabled' | 'fhir';
  readonly environment: OfficialRecordEnvironment | null;
  /** Abre a unidade (credencial, certificado e token). `null` = não está pronta: nada dela é reservado na fila. */
  open(tenantId: string, unitId: string): Promise<RndsSession | null>;
  /** Teste de conexão: entra e lê a descrição do serviço, sem criar registro. `null` = não se aplica. */
  test(tenantId: string, unitId: string): Promise<{ ok: boolean; code: string } | null>;
}

/** Lote cujo primeiro envio o simulado recusa, para testar o erro e o reprocessar. */
export const SIMULATED_RNDS_FAILING_LOT_PREFIX = 'RNDSFALHA';

/**
 * Simulado (fora de produção): confirma na hora com o identificador fictício `SIM-RNDS-…`, sem valor oficial. Recusa
 * a primeira tentativa de um lote que começa com `RNDSFALHA`; a partir da segunda, confirma.
 */
export class SimulatedRndsProvider implements RndsProvider {
  readonly name = 'simulated' as const;
  readonly environment = 'simulated' as const;

  open(): Promise<RndsSession> {
    return Promise.resolve({ submit: (input) => Promise.resolve(this.submit(input)) });
  }

  test(): Promise<null> {
    return Promise.resolve(null);
  }

  private submit(input: RndsSubmission): RndsResult {
    // A simulação não guarda nada: o envio interrompido nunca existiu lá.
    if (input.reconcileOnly) return { ok: false, outcome: 'absent', code: 'RNDS-NAO-LOCALIZADO' };
    if (
      input.kind === 'register' &&
      input.attempt === 1 &&
      input.record.lotNumber.toUpperCase().startsWith(SIMULATED_RNDS_FAILING_LOT_PREFIX)
    )
      return { ok: false, outcome: 'rejected', code: 'SIM-LOTE' };
    const digits = createHash('sha256').update(`${input.kind}:${input.applicationId}`).digest('hex').slice(0, 24);
    const letter = { register: 'R', replace: 'S', cancel: 'C' }[input.kind];
    return {
      ok: true,
      environment: 'simulated',
      externalId: `SIM-RNDS-${letter}-${digits.toUpperCase()}`,
    };
  }
}

/** Desligado (produção até a liberação oficial): a fila guarda os envios e não os processa. */
export class DisabledRndsProvider implements RndsProvider {
  readonly name = 'disabled' as const;
  readonly environment = null;

  open(): Promise<null> {
    return Promise.resolve(null);
  }

  test(): Promise<null> {
    return Promise.resolve(null);
  }
}
