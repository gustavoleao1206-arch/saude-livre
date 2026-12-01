import {
  CnpjSchema,
  normalizeCnpj,
  onlyDigits,
  SupplierCreateRequestSchema,
  type SupplierImportFieldWarning,
  type SupplierImportInvalidReason,
} from '@sl/contracts';
import type { z } from 'zod';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { columnKey } from '../patients/legacy-import/csv.js';

/**
 * A planilha de fornecedores (ADR-0033). Funções puras: nada de banco e nada de log; o resultado traz o cadastro a
 * criar (validado pelo mesmo esquema da API) ou o motivo da recusa, e os campos descartados, sempre como códigos.
 *
 * O formato que a rede usa é `Nome | telefone | E-mail | Nome | Razão Social | CNPJ`: o PRIMEIRO "Nome" é o contato
 * (representante) e o SEGUNDO é o nome fantasia. Também valem os cabeçalhos explícitos. A razão social e o CNPJ são
 * obrigatórios; o resto, quando inválido, fica de fora e o fornecedor entra sem ele.
 */

export type SupplierCreateInput = z.output<typeof SupplierCreateRequestSchema>;
type Field = 'cnpj' | 'corporateName' | 'tradeName' | 'contactName' | 'contactEmail' | 'contactPhone';
export type SupplierColumns = Readonly<Partial<Record<Field, number>>>;

/** Cabeçalhos explícitos, pela chave sem acento e minúscula. */
const ALIASES: Readonly<Record<string, Field>> = {
  cnpj: 'cnpj',
  'cnpj do fornecedor': 'cnpj',
  'razao social': 'corporateName',
  'nome empresarial': 'corporateName',
  'nome fantasia': 'tradeName',
  fantasia: 'tradeName',
  contato: 'contactName',
  'nome do contato': 'contactName',
  representante: 'contactName',
  'nome do representante': 'contactName',
  telefone: 'contactPhone',
  'telefone do contato': 'contactPhone',
  fone: 'contactPhone',
  celular: 'contactPhone',
  whatsapp: 'contactPhone',
  'e-mail': 'contactEmail',
  email: 'contactEmail',
  'e mail': 'contactEmail',
  'e-mail do contato': 'contactEmail',
};

/** Nome da coluna para as mensagens (nunca o texto que veio no arquivo). */
const LABELS: Readonly<Record<Field, string>> = {
  cnpj: 'CNPJ',
  corporateName: 'Razão social',
  tradeName: 'Nome fantasia',
  contactName: 'Contato',
  contactEmail: 'E-mail',
  contactPhone: 'Telefone',
};

const FORMAT_HINT =
  'O formato aceito é "Nome | telefone | E-mail | Nome | Razão Social | CNPJ" (o primeiro "Nome" é o contato e o ' +
  'segundo, o nome fantasia), ou com os cabeçalhos "Contato", "Nome fantasia", "Razão social", "CNPJ", "Telefone" ' +
  'e "E-mail".';

/** As colunas da planilha pelo cabeçalho; sem CNPJ ou razão social, ou com coluna repetida, `header_invalid`. */
export function supplierColumns(header: readonly string[]): SupplierColumns {
  const columns: Partial<Record<Field, number>> = {};
  const names: number[] = [];
  header.forEach((raw, index) => {
    const key = columnKey(raw).replace(/[\s.:*]+$/, '');
    if (key === 'nome') {
      names.push(index);
      return;
    }
    const field = ALIASES[key];
    if (!field) return;
    if (columns[field] !== undefined) {
      throw new ProblemException('data_import.header_invalid', {
        detail: `A coluna "${LABELS[field]}" aparece mais de uma vez. ${FORMAT_HINT}`,
      });
    }
    columns[field] = index;
  });
  // "Nome", na ordem: o contato e depois o nome fantasia (o que o cabeçalho explícito ainda não deu).
  for (const index of names) {
    if (columns.contactName === undefined) columns.contactName = index;
    else if (columns.tradeName === undefined) columns.tradeName = index;
  }
  const missing = (['cnpj', 'corporateName'] as const).filter((f) => columns[f] === undefined).map((f) => LABELS[f]);
  if (missing.length > 0) {
    throw new ProblemException('data_import.header_invalid', {
      detail: `Faltam as colunas ${missing.join(' e ')}. ${FORMAT_HINT}`,
    });
  }
  return columns;
}

/** CNPJ com os zeros à esquerda que o Excel tira; outro texto vira nulo. */
export function supplierCnpj(raw: string): string | null {
  let value = normalizeCnpj(raw.trim());
  if (/^\d+$/.test(value) && value.length >= 8 && value.length < 14) value = value.padStart(14, '0');
  const parsed = CnpjSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** O primeiro telefone da célula ("(82) 3333-4444 / 98888-7777"), sem o 0 da operadora; com 55, vira +55. */
export function supplierPhone(raw: string): string {
  const first = raw.split(/\s*(?:[/;,|]|\be\b|\bou\b)\s*/i).find((p) => p.trim() !== '') ?? '';
  const piece = first.trim();
  if (piece.startsWith('+')) return piece;
  const digits = onlyDigits(piece).replace(/^0+/, '');
  if (!digits) return piece;
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) return `+${digits}`;
  return digits;
}

export interface SupplierRow {
  readonly line: number;
  /** CNPJ normalizado (nulo quando ausente ou inválido). */
  readonly cnpj: string | null;
  /** O corpo do cadastro, já validado pelo esquema da API; nulo quando a linha fica de fora. */
  readonly input: SupplierCreateInput | null;
  readonly invalid: SupplierImportInvalidReason | null;
  readonly warnings: SupplierImportFieldWarning[];
}

const shape = SupplierCreateRequestSchema.shape;

/** Uma linha da planilha no corpo do cadastro do fornecedor. */
export function mapSupplierRow(line: number, cells: readonly string[], columns: SupplierColumns): SupplierRow {
  const get = (field: Field) => {
    const index = columns[field];
    return index === undefined ? '' : (cells[index] ?? '').trim();
  };
  const warnings: SupplierImportFieldWarning[] = [];
  const optional = <T>(raw: string, warning: SupplierImportFieldWarning, parse: (v: string) => T | null): T | null => {
    if (!raw) return null;
    const value = parse(raw);
    if (value === null) warnings.push(warning);
    return value;
  };
  const tradeName = optional(get('tradeName'), 'nome_fantasia', (v) => shape.tradeName.safeParse(v).data ?? null);
  const contactName = optional(get('contactName'), 'contato', (v) => shape.contactName.safeParse(v).data ?? null);
  const contactEmail = optional(get('contactEmail'), 'email', (v) => shape.contactEmail.safeParse(v).data ?? null);
  const contactPhone = optional(
    get('contactPhone'),
    'telefone',
    (v) => shape.contactPhone.safeParse(supplierPhone(v)).data ?? null,
  );

  const out = (invalid: SupplierImportInvalidReason, cnpj: string | null = null): SupplierRow => ({
    line,
    cnpj,
    input: null,
    invalid,
    warnings,
  });
  const cnpjRaw = get('cnpj');
  if (!cnpjRaw) return out('cnpj_ausente');
  const cnpj = supplierCnpj(cnpjRaw);
  if (!cnpj) return out('cnpj_invalido');
  const corporateRaw = get('corporateName');
  if (!corporateRaw) return out('razao_social_ausente', cnpj);
  const corporateName = shape.corporateName.safeParse(corporateRaw);
  if (!corporateName.success) return out('razao_social_invalida', cnpj);
  const input = SupplierCreateRequestSchema.parse({
    cnpj,
    corporateName: corporateName.data,
    tradeName,
    contactName,
    contactEmail,
    contactPhone,
  });
  return { line, cnpj, input, invalid: null, warnings };
}
