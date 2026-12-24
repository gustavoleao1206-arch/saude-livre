import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { Env } from '../config/env.js';
import { ProblemException } from '../errors/problem.exception.js';
import { isUuid } from '../tenancy/tenant-context.js';

/**
 * Cursores opacos da paginação por chave (keyset), M01 4: `?cursor=&limit=` → `{ items, nextCursor }`.
 *
 * - Listas ordenadas por nome (usuários, unidades, CNPJs pela razão social): o cursor guarda a
 *   POSIÇÃO do último item da página — `(nome, id)` como estavam na resposta — e a página
 *   seguinte começa em `(nome, id) > (nome do cursor, id do cursor)`, sem reler o registro.
 *   Renomear (ou tirar do alcance do gerente) o último item entre as páginas não faz a lista
 *   saltar nem repetir os demais. Como o nome é dado pessoal (CLAUDE.md 5: nunca em URL), o
 *   cursor é CIFRADO (AES-256-GCM, chave derivada do `DATA_ENCRYPTION_KEY` por HKDF) e preso à
 *   lista, ao tenant e ao usuário que o recebeu (dados associados): não se lê, não se forja e não
 *   vale em outra lista, rede ou sessão de outra pessoa. Até 2048 caracteres (`CursorSchema`).
 * - Auditoria: base64url de `["audit", occurred_at com microssegundos, id]` — a página seguinte é
 *   exata mesmo para eventos no mesmo milissegundo, e o livro-razão é imutável.
 *
 * Cursor malformado, alterado, de outro tipo, lista, tenant ou usuário → `validation_failed` em `cursor`.
 */
export type CursorKind = 'audit';
/** Listas ordenadas por nome; o cursor de uma não vale na outra. */
export type NameCursorList =
  | 'users'
  | 'units'
  | 'legal_entities'
  | 'vaccines'
  | 'vaccine_products'
  // (ADR-0054 §11)
  | 'consumables'
  | 'consumable_movements'
  | 'suppliers'
  | 'purchase_orders'
  // (ADR-0045 etapa 3)
  | 'purchase_quotes'
  | 'stock_balances'
  | 'stock_movements'
  | 'stock_receipts'
  | 'stock_requests'
  | 'stock_blocks'
  | 'stock_open_vials'
  | 'stock_transfers'
  | 'stock_recalls'
  | 'stock_inventories'
  | 'temperature_readings'
  | 'sale_services'
  | 'sale_price_history'
  | 'finance_openings'
  | 'cash_sessions'
  | 'cash_transfers'
  | 'cash_reversal_requests'
  | 'finance_recurring_payables'
  | 'sales'
  | 'sale_requests'
  | 'sale_refunds'
  | 'dose_entitlements'
  // (ADR-0068) Central de Vacinação: a fila, o histórico, os retornos e as reações.
  | 'vaccination_doses'
  | 'vaccination_applications'
  | 'vaccination_returns'
  | 'adverse_events'
  // (ADR-0074) A fila por atendimento e os lançamentos do faturamento das doses.
  | 'vaccination_attendances'
  | 'vaccination_revenue'
  | 'client_companies'
  | 'company_contracts'
  // (ADR-0067)
  | 'company_contract_imports'
  | 'finance_titles'
  | 'finance_transfers'
  | 'finance_movements'
  | 'fiscal_documents'
  // ADR-0050: as notas buscadas no Ambiente Nacional.
  | 'fiscal_distribution_notes'
  // ADR-0054: as notas de entrada em XML.
  | 'nfe_documents'
  // ADR-0054 §14: os créditos de CBS e IBS.
  | 'fiscal_credits'
  // ADR-0055: o adiantamento de clientes e a antecipação de CBS e IBS, venda a venda.
  | 'customer_advances'
  // ADR-0064: o adiantamento por cliente e os lançamentos do fluxo de caixa.
  | 'customer_advance_customers'
  | 'finance_cash_movements'
  | 'fiscal_advance_taxes'
  | 'vaccine_packages'
  | 'crm_contact_list'
  | 'crm_contacts'
  | 'official_records'
  // ADR-0066: o envio ao DATASUS por aplicação (a posição leva a prioridade e o prazo).
  | 'official_record_applications'
  // M10c (ADR-0030): o extrato e os fechamentos do acerto entre CNPJs.
  | 'intercompany_entries'
  | 'intercompany_closings'
  // ADR-0045 etapa 4: as ocorrências do equipamento e os descartes.
  | 'cold_equipment_events'
  | 'stock_disposals'
  // (0.57.0) O cadastro pendente do saldo inicial.
  | 'stock_pending_items'
  // ADR-0045 etapa 5: as execuções das rotinas, os relatórios programados e o histórico das movimentações.
  | 'stock_routine_runs'
  | 'stock_scheduled_reports'
  | 'stock_audit_movements'
  // ADR-0056: o diário contábil e as perdas de vacina.
  | 'accounting_entries'
  | 'accounting_losses'
  // ADR-0058: os bens do imobilizado.
  | 'accounting_fixed_assets'
  // ADR-0059: os extratos, os lançamentos do banco, os do CRM sem o par e as despesas sem documento.
  | 'bank_statements'
  | 'bank_lines'
  | 'bank_movements'
  | 'missing_documents'
  // ADR-0060: o catálogo por vacina e por apresentação (a posição leva a ordem escolhida).
  | 'catalog_vaccines'
  | 'catalog_products';
/** A quem o cursor foi entregue (tenant e usuário da sessão). */
export interface CursorOwner {
  readonly tenantId: string;
  readonly userId: string;
}
/** Posição do último item de uma página ordenada por nome. */
export interface NamePosition {
  readonly name: string;
  readonly id: string;
}

const INVALID = 'Cursor inválido';
/** `occurred_at` em UTC como o Postgres formata (`to_char(... 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`). */
const MICRO_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

export const invalidCursor = (): ProblemException =>
  new ProblemException('validation_failed', { errors: [{ path: 'cursor', message: INVALID }] });

export function encodeCursor(kind: CursorKind, values: readonly string[]): string {
  return Buffer.from(JSON.stringify([kind, ...values]), 'utf8').toString('base64url');
}

function decode(cursor: string, kind: CursorKind, arity: number): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  if (!Array.isArray(parsed) || parsed.length !== arity + 1 || parsed[0] !== kind) throw invalidCursor();
  const values = parsed.slice(1);
  if (!values.every((v): v is string => typeof v === 'string')) throw invalidCursor();
  return values;
}

/** Cursor da auditoria: `occurred_at` (microssegundos, UTC) e `id` do último evento. */
export function decodeAuditCursor(cursor: string): { occurredAt: string; id: string } {
  const [occurredAt, id] = decode(cursor, 'audit', 2);
  if (!occurredAt || !MICRO_ISO.test(occurredAt) || Number.isNaN(Date.parse(occurredAt)) || !isUuid(id)) {
    throw invalidCursor();
  }
  return { occurredAt, id };
}

/** Versão do formato no primeiro byte (troca de chave ou de formato no futuro). */
const NAME_CURSOR_VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 1 + NONCE_BYTES + TAG_BYTES;
/** Separação de domínio: a chave dos cursores nunca é a mesma dos segredos TOTP. */
const HKDF_INFO = 'sl:pagination-cursor:v1';

const aadOf = (list: NameCursorList, owner: CursorOwner): Buffer =>
  Buffer.from(`sl-cursor:v${NAME_CURSOR_VERSION}:${list}:${owner.tenantId}:${owner.userId}`, 'utf8');

/**
 * Cursores cifrados das listas por nome. Formato (base64url):
 * `versão(1) | nonce(12) | tag(16) | AES-256-GCM(JSON [nome, id])`, com dados associados
 * `lista:tenant:usuário`.
 */
export class CursorCodec {
  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new Error('A chave dos cursores precisa de 32 bytes');
  }

  /** Chave própria dos cursores, derivada do `DATA_ENCRYPTION_KEY` (HKDF-SHA256). */
  static fromEnv(env: Pick<Env, 'DATA_ENCRYPTION_KEY'>): CursorCodec {
    const master = Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64');
    return new CursorCodec(Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), HKDF_INFO, 32)));
  }

  encodeName(list: NameCursorList, owner: CursorOwner, position: NamePosition): string {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(aadOf(list, owner));
    const plaintext = Buffer.from(JSON.stringify([position.name, position.id]), 'utf8');
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([Buffer.from([NAME_CURSOR_VERSION]), nonce, cipher.getAuthTag(), encrypted]).toString(
      'base64url',
    );
  }

  decodeName(list: NameCursorList, owner: CursorOwner, cursor: string): NamePosition {
    const blob = Buffer.from(cursor, 'base64url');
    if (blob.length <= HEADER_BYTES || blob[0] !== NAME_CURSOR_VERSION) throw invalidCursor();
    let parsed: unknown;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, blob.subarray(1, 1 + NONCE_BYTES));
      decipher.setAAD(aadOf(list, owner));
      decipher.setAuthTag(blob.subarray(1 + NONCE_BYTES, HEADER_BYTES));
      const plaintext = Buffer.concat([decipher.update(blob.subarray(HEADER_BYTES)), decipher.final()]);
      parsed = JSON.parse(plaintext.toString('utf8'));
    } catch {
      throw invalidCursor();
    }
    if (!Array.isArray(parsed) || parsed.length !== 2) throw invalidCursor();
    const [name, id] = parsed as unknown[];
    if (typeof name !== 'string' || !isUuid(id)) throw invalidCursor();
    return { name, id: id.toLowerCase() };
  }
}

/**
 * Corta a página: a consulta busca `limit + 1` linhas; se veio a linha extra, há próxima página
 * e o cursor aponta para o último item devolvido.
 */
export function pageFrom<T>(
  rows: readonly T[],
  limit: number,
  cursorOf: (last: T) => string,
): { items: T[]; nextCursor: string | null } {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last !== undefined ? cursorOf(last) : null };
}
