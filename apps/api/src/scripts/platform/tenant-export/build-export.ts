import { createHash } from 'node:crypto';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import {
  type ColumnInfo,
  type ColumnPlan,
  EXCLUDED_COLUMNS,
  EXCLUDED_TABLES,
  type Openers,
  planColumns,
} from './export-catalog.js';
import { ZipAesWriter, type ZipSink } from './zip-aes.js';

/**
 * Monta a exportação completa de uma rede (ADR-0027) dentro de UMA transação do comando da plataforma (papel de
 * migração, `app.tenant_id` da rede, REPEATABLE READ): todas as tabelas saem do mesmo retrato do banco.
 *
 * - Cada tabela vira `dados/<tabela>.csv` (RFC 4180: vírgula, CRLF, UTF-8; todo valor não nulo entre aspas e o nulo
 *   como campo vazio, a convenção do `COPY ... CSV` do PostgreSQL). Os valores saem no formato de texto do PostgreSQL
 *   (datas em ISO 8601 UTC, números exatos, JSON como texto).
 * - As colunas cifradas saem abertas (CPF, CNS, chave PIX, motivos, XML da nota); segredos e controles técnicos ficam
 *   de fora (`export-catalog.ts`), e a lista vai no `manifesto.json` e no `LEIA-ME.txt`.
 * - O ZIP vai cifrado, em pedaços, para `tenant_export_chunks` na mesma transação: se algo falhar, nada fica gravado.
 */

/** Tamanho dos pedaços gravados no banco (a entrega lê um pedaço por vez). */
export const CHUNK_BYTES = 1024 * 1024;
/** Linhas lidas de cada vez pelo cursor. */
const FETCH_ROWS = 1000;
/** Texto acumulado antes de entregar ao ZIP. */
const WRITE_BATCH = 256 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class ExportDecryptError extends Error {
  override readonly name = 'ExportDecryptError';
}

/** Pedaços do ZIP no banco: cada cabeçalho de arquivo num pedaço próprio, reescrito com os tamanhos no fim. */
class ChunkSink implements ZipSink {
  private seq = 0;
  private pending: Buffer[] = [];
  private pendingBytes = 0;

  constructor(
    private readonly tx: TenantTransactionClient,
    private readonly tenantId: string,
    private readonly exportId: string,
  ) {}

  get chunks(): number {
    return this.seq;
  }

  private async insert(bytes: Buffer): Promise<number> {
    const seq = this.seq++;
    await this.tx.$executeRaw`
      INSERT INTO tenant_export_chunks (tenant_id, export_id, seq, data)
      VALUES (${this.tenantId}::uuid, ${this.exportId}::uuid, ${seq}, ${new Uint8Array(bytes)})`;
    return seq;
  }

  async flush(): Promise<void> {
    if (this.pendingBytes === 0) return;
    const bytes = Buffer.concat(this.pending);
    this.pending = [];
    this.pendingBytes = 0;
    for (let at = 0; at < bytes.length; at += CHUNK_BYTES) await this.insert(bytes.subarray(at, at + CHUNK_BYTES));
  }

  async append(bytes: Buffer): Promise<void> {
    this.pending.push(Buffer.from(bytes));
    this.pendingBytes += bytes.length;
    if (this.pendingBytes >= CHUNK_BYTES) await this.flush();
  }

  async appendHeader(bytes: Buffer): Promise<number> {
    await this.flush();
    return this.insert(bytes);
  }

  async rewriteHeader(ref: number, bytes: Buffer): Promise<void> {
    const updated = await this.tx.$executeRaw`
      UPDATE tenant_export_chunks SET data = ${new Uint8Array(bytes)}
      WHERE export_id = ${this.exportId}::uuid AND seq = ${ref} AND octet_length(data) = ${bytes.length}`;
    if (updated !== 1) throw new Error('Cabeçalho do ZIP não reescrito');
  }

  /** SHA-256 do ZIP como ficou gravado (relido do banco, na ordem). */
  async sha256(): Promise<string> {
    const hash = createHash('sha256');
    for (let from = 0; from < this.seq; from += 16) {
      const rows = await this.tx.$queryRaw<{ data: Uint8Array }[]>`
        SELECT data FROM tenant_export_chunks
        WHERE export_id = ${this.exportId}::uuid AND seq >= ${from} AND seq < ${from + 16} ORDER BY seq`;
      for (const row of rows) hash.update(row.data);
    }
    return hash.digest('hex');
  }
}

interface TableDescription {
  readonly table: string;
  readonly columns: ColumnInfo[];
  readonly primaryKey: string[];
}

/** As tabelas da rede: toda tabela com `tenant_id` (sem partições) e a própria `tenants`. */
async function describeTables(tx: TenantTransactionClient): Promise<TableDescription[]> {
  const columns = await tx.$queryRaw<{ table: string; column: string; type: string }[]>`
    SELECT c.relname AS "table", a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS "type"
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
      AND (c.relname = 'tenants' OR EXISTS (
        SELECT 1 FROM pg_attribute t WHERE t.attrelid = c.oid AND t.attname = 'tenant_id' AND NOT t.attisdropped))
    ORDER BY c.relname, a.attnum`;
  const keys = await tx.$queryRaw<{ table: string; column: string }[]>`
    SELECT c.relname AS "table", a.attname AS "column"
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (i.indkey)
    WHERE n.nspname = 'public' AND i.indisprimary
    ORDER BY c.relname, array_position(i.indkey::int2[], a.attnum)`;
  const byTable = new Map<string, TableDescription>();
  for (const row of columns) {
    let entry = byTable.get(row.table);
    if (!entry) {
      entry = { table: row.table, columns: [], primaryKey: [] };
      byTable.set(row.table, entry);
    }
    entry.columns.push({ name: row.column, type: row.type });
  }
  for (const key of keys) byTable.get(key.table)?.primaryKey.push(key.column);
  return [...byTable.values()];
}

const ident = (name: string): string => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Identificador inesperado: ${name}`);
  return `"${name}"`;
};

const csvCell = (value: string | null): string => (value === null ? '' : `"${value.replaceAll('"', '""')}"`);
const csvLine = (values: readonly (string | null)[]): string => `${values.map(csvCell).join(',')}\r\n`;

export interface ExportedTable {
  readonly table: string;
  readonly file: string;
  readonly rows: number;
  readonly sha256: string;
  readonly columns: { name: string; type: string; opened?: true }[];
  readonly excludedColumns: { name: string; reason: string }[];
}

export interface BuildExportInput {
  readonly tenant: { id: string; name: string; slug: string };
  readonly exportId: string;
  readonly requested: { at: Date; by: { id: string; name: string } };
  readonly password: string;
  readonly openers: Openers;
  readonly now: Date;
}

export interface BuildExportResult {
  readonly bytes: number;
  readonly chunks: number;
  readonly sha256: string;
  readonly tables: ExportedTable[];
  readonly rows: number;
}

/** As tabelas do envio à RNDS com texto cifrado para o paciente: o vínculo vem da aplicação. */
const RNDS_TABLES: ReadonlySet<string> = new Set(['rnds_outbox', 'rnds_events', 'rnds_versions']);

/** Uma tabela para o CSV, pelo cursor (memória limitada), com as colunas cifradas abertas. */
async function exportTable(
  tx: TenantTransactionClient,
  zip: ZipAesWriter,
  input: BuildExportInput,
  description: TableDescription,
  plan: ColumnPlan[],
): Promise<{ rows: number; sha256: string }> {
  const tenantId = input.tenant.id;
  if (!UUID.test(tenantId)) throw new Error('Rede inválida');
  const needed = new Set(plan.flatMap((c) => c.decrypt?.needs ?? []));
  const selects = [
    ...plan.map((c, i) => (c.decrypt ? `${ident(c.source)} AS "c${i}"` : `${ident(c.source)}::text AS "c${i}"`)),
    ...[...needed].map((name) => {
      // A fila guarda só o id da aplicação. Deriva o dado associado no mesmo cursor, sem coluna extra no CSV.
      if (RNDS_TABLES.has(description.table) && name === 'patient_person_id') {
        const table = ident(description.table);
        return `(SELECT a.patient_person_id::text FROM vaccine_applications a
                  WHERE a.tenant_id = ${table}.tenant_id AND a.id = ${table}.application_id)
                AS "n_patient_person_id"`;
      }
      return `${ident(name)}::text AS ${ident(`n_${name}`)}`;
    }),
  ];
  const filter = description.table === 'tenants' ? `"id" = '${tenantId}'` : `"tenant_id" = '${tenantId}'`;
  const order = description.primaryKey.length > 0 ? ` ORDER BY ${description.primaryKey.map(ident).join(', ')}` : '';
  // A rede vem do pedido (uuid conferido acima) e os nomes vêm do catálogo do banco (conferidos por `ident`).
  await tx.$executeRawUnsafe(
    `DECLARE sl_export_cursor NO SCROLL CURSOR FOR SELECT ${selects.join(', ')} ` +
      `FROM ${ident(description.table)} WHERE ${filter}${order}`,
  );
  const hash = createHash('sha256');
  let buffer = '';
  const put = async (text: string) => {
    buffer += text;
    if (buffer.length >= WRITE_BATCH) {
      hash.update(buffer, 'utf8');
      await zip.write(buffer);
      buffer = '';
    }
  };
  await put(csvLine(plan.map((c) => c.as)));
  let rows = 0;
  for (;;) {
    const batch = await tx.$queryRawUnsafe<Record<string, unknown>[]>(
      `FETCH FORWARD ${FETCH_ROWS} FROM sl_export_cursor`,
    );
    if (batch.length === 0) break;
    for (const row of batch) {
      const needs = Object.fromEntries([...needed].map((name) => [name, row[`n_${name}`]]));
      const values = plan.map((c, i) => {
        const value = row[`c${i}`];
        if (value === null || value === undefined) return null;
        // Tudo o que não é cifrado vem do banco já como texto (`::text` na consulta).
        if (!c.decrypt) return value as string;
        try {
          return c.decrypt.open(input.openers, tenantId, needs, value as Uint8Array);
        } catch {
          // Sem o valor certo não há exportação completa: o motivo comum é a chave do servidor diferente da gravação.
          throw new ExportDecryptError(
            `Não foi possível abrir ${description.table}.${c.source} (confira a DATA_ENCRYPTION_KEY do servidor). ` +
              'Nada foi gerado.',
          );
        }
      });
      await put(csvLine(values));
      rows++;
    }
  }
  await tx.$executeRawUnsafe('CLOSE sl_export_cursor');
  if (buffer) {
    hash.update(buffer, 'utf8');
    await zip.write(buffer);
  }
  return { rows, sha256: hash.digest('hex') };
}

/** Monta o ZIP cifrado da rede nos pedaços do pedido. Chamada dentro da transação do comando, com a rede ativa. */
export async function buildTenantExport(
  tx: TenantTransactionClient,
  input: BuildExportInput,
): Promise<BuildExportResult> {
  // Formatos fixos de texto, iguais em qualquer servidor.
  await tx.$executeRawUnsafe(`SET LOCAL TimeZone = 'UTC'`);
  await tx.$executeRawUnsafe(`SET LOCAL DateStyle = 'ISO, YMD'`);
  await tx.$executeRawUnsafe(`SET LOCAL IntervalStyle = 'iso_8601'`);

  const descriptions = await describeTables(tx);
  const exported = descriptions.filter((d) => !(d.table in EXCLUDED_TABLES));
  // Toda a classificação é conferida antes de gravar o primeiro byte.
  const plans = new Map(exported.map((d) => [d.table, planColumns(d.table, d.columns)]));

  const sink = new ChunkSink(tx, input.tenant.id, input.exportId);
  const zip = new ZipAesWriter(sink, input.password, input.now);
  const tables: ExportedTable[] = [];
  for (const description of exported) {
    const plan = plans.get(description.table)!;
    const file = `dados/${description.table}.csv`;
    await zip.start(file);
    const { rows, sha256 } = await exportTable(tx, zip, input, description, plan);
    await zip.end();
    tables.push({
      table: description.table,
      file,
      rows,
      sha256,
      columns: plan.map((c) => ({ name: c.as, type: c.type, ...(c.decrypt ? { opened: true as const } : {}) })),
      excludedColumns: description.columns
        .filter((c) => `${description.table}.${c.name}` in EXCLUDED_COLUMNS)
        .map((c) => ({ name: c.name, reason: EXCLUDED_COLUMNS[`${description.table}.${c.name}`]! })),
    });
  }
  const excludedTables = descriptions
    .filter((d) => d.table in EXCLUDED_TABLES)
    .map((d) => ({ tabela: d.table, motivo: EXCLUDED_TABLES[d.table]! }));
  const rows = tables.reduce((sum, t) => sum + t.rows, 0);

  await zip.start('manifesto.json');
  await zip.write(`${JSON.stringify(manifest(input, tables, excludedTables), null, 2)}\n`);
  await zip.end();
  await zip.start('LEIA-ME.txt');
  await zip.write(readme(input, tables, excludedTables, rows));
  await zip.end();
  const bytes = await zip.finish();
  await sink.flush();
  return { bytes, chunks: sink.chunks, sha256: await sink.sha256(), tables, rows };
}

function manifest(
  input: BuildExportInput,
  tables: readonly ExportedTable[],
  excludedTables: readonly { tabela: string; motivo: string }[],
) {
  return {
    formato: 'saude-livre-crm/exportacao-da-rede/1',
    rede: { id: input.tenant.id, nome: input.tenant.name, identificador: input.tenant.slug },
    geradaEm: input.now.toISOString(),
    pedido: {
      id: input.exportId,
      pedidoEm: input.requested.at.toISOString(),
      pedidoPor: input.requested.by,
    },
    csv: {
      codificacao: 'UTF-8 (sem BOM)',
      separador: ',',
      fimDeLinha: 'CRLF',
      texto: 'todo valor entre aspas duplas; aspas dentro do valor viram duas aspas',
      nulo: 'campo vazio, sem aspas (texto vazio é "")',
      valores:
        'formato de texto do PostgreSQL: datas e horas em ISO 8601 UTC, números exatos com ponto, JSON como texto',
    },
    tabelas: tables.map((t) => ({
      tabela: t.table,
      arquivo: t.file,
      linhas: t.rows,
      sha256: t.sha256,
      colunas: t.columns.map((c) => ({ nome: c.name, tipo: c.type, ...(c.opened ? { abertaDaCifra: true } : {}) })),
      colunasForaDaExportacao: t.excludedColumns.map((c) => ({ nome: c.name, motivo: c.reason })),
    })),
    tabelasForaDaExportacao: excludedTables,
  };
}

function readme(
  input: BuildExportInput,
  tables: readonly ExportedTable[],
  excludedTables: readonly { tabela: string; motivo: string }[],
  rows: number,
): string {
  const opened = tables.flatMap((t) => t.columns.filter((c) => c.opened).map((c) => `${t.table}.${c.name}`));
  const excludedColumns = tables.flatMap((t) => t.excludedColumns.map((c) => `${t.table}.${c.name} — ${c.reason}`));
  const lines = [
    'EXPORTAÇÃO COMPLETA DA REDE — SAÚDE LIVRE CRM',
    '',
    `Rede: ${input.tenant.name} (${input.tenant.slug})`,
    `Gerada em: ${input.now.toISOString()} (UTC)`,
    `Pedida em: ${input.requested.at.toISOString()} (UTC), por ${input.requested.by.name}`,
    `Tabelas: ${tables.length} · linhas: ${rows}`,
    '',
    'ATENÇÃO: este arquivo tem dados pessoais e de saúde (LGPD, art. 11). A rede é a controladora desses dados.',
    'Guarde-o em local protegido, fora de pastas sincronizadas e de e-mail, e apague as cópias que não forem mais',
    'necessárias. A senha do ZIP foi entregue por outro canal (telefone ou pessoalmente) e não fica gravada no sistema.',
    '',
    'COMO ABRIR',
    '- O ZIP usa cifragem AES-256. Abra com o 7-Zip (Windows e Linux, gratuito), o Keka ou o The Unarchiver (macOS).',
    '  O explorador de arquivos do Windows pode não abrir ZIP com AES-256.',
    '- Os arquivos da pasta "dados" são CSV (um por tabela), em UTF-8, separados por vírgula, todo valor entre aspas.',
    '  No Excel, use Dados > Obter Dados > De Texto/CSV (origem UTF-8, delimitador vírgula), em vez de abrir o arquivo',
    '  com dois cliques: o assistente não interpreta fórmulas que alguém tenha digitado num campo de texto.',
    '- Campo vazio sem aspas é nulo; "" é texto vazio. O manifesto.json descreve cada coluna e traz o SHA-256 de cada',
    '  arquivo, para conferir a integridade.',
    '- Para carregar num banco PostgreSQL: COPY <tabela> FROM <arquivo> WITH (FORMAT csv, HEADER true).',
    '',
    'O QUE O WHATSAPP MANDOU DEPOIS DO COMEÇO DO ENCERRAMENTO (dados/held_message_events.csv)',
    '- Desde o começo do encerramento da rede, o que o WhatsApp manda não entra nas tabelas da agenda: fica guardado',
    '  nesta tabela. Cada linha é um evento de uma mensagem do serviço já enviada (message_id): a situação (kind =',
    '  delivered, read ou failed) ou uma resposta da pessoa (kind = reply), com o tipo em reply: confirm (confirmou o',
    '  horário), reschedule (pediu para remarcar), other (outra resposta) ou opt_out (SAIR: a pessoa NÃO QUER MAIS',
    '  receber as mensagens do serviço; é uma oposição, LGPD art. 18 §2, e deve ser registrada no sistema que a rede',
    '  usar daqui em diante). As oposições também vão num adendo próprio da plataforma antes da eliminação dos dados.',
    '- Numa rede que não está em encerramento, a tabela fica vazia.',
    '',
    'ABERTOS DA CIFRA (no sistema ficam cifrados; aqui saem legíveis)',
    ...opened.map((c) => `- ${c}`),
    '',
    'FORA DA EXPORTAÇÃO (segredos de acesso e controles técnicos, sem valor para a rede)',
    ...excludedTables.map((t) => `- tabela ${t.tabela} — ${t.motivo}`),
    ...excludedColumns.map((c) => `- coluna ${c}`),
    '',
  ];
  return lines.join('\r\n');
}
