import { fiscalMonthRange } from '@sl/contracts';
import type { AccessibleUnit } from '../../core/auth/request-auth.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { todayIn } from '../patients/patient-rules.js';

/** (ADR-0055) O período da leitura: do dia 1º ao fim do mês ou, no mês corrente, até hoje. Mês futuro é recusado. */
export function advancePeriod(
  month: string,
  units: readonly AccessibleUnit[],
  now: Date,
): { from: string; until: string } {
  const { from, to } = fiscalMonthRange(month);
  const today = units
    .map((u) => todayIn(u.timezone, now))
    .reduce((max, d) => (d > max ? d : max), todayIn('America/Maceio', now));
  if (from > today) {
    throw new ProblemException('validation_failed', {
      errors: [{ path: 'month', message: 'Escolha o mês atual ou um anterior' }],
    });
  }
  return { from, until: to < today ? to : today };
}
