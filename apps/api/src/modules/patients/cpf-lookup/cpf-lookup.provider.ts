import type { CpfLookupSource, CpfSituation } from '@sl/contracts';

/**
 * Consulta de CPF no cadastro de paciente (ADR-0012). O fornecedor real será o Serpro (Consulta CPF
 * v3: CPF + data de nascimento); até o contrato, `simulated` (fora de produção) ou `disabled`.
 */
export const CPF_LOOKUP_PROVIDER = Symbol('CPF_LOOKUP_PROVIDER');

export type CpfLookupQuery = {
  /** 11 dígitos, já validados. */
  readonly cpf: string;
  /** `AAAA-MM-DD`, já validada. */
  readonly birthDate: string;
};

export type CpfLookupAnswer =
  | {
      readonly matched: true;
      readonly fullName: string;
      readonly socialName: string | null;
      readonly situation: CpfSituation;
    }
  | { readonly matched: false };

/** Fornecedor fora do ar, desligado ou que passou do tempo: o cadastro segue à mão. */
export class CpfLookupUnavailableError extends Error {
  constructor(reason: string) {
    super(`consulta de CPF indisponível: ${reason}`);
    this.name = 'CpfLookupUnavailableError';
  }
}

export interface CpfLookupProvider {
  readonly source: CpfLookupSource | null;
  /** Lança `CpfLookupUnavailableError` quando não consegue responder. */
  lookup(query: CpfLookupQuery, signal: AbortSignal): Promise<CpfLookupAnswer>;
}

/** Produção sem contrato: sempre indisponível. */
export class DisabledCpfLookupProvider implements CpfLookupProvider {
  readonly source = null;
  lookup(): Promise<CpfLookupAnswer> {
    return Promise.reject(new CpfLookupUnavailableError('desligada'));
  }
}

const FIRST_NAMES = ['Ana', 'Bruno', 'Carla', 'Daniel', 'Elisa', 'Fábio', 'Gabriela', 'Heitor'] as const;
const LAST_NAMES = ['Teste Simulado', 'Fictício da Silva', 'Exemplo Souza', 'Demonstração Lima'] as const;

/**
 * Dados fictícios e determinísticos, sem custo (ADR-0012):
 * - nascimento em 1º de janeiro → CPF e nascimento não conferem;
 * - CPF começando com 999 → fornecedor fora do ar;
 * - CPF começando com 000 → situação "Suspensa";
 * - qualquer outro → "Regular", com um nome fictício fixo para o mesmo CPF.
 */
export class SimulatedCpfLookupProvider implements CpfLookupProvider {
  readonly source = 'simulated' as const;

  lookup({ cpf, birthDate }: CpfLookupQuery): Promise<CpfLookupAnswer> {
    if (cpf.startsWith('999')) return Promise.reject(new CpfLookupUnavailableError('simulação de queda'));
    if (birthDate.endsWith('-01-01')) return Promise.resolve({ matched: false });
    const sum = [...cpf].reduce((total, digit) => total + Number(digit), 0);
    const fullName = `${FIRST_NAMES[sum % FIRST_NAMES.length]} ${LAST_NAMES[Math.floor(sum / 8) % LAST_NAMES.length]}`;
    return Promise.resolve({
      matched: true,
      fullName,
      socialName: null,
      situation: cpf.startsWith('000') ? 'suspended' : 'regular',
    });
  }
}
