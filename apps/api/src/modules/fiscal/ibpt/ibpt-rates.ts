import { FISCAL_IBPT_EXPIRING_DAYS, type FiscalIbptStatus, ufOfMunicipality } from '@sl/contracts';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { type ApproximateRates, approximateRatesOf } from '../fiscal-content.js';

/** A vigência da tabela do IBPT vira à meia-noite de Brasília. */
export const IBPT_TIMEZONE = 'America/Sao_Paulo';

export type IbptRateRow = Prisma.FiscalIbptRateGetPayload<object>;

const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (iso: string, days: number) => isoDate(new Date(day(iso).getTime() + days * 86_400_000));

/** O que identifica a linha da tabela: o NBS e o estado do município, da configuração do CNPJ. */
export interface IbptTarget {
  readonly serviceCode: string;
  readonly uf: NonNullable<ReturnType<typeof ufOfMunicipality>>;
}

export function ibptTargetOf(
  settings: { readonly nbsCode: string | null; readonly municipalityCode: string | null } | null,
): IbptTarget | null {
  const uf = ufOfMunicipality(settings?.municipalityCode);
  return settings?.nbsCode && uf ? { serviceCode: settings.nbsCode, uf } : null;
}

/** As cargas em uso do CNPJ para este serviço e estado, da que vale primeiro para a última: a manual, depois a mais nova. */
export async function ibptRatesInUse(
  tx: TenantTransactionClient,
  legalEntityId: string,
  target: IbptTarget,
): Promise<IbptRateRow[]> {
  const rows = await tx.fiscalIbptRate.findMany({
    where: { legalEntityId, serviceCode: target.serviceCode, uf: target.uf, revokedAt: null },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  return [...rows.filter((r) => r.source === 'manual'), ...rows.filter((r) => r.source !== 'manual')];
}

const covers = (r: IbptRateRow, date: string) => isoDate(r.validFrom) <= date && isoDate(r.validTo) >= date;

/** A carga que vale na data (nula: nenhuma vigente). `rows` na ordem de `ibptRatesInUse`. */
export const ibptRateOn = (rows: readonly IbptRateRow[], date: string): IbptRateRow | null =>
  rows.find((r) => covers(r, date)) ?? null;

/** Até que dia as cargas em uso cobrem sem falha, a partir de hoje (nulo: hoje já não tem). */
export function ibptCoveredUntil(rows: readonly IbptRateRow[], today: string): string | null {
  const current = ibptRateOn(rows, today);
  if (!current) return null;
  let end = isoDate(current.validTo);
  for (;;) {
    const next = rows
      .filter((r) => isoDate(r.validFrom) <= addDays(end, 1) && isoDate(r.validTo) > end)
      .map((r) => isoDate(r.validTo))
      .sort()
      .at(-1);
    if (!next) return end;
    end = next;
  }
}

export function ibptStatusOf(rows: readonly IbptRateRow[], today: string): FiscalIbptStatus {
  const until = ibptCoveredUntil(rows, today);
  if (until) return until <= addDays(today, FISCAL_IBPT_EXPIRING_DAYS) ? 'expiring' : 'valid';
  return rows.some((r) => isoDate(r.validTo) < today) ? 'expired' : 'missing';
}

/**
 * Os tributos aproximados da nota na competência (Lei 12.741/2012): a tabela do IBPT vigente para o NBS e o estado do
 * CNPJ; sem ela, os percentuais digitados na configuração; sem eles, nulo. Nunca zera nem inventa.
 */
export async function approximateRatesFor(
  tx: TenantTransactionClient,
  settings: Parameters<typeof approximateRatesOf>[0] & {
    readonly legalEntityId: string;
    readonly nbsCode: string | null;
    readonly municipalityCode: string | null;
  },
  competence: string,
): Promise<ApproximateRates | null> {
  const target = ibptTargetOf(settings);
  const rate = target ? ibptRateOn(await ibptRatesInUse(tx, settings.legalEntityId, target), competence) : null;
  if (!rate) return approximateRatesOf(settings);
  return {
    federal: rate.federalRate.toFixed(2),
    state: rate.stateRate.toFixed(2),
    municipal: rate.municipalRate.toFixed(2),
    source: rate.source === 'manual' ? 'tabela informada pelo administrador' : 'IBPT',
    version: rate.tableVersion,
  };
}
