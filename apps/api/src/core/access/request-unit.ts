import { isUuid } from '../tenancy/tenant-context.js';
import { UNIT_HEADER } from '@sl/contracts';
import type { Request } from 'express';
import type { RequestAuth } from '../auth/request-auth.js';
import { canAccessUnit } from './effective-permissions.js';

/** Resultado da resolução da unidade da requisição. */
export type RequestUnitResolution = { ok: true; unitId: string | null } | { ok: false; requested: string };

/**
 * Unidade efetiva da requisição: o cabeçalho `X-Unit-Id`, se presente, precisa ser uma
 * unidade ativa com vínculo (ou vínculo de rede); sem cabeçalho, vale a unidade ativa da
 * sessão. O resultado fica memorizado em `auth.requestUnitId`.
 */
export function resolveRequestUnit(req: Request, auth: RequestAuth): RequestUnitResolution {
  if (auth.requestUnitId !== undefined) return { ok: true, unitId: auth.requestUnitId };
  const header = req.headers[UNIT_HEADER];
  const value = Array.isArray(header) ? header[0] : header;
  if (value === undefined || value === '') {
    auth.requestUnitId = auth.activeUnitId;
    return { ok: true, unitId: auth.activeUnitId };
  }
  if (!isUuid(value) || !canAccessUnit(auth.units, value)) return { ok: false, requested: isUuid(value) ? value : '' };
  auth.requestUnitId = value;
  return { ok: true, unitId: value };
}
