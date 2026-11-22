import { createHash } from 'node:crypto';
import type { FiscalEnvironment } from '@sl/contracts';

export const FISCAL_PROVIDER = Symbol('FISCAL_PROVIDER');

/** O que o emissor recebe para emitir uma NFS-e (sem CPF: o emissor real lê do cadastro cifrado). */
export interface NfseEmission {
  readonly documentId: string;
  readonly cnpj: string;
  readonly municipalRegistration: string;
  readonly municipalityCode: string;
  readonly serviceCode: string;
  readonly serviceDescription: string;
  readonly amount: string;
  readonly issRate: string;
  readonly takerKind: 'person' | 'company';
  readonly takerName: string;
}

export type NfseResult =
  | {
      readonly ok: true;
      readonly environment: FiscalEnvironment;
      /** `null`: o sistema numera em sequência por CNPJ (o simulado). */
      readonly number: string | null;
      readonly accessKey: string;
      readonly issuedAt: Date;
    }
  | { readonly ok: false; readonly retryable: boolean; readonly code: string; readonly message: string };

export type NfseCancelResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly retryable: boolean; readonly code: string; readonly message: string };

/** Emissor por adaptador (ADR-0015), como a consulta de CPF (ADR-0012). */
export interface FiscalProvider {
  readonly name: 'simulated' | 'disabled';
  /** Ambiente das notas que este emissor cancela. */
  readonly environment: FiscalEnvironment | null;
  emit(input: NfseEmission, now: Date): Promise<NfseResult>;
  cancel(input: { documentId: string; accessKey: string; reason: string }): Promise<NfseCancelResult>;
}

/** Código de serviço que o simulado recusa, para testar a rejeição. */
export const SIMULATED_REJECTED_SERVICE_CODE = '999999';

/**
 * Simulado (fora de produção): autoriza na hora, com chave fictícia `SIM…` e numeração do sistema; recusa o
 * código de serviço `999999`. A nota fica marcada "simulada, sem valor fiscal".
 */
export class SimulatedFiscalProvider implements FiscalProvider {
  readonly name = 'simulated' as const;
  readonly environment = 'simulated' as const;

  emit(input: NfseEmission, now: Date): Promise<NfseResult> {
    if (input.serviceCode === SIMULATED_REJECTED_SERVICE_CODE) {
      return Promise.resolve({
        ok: false,
        retryable: false,
        code: 'E0312',
        message: 'Código de tributação nacional inválido para o município (simulação).',
      });
    }
    const digits = BigInt(`0x${createHash('sha256').update(input.documentId).digest('hex')}`)
      .toString()
      .padStart(47, '0')
      .slice(0, 47);
    return Promise.resolve({
      ok: true,
      environment: 'simulated',
      number: null,
      accessKey: `SIM${digits}`,
      issuedAt: now,
    });
  }

  cancel(): Promise<NfseCancelResult> {
    return Promise.resolve({ ok: true });
  }
}

/** Desligado (padrão em produção até o emissor nacional, F3): não emite nem cancela. */
export class DisabledFiscalProvider implements FiscalProvider {
  readonly name = 'disabled' as const;
  readonly environment = null;

  emit(): Promise<NfseResult> {
    return Promise.resolve({ ok: false, retryable: true, code: 'provider_disabled', message: 'Emissor desligado.' });
  }

  cancel(): Promise<NfseCancelResult> {
    return Promise.resolve({ ok: false, retryable: true, code: 'provider_disabled', message: 'Emissor desligado.' });
  }
}
