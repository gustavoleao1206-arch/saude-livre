import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { EXCLUDED_COLUMNS, EXCLUDED_TABLES } from './export-catalog.js';

/**
 * Impressão digital da exportação (ADR-0034): no mesmo retrato do banco da exportação (ADR-0027), a contagem e um resumo
 * (MD5) das linhas da rede em cada tabela que sai no arquivo. No LACRE do encerramento, com a rede já suspensa, o
 * resumo é refeito e comparado: qualquer gravação depois do arquivo aparece, venha da tela, de uma rotina, de um
 * webhook ou de um comando, auditada ou não. O lacre só é gravado se nada mudou.
 *
 * Ficam de fora só:
 * - as tabelas e colunas que não saem no arquivo (`EXCLUDED_TABLES`, `EXCLUDED_COLUMNS`), menos os "vistos
 *   recentemente", que entram só na conferência (uma consulta depois do arquivo não está nele);
 * - as colunas que mudam com o ACESSO (entrar, trocar a senha, errar o MFA) ou com a contagem de tentativas da fila
 *   fiscal, não com dado da rede (`VOLATILE_COLUMNS`);
 * - a linha da rede em `tenants`, que muda com a suspensão e não é apagada;
 * - na auditoria, as linhas a partir de 5 minutos antes do retrato: as que já existiam vão pelo id; as novas só passam
 *   se forem da entrega do arquivo ou da entrada e saída de quem confirma (`ALLOWED_AFTER_EXPORT`).
 *
 * A conferência é estrita na estrutura: uma coluna que apareceu, sumiu ou mudou de tipo desde o retrato recusa (o
 * arquivo não teria o que ela guarda). Como o lacre vem logo depois da entrega, o normal é a estrutura ser a mesma; se
 * um deploy mudou alguma tabela no meio, a rede precisa de uma exportação nova.
 */

export const FINGERPRINT_VERSION = 1;
/** Uma transação que começou antes do retrato e terminou depois fica fora do arquivo: a janela da auditoria cobre isso. */
export const AUDIT_WINDOW_MINUTES = 5;

/** Tabelas que não saem no arquivo mas entram na conferência. */
const CONFERENCE_ONLY_TABLES: ReadonlySet<string> = new Set(['patient_recent_views']);

/** Colunas que mudam com o acesso ou com as tentativas da fila fiscal, sem mudar dado da rede. */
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
  // A nova tentativa de uma NFS-e presa só mexe nestas (a situação final, o número e o XML continuam conferidos).
  'fiscal_documents.attempts',
  'fiscal_documents.next_attempt_at',
  'fiscal_documents.processing_started_at',
  'fiscal_documents.updated_at',
]);

/**
 * Ações de auditoria aceitas DEPOIS do arquivo: a entrega da exportação e a entrada e saída de quem baixa e confirma,
 * inclusive a recuperação do acesso dele pela plataforma (`admin:recover`). Lista fechada: qualquer outra, inclusive
 * uma consulta (que também é registro da rede) ou uma ação nova, recusa.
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
  'user.password_reset_by_admin',
  'user.mfa_reset',
]);

export interface TableFingerprint {
  /** As colunas do resumo, cada uma com o tipo (`format_type`), na ordem. */
  readonly columns: readonly string[];
  readonly types: readonly string[];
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
  /** Tabelas cujas linhas da rede (ou a estrutura) mudaram, apareceram ou sumiram desde o arquivo. */
  readonly tables: readonly string[];
  /** Ações registradas depois do arquivo que não são da entrega dele, com a quantidade. */
  readonly actions: readonly { action: string; count: number }[];
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const quote = (name: string): string => {
  if (!IDENT.test(name)) throw new Error(`Identificador inesperado: ${name}`);
  return `"${name}"`;
};

/** O texto das linhas não pode depender da configuração da sessão: o resumo é refeito dias depois. */
export async function setStableTextFormat(tx: TenantTransactionClient): Promise<void> {
  await tx.$executeRawUnsafe(`SET LOCAL TimeZone = 'UTC'`);
  await tx.$executeRawUnsafe(`SET LOCAL DateStyle = 'ISO, YMD'`);
  await tx.$executeRawUnsafe(`SET LOCAL IntervalStyle = 'iso_8601'`);
  await tx.$executeRawUnsafe(`SET LOCAL extra_float_digits = 1`);
  await tx.$executeRawUnsafe(`SET LOCAL bytea_output = 'hex'`);
}

interface ColumnSet {
  readonly columns: string[];
  readonly types: string[];
}

/** As tabelas da conferência (menos a linha da rede) e as colunas do resumo, com o tipo, pelo catálogo do banco. */
async function fingerprintColumns(tx: TenantTransactionClient): Promise<Map<string, ColumnSet>> {
  const rows = await tx.$queryRaw<{ table: string; column: string; type: string }[]>`
    SELECT c.relname AS "table", a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS "type"
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
      AND EXISTS (SELECT 1 FROM pg_attribute t
                  WHERE t.attrelid = c.oid AND t.attname = 'tenant_id' AND NOT t.attisdropped)
    ORDER BY c.relname, a.attnum`;
  const out = new Map<string, ColumnSet>();
  for (const { table, column, type } of rows) {
    if (table in EXCLUDED_TABLES && !CONFERENCE_ONLY_TABLES.has(table)) continue;
    const key = `${table}.${column}`;
    if (key in EXCLUDED_COLUMNS || VOLATILE_COLUMNS.has(key)) continue;
    const entry = out.get(table) ?? { columns: [], types: [] };
    entry.columns.push(column);
    entry.types.push(type);
    out.set(table, entry);
  }
  return out;
}

/**
 * Contagem e resumo das linhas da rede numa tabela, em memória limitada: o MD5 de cada linha vai para um de 256
 * baldes (os dois primeiros dígitos), cada balde vira um MD5 e o resumo final é o MD5 dos baldes, em ordem.
 */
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
    `SELECT coalesce(sum(n), 0)::bigint AS n, md5(coalesce(string_agg(b || ':' || d, ',' ORDER BY b), '')) AS d
     FROM (SELECT left(h, 2) AS b, count(*) AS n, md5(string_agg(h, '' ORDER BY h)) AS d
           FROM (SELECT md5(${row}) AS h FROM ${quote(table)} WHERE tenant_id = $1::uuid${window}) s
           GROUP BY 1) x`,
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
  for (const [table, { columns, types }] of await fingerprintColumns(tx)) {
    const { rows, md5 } = await digest(tx, table, columns, tenantId, table === 'audit_events' ? auditFrom : null);
    tables[table] = { columns, types, rows, md5 };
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

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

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
    const now = current.get(table);
    // Estrutura estrita: coluna nova, sumida, renomeada ou com outro tipo recusa (o arquivo não teria o que ela guarda).
    if (!now || !sameList(now.columns, before.columns) || !sameList(now.types, before.types)) {
      changed.push(table);
      continue;
    }
    const again = await digest(tx, table, before.columns, tenantId, table === 'audit_events' ? auditFrom : null);
    if (again.rows !== before.rows || again.md5 !== before.md5) changed.push(table);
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
