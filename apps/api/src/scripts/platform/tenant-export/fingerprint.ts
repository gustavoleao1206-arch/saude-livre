import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { EXCLUDED_COLUMNS, EXCLUDED_TABLES } from './export-catalog.js';

/**
 * Impressão digital da exportação (ADR-0034): no mesmo retrato do banco da exportação (ADR-0027), a contagem e um resumo
 * (MD5) das linhas da rede em cada tabela que sai no arquivo. Na eliminação, o resumo é refeito e comparado: qualquer
 * gravação depois do arquivo aparece, venha da tela, de uma rotina, de um webhook ou de um comando, auditada ou não.
 *
 * Ficam de fora só:
 * - as tabelas e colunas que não saem no arquivo (`EXCLUDED_TABLES`, `EXCLUDED_COLUMNS`);
 * - as colunas que mudam com o ACESSO (entrar, trocar a senha, errar o MFA), não com dado da rede (`VOLATILE_COLUMNS`);
 * - a linha da rede em `tenants`, que muda com a suspensão e não é apagada;
 * - na auditoria, as linhas a partir de 5 minutos antes do retrato: as que já existiam vão pelo id; as novas só passam
 *   se forem da entrega do arquivo ou da entrada e saída de quem confirma (`ALLOWED_AFTER_EXPORT`).
 */

export const FINGERPRINT_VERSION = 1;
/** Uma transação que começou antes do retrato e terminou depois fica fora do arquivo: a janela da auditoria cobre isso. */
export const AUDIT_WINDOW_MINUTES = 5;

/** Colunas de `users` que mudam com o acesso, sem mudar dado da rede. */
export const VOLATILE_COLUMNS: ReadonlySet<string> = new Set([
  'users.must_change_password',
  'users.temporary_password_expires_at',
  'users.failed_attempts',
  'users.locked_until',
  'users.last_failed_at',
  'users.mfa_failed_attempts',
  'users.mfa_locked_until',
  'users.mfa_last_failed_at',
  'users.password_changed_at',
  'users.last_login_at',
  'users.updated_at',
]);

/**
 * Ações de auditoria aceitas DEPOIS do arquivo: a entrega da exportação e a entrada e saída de quem baixa e confirma.
 * Lista fechada: qualquer outra, inclusive uma consulta (que também é registro da rede) ou uma ação nova, recusa.
 */
export const ALLOWED_AFTER_EXPORT: ReadonlySet<string> = new Set([
  'tenant_export.requested',
  'tenant_export.generated',
  'tenant_export.downloaded',
  'tenant_export.delivered',
  'tenant_export.canceled',
  'auth.login_succeeded',
  'auth.login_failed',
  'auth.password_verified',
  'auth.account_locked',
  'auth.mfa_locked',
  'auth.logout',
  'auth.mfa_enrolled',
  'auth.mfa_verified',
  'auth.mfa_failed',
  'auth.recovery_code_used',
  'auth.mfa_trusted_device_used',
  'auth.trusted_device_revoked',
  'auth.password_changed',
  'auth.session_revoked',
  'auth.access_denied',
  'me.active_unit_changed',
]);

export interface TableFingerprint {
  readonly columns: readonly string[];
  readonly rows: number;
  readonly md5: string;
}

export interface ExportFingerprint {
  readonly version: number;
  /** A hora do retrato, pelo relógio do banco. */
  readonly takenAt: string;
  /** Na auditoria, o resumo cobre as linhas de antes desta hora (5 minutos antes do retrato). */
  readonly auditFrom: string;
  readonly tables: Readonly<Record<string, TableFingerprint>>;
  /** As linhas da auditoria da janela que já estavam no retrato (e no arquivo). */
  readonly auditEdge: readonly string[];
}

export interface FingerprintDiff {
  /** Tabelas cujas linhas da rede mudaram, apareceram ou sumiram desde o arquivo. */
  readonly tables: readonly string[];
  /** Ações registradas depois do arquivo que não são da entrega dele, com a quantidade. */
  readonly actions: readonly { action: string; count: number }[];
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const quote = (name: string): string => {
  if (!IDENT.test(name)) throw new Error(`Identificador inesperado: ${name}`);
  return `"${name}"`;
};

/** O texto das linhas não pode depender da configuração da sessão: o resumo é refeito semanas depois. */
export async function setStableTextFormat(tx: TenantTransactionClient): Promise<void> {
  await tx.$executeRawUnsafe(`SET LOCAL TimeZone = 'UTC'`);
  await tx.$executeRawUnsafe(`SET LOCAL DateStyle = 'ISO, YMD'`);
  await tx.$executeRawUnsafe(`SET LOCAL IntervalStyle = 'iso_8601'`);
  await tx.$executeRawUnsafe(`SET LOCAL extra_float_digits = 1`);
  await tx.$executeRawUnsafe(`SET LOCAL bytea_output = 'hex'`);
}

/** As tabelas que saem no arquivo (menos a linha da rede) e as colunas que entram no resumo, pelo catálogo do banco. */
async function fingerprintColumns(tx: TenantTransactionClient): Promise<Map<string, string[]>> {
  const rows = await tx.$queryRaw<{ table: string; column: string }[]>`
    SELECT c.relname AS "table", a.attname AS "column"
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
      AND EXISTS (SELECT 1 FROM pg_attribute t
                  WHERE t.attrelid = c.oid AND t.attname = 'tenant_id' AND NOT t.attisdropped)
    ORDER BY c.relname, a.attnum`;
  const out = new Map<string, string[]>();
  for (const { table, column } of rows) {
    if (table in EXCLUDED_TABLES) continue;
    const key = `${table}.${column}`;
    if (key in EXCLUDED_COLUMNS || VOLATILE_COLUMNS.has(key)) continue;
    const list = out.get(table) ?? [];
    list.push(column);
    out.set(table, list);
  }
  return out;
}

async function digest(
  tx: TenantTransactionClient,
  table: string,
  columns: readonly string[],
  tenantId: string,
  auditBefore: Date | null,
): Promise<{ rows: number; md5: string }> {
  const row = `ROW(${columns.map(quote).join(', ')})::text`;
  const window = auditBefore ? ' AND occurred_at < $2' : '';
  const params: unknown[] = auditBefore ? [tenantId, auditBefore] : [tenantId];
  const [result] = await tx.$queryRawUnsafe<{ n: bigint; d: string }[]>(
    `SELECT count(*)::bigint AS n, md5(coalesce(string_agg(h, '' ORDER BY h), '')) AS d
     FROM (SELECT md5(${row}) AS h FROM ${quote(table)} WHERE tenant_id = $1::uuid${window}) s`,
    ...params,
  );
  return { rows: Number(result?.n ?? 0), md5: result?.d ?? '' };
}

/** Tira a impressão digital, dentro da transação REPEATABLE READ da exportação (o mesmo retrato do arquivo). */
export async function takeFingerprint(tx: TenantTransactionClient, tenantId: string): Promise<ExportFingerprint> {
  await setStableTextFormat(tx);
  const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
  const takenAt = clock!.now;
  const auditFrom = new Date(takenAt.getTime() - AUDIT_WINDOW_MINUTES * 60_000);
  const tables: Record<string, TableFingerprint> = {};
  for (const [table, columns] of await fingerprintColumns(tx)) {
    const { rows, md5 } = await digest(tx, table, columns, tenantId, table === 'audit_events' ? auditFrom : null);
    tables[table] = { columns, rows, md5 };
  }
  const edge = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM audit_events
    WHERE tenant_id = ${tenantId}::uuid AND occurred_at >= ${auditFrom} ORDER BY id`;
  return {
    version: FINGERPRINT_VERSION,
    takenAt: takenAt.toISOString(),
    auditFrom: auditFrom.toISOString(),
    tables,
    auditEdge: edge.map((e) => e.id),
  };
}

/** Refaz o resumo de cada tabela da impressão e diz o que mudou desde o arquivo. */
export async function compareFingerprint(
  tx: TenantTransactionClient,
  tenantId: string,
  fingerprint: ExportFingerprint,
): Promise<FingerprintDiff> {
  await setStableTextFormat(tx);
  const auditFrom = new Date(fingerprint.auditFrom);
  const current = await fingerprintColumns(tx);
  const changed: string[] = [];
  for (const [table, before] of Object.entries(fingerprint.tables)) {
    const columns = current.get(table);
    // Uma tabela ou coluna que sumiu desde o arquivo: a conferência não refaz o resumo e recusa.
    if (!columns || before.columns.some((c) => !columns.includes(c))) {
      changed.push(table);
      continue;
    }
    // Só as colunas que existiam no arquivo: uma migração que acrescenta coluna não muda a conferência.
    const now = await digest(tx, table, before.columns, tenantId, table === 'audit_events' ? auditFrom : null);
    if (now.rows !== before.rows || now.md5 !== before.md5) changed.push(table);
  }
  // Uma tabela nova desde o arquivo, com linha da rede, não está nele.
  for (const table of current.keys()) {
    if (table in fingerprint.tables) continue;
    const [row] = await tx.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*)::bigint AS n FROM ${quote(table)} WHERE tenant_id = $1::uuid`,
      tenantId,
    );
    if (Number(row?.n ?? 0) > 0) changed.push(table);
  }
  const edge = new Set(fingerprint.auditEdge);
  const after = await tx.$queryRaw<{ id: string; action: string }[]>`
    SELECT id::text AS id, action FROM audit_events
    WHERE tenant_id = ${tenantId}::uuid AND occurred_at >= ${auditFrom}`;
  const counts = new Map<string, number>();
  for (const { id, action } of after) {
    if (edge.has(id) || ALLOWED_AFTER_EXPORT.has(action)) continue;
    counts.set(action, (counts.get(action) ?? 0) + 1);
  }
  return {
    tables: changed.sort(),
    actions: [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([action, count]) => ({ action, count })),
  };
}
