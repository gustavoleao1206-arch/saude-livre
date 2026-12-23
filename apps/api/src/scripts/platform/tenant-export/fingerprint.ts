import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { EXCLUDED_COLUMNS, EXCLUDED_TABLES } from './export-catalog.js';

/**
 * Impressão digital da exportação final (ADR-0034): no mesmo retrato do banco da exportação (ADR-0027), tirada com a
 * rede em encerramento, a contagem e um resumo (MD5) das linhas da rede em cada tabela que sai no arquivo. No LACRE,
 * o resumo é refeito e comparado: qualquer gravação depois do arquivo aparece, venha da tela, de uma rotina, de um
 * webhook ou de um comando, auditada ou não. O lacre só é gravado se nada mudou.
 *
 * Ficam de fora só:
 * - as tabelas e colunas que não saem no arquivo (`EXCLUDED_TABLES`, `EXCLUDED_COLUMNS`), menos os "vistos
 *   recentemente", que entram só na conferência (uma consulta depois do arquivo não está nele);
 * - o que o webhook guarda para a rede em encerramento (`UNCHECKED_TABLES`): chega depois do arquivo por definição e
 *   volta às tabelas da agenda só na reativação;
 * - as colunas que mudam com o ACESSO (entrar, trocar a senha, errar o MFA) ou com as tentativas das filas fiscal e da
 *   RNDS, não com dado da rede (`VOLATILE_COLUMNS`); a situação "em processamento" das duas filas conta como "na
 *   fila" (`NORMALIZED_COLUMNS`): uma tentativa que volta para a fila não é mudança;
 * - a linha da rede em `tenants`, que muda com a suspensão e não é apagada;
 * - na auditoria, as linhas a partir de 5 minutos antes do retrato: as que já existiam vão pelo id; as novas só passam
 *   se forem da entrega do arquivo ou do acesso de quem baixa e confirma (`ALLOWED_AFTER_EXPORT`).
 *
 * Duas conferências (`compareFingerprint`):
 * - **o lacre** (`mode: 'seal'`), minutos depois da entrega, é estrito na estrutura: uma coluna que apareceu, sumiu ou
 *   mudou de tipo desde o retrato recusa (o arquivo não teria o que ela guarda), e a rede precisa de uma exportação
 *   final nova (continua em encerramento);
 * - **o começo da eliminação** (`mode: 'purge'`), dias depois, com deploys no meio, refaz o resumo SÓ com o que foi
 *   gravado na impressão no dia (as colunas, as expressões, as tabelas fora da conferência e as ações aceitas), sem as
 *   listas do código de hoje. Cada coluna precisa existir; o tipo pode ter sido alargado (o resumo é do texto da
 *   coluna: o mesmo texto, o mesmo resumo). Coluna nova não entra. Tabela ou coluna sumida, e tabela nova com linha da
 *   rede, recusam: uma migração que mexe na rede lacrada mexe em dado que está no arquivo (ADR-0034, regra das
 *   migrações de dados).
 */

/**
 * 3: a impressão grava as listas do dia (as expressões do resumo, as tabelas fora da conferência, as ações aceitas e as
 * oposições guardadas que estavam no retrato), e o começo da eliminação confere só com elas (E1 da quinta revisão).
 * 2: a situação "em processamento" das filas normalizada e as tentativas da RNDS fora do resumo.
 */
export const FINGERPRINT_VERSION = 3;
/** Uma transação que começou antes do retrato e terminou depois fica fora do arquivo: a janela da auditoria cobre isso. */
export const AUDIT_WINDOW_MINUTES = 5;

/** Tabelas que não saem no arquivo mas entram na conferência. */
const CONFERENCE_ONLY_TABLES: ReadonlySet<string> = new Set(['patient_recent_views']);

/** Tabelas de rede que não entram na conferência, com o motivo. */
export const UNCHECKED_TABLES: Readonly<Record<string, string>> = {
  held_message_events: 'o que o webhook guarda para a rede em encerramento (aplicado só na reativação)',
};

/** Colunas que mudam com o acesso ou com as tentativas das filas fiscal e da RNDS, sem mudar dado da rede. */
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
  // A fila da RNDS é a mesma coisa: a nova tentativa mexe só nestas (a situação final e o identificador continuam).
  'rnds_outbox.attempts',
  'rnds_outbox.next_attempt_at',
  'rnds_outbox.processing_started_at',
  'rnds_outbox.last_attempt_at',
  'rnds_outbox.last_error_code',
  'rnds_outbox.last_error_message',
  // ADR-0066: a consulta do resultado incerto e a conferência local também não mudam dado da rede.
  'rnds_outbox.failures',
  'rnds_outbox.checked_at',
  'rnds_outbox.absent_at',
  'rnds_outbox.sent_requester_id',
  'rnds_outbox.sent_sealed',
  // ADR-0072: a versão que a correção substitui é escolhida em cada tentativa de sair.
  'rnds_outbox.replaces_external_id',
  'rnds_outbox.updated_at',
]);

/**
 * Colunas que entram no resumo por uma expressão: a reserva das filas põe a nota ou o registro "em processamento" e a
 * falha passageira devolve para a fila. Para o resumo, as duas são a mesma situação (pendente); a situação final
 * (autorizada, confirmada, rejeitada) continua conferida.
 */
export const NORMALIZED_COLUMNS: Readonly<Record<string, string>> = {
  'fiscal_documents.status': `CASE WHEN "status" = 'processing' THEN 'queued' ELSE "status" END`,
  'rnds_outbox.status': `CASE WHEN "status" = 'processing' THEN 'pending' ELSE "status" END`,
};

/**
 * Ações de auditoria aceitas DEPOIS do arquivo: a entrega da exportação e a entrada e saída de quem baixa e confirma,
 * inclusive a recuperação do acesso dele, pela redefinição por e-mail (ADR-0035) ou pela plataforma (`admin:recover`,
 * que na rede em encerramento só redefine a senha e o MFA). Lista fechada: qualquer outra, inclusive uma consulta (que
 * também é registro da rede) ou uma ação nova, recusa.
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
  'auth.password_reset_requested',
  'auth.password_reset_completed',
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
  /** As colunas que entraram no resumo por uma expressão (`NORMALIZED_COLUMNS` do dia), com a expressão. */
  readonly expressions?: Readonly<Record<string, string>>;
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
  /** (3) As tabelas de rede que ficaram fora da conferência no dia (fora do arquivo ou guardado do webhook). */
  readonly skippedTables?: readonly string[];
  /** (3) As ações aceitas depois do arquivo, como no dia (`ALLOWED_AFTER_EXPORT`). */
  readonly allowedActions?: readonly string[];
  /** (3) As oposições (SAIR) guardadas pelo webhook que estavam no retrato (no arquivo): o adendo as marca assim. */
  readonly heldOptOuts?: readonly string[];
}

/**
 * As expressões que saíram de `NORMALIZED_COLUMNS` (ou mudaram de texto) depois de usadas numa impressão. Ficam aqui
 * para sempre: uma rede lacrada antes da mudança ainda é conferida com elas. Nenhuma até agora.
 */
const RETIRED_EXPRESSIONS: readonly string[] = [];

/**
 * As expressões que uma impressão gravada pode trazer (elas entram no SQL da conferência): as de hoje e as aposentadas.
 * Outra qualquer recusa a conferência.
 */
const KNOWN_EXPRESSIONS: ReadonlySet<string> = new Set([...Object.values(NORMALIZED_COLUMNS), ...RETIRED_EXPRESSIONS]);

/**
 * As listas que decidem o que a impressão cobre. A exportação usa as do código (`currentFingerprintLists`); os testes
 * passam outras, para simular as listas de um deploy antigo.
 */
export interface FingerprintLists {
  readonly excludedTables: ReadonlySet<string>;
  readonly conferenceOnlyTables: ReadonlySet<string>;
  readonly uncheckedTables: ReadonlySet<string>;
  readonly excludedColumns: ReadonlySet<string>;
  readonly volatileColumns: ReadonlySet<string>;
  readonly normalizedColumns: Readonly<Record<string, string>>;
  readonly allowedActions: ReadonlySet<string>;
}

export const currentFingerprintLists = (): FingerprintLists => ({
  excludedTables: new Set(Object.keys(EXCLUDED_TABLES)),
  conferenceOnlyTables: CONFERENCE_ONLY_TABLES,
  uncheckedTables: new Set(Object.keys(UNCHECKED_TABLES)),
  excludedColumns: new Set(Object.keys(EXCLUDED_COLUMNS)),
  volatileColumns: VOLATILE_COLUMNS,
  normalizedColumns: NORMALIZED_COLUMNS,
  allowedActions: ALLOWED_AFTER_EXPORT,
});

export interface FingerprintDiff {
  /** Tabelas cujas linhas da rede (ou a estrutura) mudaram, apareceram ou sumiram desde o arquivo. */
  readonly tables: readonly string[];
  /** Na conferência da eliminação: as tabelas e colunas da impressão que não existem mais ("tabela" ou "tabela.coluna"). */
  readonly missing: readonly string[];
  /** Ações registradas depois do arquivo que não são da entrega dele, com a quantidade. */
  readonly actions: readonly { action: string; count: number }[];
  /** As linhas da rede hoje em cada tabela conferida (a eliminação compara com estas contagens do lacre). */
  readonly rows: Readonly<Record<string, number>>;
}

/** Antes de cada consulta pesada: o prazo dela (o que falta da transação). */
export type StatementBound = () => Promise<void>;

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

/** Todas as tabelas de rede (com `tenant_id`) e as colunas delas, com o tipo, pelo catálogo do banco, sem lista. */
async function catalogColumns(tx: TenantTransactionClient): Promise<Map<string, ColumnSet>> {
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
    const entry = out.get(table) ?? { columns: [], types: [] };
    entry.columns.push(column);
    entry.types.push(type);
    out.set(table, entry);
  }
  return out;
}

/** As tabelas da conferência (menos a linha da rede) e as colunas do resumo, com o tipo, pelas listas dadas. */
function fingerprintColumns(
  catalog: ReadonlyMap<string, ColumnSet>,
  lists: FingerprintLists,
): { tables: Map<string, ColumnSet>; skipped: string[] } {
  const tables = new Map<string, ColumnSet>();
  const skipped: string[] = [];
  for (const [table, set] of catalog) {
    if (
      (lists.excludedTables.has(table) && !lists.conferenceOnlyTables.has(table)) ||
      lists.uncheckedTables.has(table)
    ) {
      skipped.push(table);
      continue;
    }
    const entry: ColumnSet = { columns: [], types: [] };
    set.columns.forEach((column, i) => {
      const key = `${table}.${column}`;
      if (lists.excludedColumns.has(key) || lists.volatileColumns.has(key)) return;
      entry.columns.push(column);
      entry.types.push(set.types[i]!);
    });
    tables.set(table, entry);
  }
  return { tables, skipped };
}

/** As expressões do resumo da tabela (as colunas normalizadas), pelas listas dadas. */
const expressionsOf = (table: string, columns: readonly string[], lists: FingerprintLists): Record<string, string> =>
  Object.fromEntries(
    columns
      .map((c) => [c, lists.normalizedColumns[`${table}.${c}`]] as const)
      .filter((e): e is readonly [string, string] => e[1] !== undefined),
  );

/**
 * Contagem e resumo das linhas da rede numa tabela, em memória limitada: o MD5 de cada linha vai para um de 256
 * baldes (os dois primeiros dígitos), cada balde vira um MD5 e o resumo final é o MD5 dos baldes, em ordem.
 */
async function digest(
  tx: TenantTransactionClient,
  table: string,
  columns: readonly string[],
  expressions: Readonly<Record<string, string>>,
  tenantId: string,
  auditBefore: Date | null,
): Promise<{ rows: number; md5: string }> {
  const row = `ROW(${columns.map((c) => expressions[c] ?? quote(c)).join(', ')})::text`;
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

/**
 * Tira a impressão digital, dentro da transação REPEATABLE READ da exportação (o mesmo retrato do arquivo), com as
 * listas do dia gravadas nela.
 */
export async function takeFingerprint(
  tx: TenantTransactionClient,
  tenantId: string,
  lists: FingerprintLists = currentFingerprintLists(),
): Promise<ExportFingerprint> {
  await setStableTextFormat(tx);
  const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
  const takenAt = clock!.now;
  const auditFrom = new Date(takenAt.getTime() - AUDIT_WINDOW_MINUTES * 60_000);
  const tables: Record<string, TableFingerprint> = {};
  const { tables: chosen, skipped } = fingerprintColumns(await catalogColumns(tx), lists);
  for (const [table, { columns, types }] of chosen) {
    const expressions = expressionsOf(table, columns, lists);
    const { rows, md5 } = await digest(
      tx,
      table,
      columns,
      expressions,
      tenantId,
      table === 'audit_events' ? auditFrom : null,
    );
    tables[table] = { columns, types, rows, md5, ...(Object.keys(expressions).length > 0 ? { expressions } : {}) };
  }
  const edge = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM audit_events
    WHERE tenant_id = ${tenantId}::uuid AND occurred_at >= ${auditFrom} ORDER BY id`;
  const held = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM held_message_events
    WHERE tenant_id = ${tenantId}::uuid AND kind = 'reply' AND reply = 'opt_out' ORDER BY id`;
  return {
    version: FINGERPRINT_VERSION,
    takenAt: takenAt.toISOString(),
    auditFrom: auditFrom.toISOString(),
    tables,
    auditEdge: edge.map((e) => e.id),
    skippedTables: skipped.sort(),
    allowedActions: [...lists.allowedActions].sort(),
    heldOptOuts: held.map((h) => h.id),
  };
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Refaz o resumo de cada tabela da impressão e diz o que mudou desde o arquivo. `bound` roda antes de cada consulta:
 * cada uma recebe o que falta do prazo da transação, e nenhuma passa do fim dela. Ver o comentário do módulo para a
 * diferença entre o lacre (`seal`, o padrão) e o começo da eliminação (`purge`).
 */
export async function compareFingerprint(
  tx: TenantTransactionClient,
  tenantId: string,
  fingerprint: ExportFingerprint,
  bound: StatementBound = () => Promise.resolve(),
  options: { mode?: 'seal' | 'purge'; lists?: FingerprintLists } = {},
): Promise<FingerprintDiff> {
  const purge = options.mode === 'purge';
  const lists = options.lists ?? currentFingerprintLists();
  await setStableTextFormat(tx);
  const auditFrom = new Date(fingerprint.auditFrom);
  await bound();
  const catalog = await catalogColumns(tx);
  const current = fingerprintColumns(catalog, lists).tables;
  const changed: string[] = [];
  const missing: string[] = [];
  const rows: Record<string, number> = {};
  for (const [table, before] of Object.entries(fingerprint.tables)) {
    // As expressões do dia (a impressão 2 não as gravava: as de hoje, que eram as mesmas). Só as conhecidas.
    const expressions = before.expressions ?? expressionsOf(table, before.columns, lists);
    const unknown = Object.entries(expressions).filter(([, e]) => !KNOWN_EXPRESSIONS.has(e));
    if (unknown.length > 0) {
      missing.push(...unknown.map(([c]) => `${table}.${c} (expressão desconhecida)`));
      changed.push(table);
      continue;
    }
    if (purge) {
      // Só o que a impressão gravou: cada coluna precisa existir; o tipo pode ter sido alargado (o resumo é do texto).
      const now = catalog.get(table);
      const gone = now ? before.columns.filter((c) => !now.columns.includes(c)).map((c) => `${table}.${c}`) : [table];
      if (gone.length > 0) {
        missing.push(...gone);
        changed.push(table);
        continue;
      }
    } else {
      // Estrutura estrita: coluna nova, sumida, renomeada ou com outro tipo recusa (o arquivo não teria o que ela guarda).
      const now = current.get(table);
      if (!now || !sameList(now.columns, before.columns) || !sameList(now.types, before.types)) {
        changed.push(table);
        continue;
      }
    }
    await bound();
    const again = await digest(
      tx,
      table,
      before.columns,
      expressions,
      tenantId,
      table === 'audit_events' ? auditFrom : null,
    );
    rows[table] = again.rows;
    if (again.rows !== before.rows || again.md5 !== before.md5) changed.push(table);
  }
  // Uma tabela nova desde o arquivo, com linha da rede, não está nele. Na eliminação, as tabelas que ficaram fora da
  // conferência no dia continuam fora.
  const skipped = new Set(purge && fingerprint.skippedTables ? fingerprint.skippedTables : []);
  const candidates = purge ? [...catalog.keys()].filter((t) => !skipped.has(t)) : [...current.keys()];
  for (const table of candidates) {
    if (table in fingerprint.tables) continue;
    await bound();
    const [row] = await tx.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*)::bigint AS n FROM ${quote(table)} WHERE tenant_id = $1::uuid`,
      tenantId,
    );
    const n = Number(row?.n ?? 0);
    rows[table] = n;
    if (n > 0) changed.push(table);
  }
  const allowed = new Set(fingerprint.allowedActions ?? lists.allowedActions);
  const edge = new Set(fingerprint.auditEdge);
  await bound();
  const after = await tx.$queryRaw<{ id: string; action: string }[]>`
    SELECT id::text AS id, action FROM audit_events
    WHERE tenant_id = ${tenantId}::uuid AND occurred_at >= ${auditFrom}`;
  const counts = new Map<string, number>();
  for (const { id, action } of after) {
    if (edge.has(id) || allowed.has(action)) continue;
    counts.set(action, (counts.get(action) ?? 0) + 1);
  }
  return {
    tables: [...new Set(changed)].sort(),
    missing: missing.sort(),
    actions: [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([action, count]) => ({ action, count })),
    rows,
  };
}
