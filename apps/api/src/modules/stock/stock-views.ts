import type { StockLotRef } from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

export const LOT_SELECT = {
  id: true,
  lotNumber: true,
  expiresOn: true,
  manufacturedOn: true,
  product: {
    select: {
      id: true,
      tradeName: true,
      manufacturer: true,
      dosesPerVial: true,
      vaccine: { select: { id: true, name: true } },
    },
  },
} as const satisfies Prisma.StockLotSelect;
export type LotRow = Prisma.StockLotGetPayload<{ select: typeof LOT_SELECT }>;

export const dateOf = (value: Date): string => value.toISOString().slice(0, 10);
export const dateOrNull = (value: Date | null): string | null => (value ? dateOf(value) : null);
export const dateColumn = (value: string): Date => new Date(`${value}T00:00:00Z`);

export const toLotRef = (lot: LotRow): StockLotRef => ({
  id: lot.id,
  lotNumber: lot.lotNumber,
  expiresOn: dateOf(lot.expiresOn),
  manufacturedOn: dateOrNull(lot.manufacturedOn),
  product: {
    id: lot.product.id,
    tradeName: lot.product.tradeName,
    manufacturer: lot.product.manufacturer,
    vaccineId: lot.product.vaccine.id,
    vaccineName: lot.product.vaccine.name,
    dosesPerVial: lot.product.dosesPerVial,
  },
});

/** "Hoje" (AAAA-MM-DD) no fuso informado. */
export function todayIn(timezone: string, now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(now)
    .slice(0, 10);
}

/** Dias de `from` até `to` (datas AAAA-MM-DD). */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export const unitOf = (auth: RequestAuth, unitId: string) => auth.units.find((u) => u.id === unitId);

/** Nomes dos usuários (autoria nas respostas). */
export async function userNames(
  tx: TenantTransactionClient,
  ids: readonly (string | null | undefined)[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((v): v is string => typeof v === 'string'))];
  if (wanted.length === 0) return new Map();
  const users = await tx.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

export const stampOf = (names: ReadonlyMap<string, string>, at: Date | null, by: string | null) =>
  at ? { at: at.toISOString(), userId: by, name: by ? (names.get(by) ?? 'Usuário') : 'Sistema' } : null;
