import type { AccessibleUnit, RequestAuth } from '../../../core/auth/request-auth.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import { hasAt } from '../../purchases/purchase-rules.js';

/*
 * Quem vê o quê na Central (ADR-0068). A enfermagem e a gestão veem tudo o que já viam em Aplicações. A recepção, que vende e
 * agenda, vê só a fila de doses e os retornos: nenhum dado clínico. Tudo é conferido por unidade.
 */

export const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

const seesClinical = (auth: RequestAuth, unitId: string): boolean =>
  hasAt(auth.grants, unitId, 'applications.read') || hasAt(auth.grants, unitId, 'applications.write');

const seesQueue = (auth: RequestAuth, unitId: string): boolean =>
  seesClinical(auth, unitId) ||
  (hasAt(auth.grants, unitId, 'sales.read') && hasAt(auth.grants, unitId, 'appointments.manage'));

/** Os textos clínicos (relatos, observações) são só de quem aplica ou corrige na unidade. */
export const readsText = (auth: RequestAuth, unitId: string): boolean =>
  hasAt(auth.grants, unitId, 'applications.write') || hasAt(auth.grants, unitId, 'applications.reverse');

export const queueUnits = (auth: RequestAuth): AccessibleUnit[] => auth.units.filter((u) => seesQueue(auth, u.id));
export const clinicalUnits = (auth: RequestAuth): AccessibleUnit[] =>
  auth.units.filter((u) => seesClinical(auth, u.id));
export const unitsThat = (auth: RequestAuth, code: string): AccessibleUnit[] =>
  auth.units.filter((u) => hasAt(auth.grants, u.id, code));

export const idsOf = (units: readonly { id: string }[]): string[] => units.map((u) => u.id);

/** A unidade pedida, ou todas as que a pessoa pode ver. Fora do alcance, o mesmo erro das outras telas. */
export function scopeOf(allowed: readonly AccessibleUnit[], unitId: string | null): AccessibleUnit[] {
  if (allowed.length === 0) throw new ProblemException('access.forbidden');
  if (unitId === null) return [...allowed];
  const unit = allowed.find((u) => u.id === unitId);
  if (!unit) throw fieldError('unitId', 'Selecione uma unidade em que você pode ver a Central de Vacinação');
  return [unit];
}

/** O fuso do "hoje" que a tela mostra: o da unidade escolhida ou o da primeira da lista. */
export const zoneOf = (scope: readonly AccessibleUnit[]): string => scope[0]?.timezone ?? 'America/Maceio';
