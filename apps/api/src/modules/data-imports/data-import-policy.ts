import { type Env, isLoopbackOrigin } from '../../core/config/env.js';

/**
 * (ADR-0033) Pacientes reais só com o servidor preparado. Hoje as chaves de cifragem da produção estão nos backups da
 * homologação ("Antes de dados reais", `infra/production/README.md`): até a troca, a planilha de PACIENTES só é aceita
 * com `DATA_ENVIRONMENT=real` (que o `env.ts` só aceita com `NODE_ENV=production`) ou nos testes automáticos
 * (`NODE_ENV=test` com a origem local, só com dados sintéticos). Em desenvolvimento e na produção de demonstração, a
 * resposta é `data_import.real_data_not_ready`. Os fornecedores valem em qualquer ambiente.
 */

export const DATA_IMPORT_POLICY = Symbol('DATA_IMPORT_POLICY');

export interface DataImportPolicy {
  /** A planilha de pacientes é aceita neste servidor. */
  readonly patientsAllowed: boolean;
}

export function dataImportPolicy(env: Pick<Env, 'NODE_ENV' | 'DATA_ENVIRONMENT' | 'APP_ORIGIN'>): DataImportPolicy {
  const real = env.NODE_ENV === 'production' && env.DATA_ENVIRONMENT === 'real';
  const automatedTests = env.NODE_ENV === 'test' && isLoopbackOrigin(env.APP_ORIGIN);
  return { patientsAllowed: real || automatedTests };
}
