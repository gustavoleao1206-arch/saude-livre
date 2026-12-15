import { centsToMoney, percentOfCents, percentToBasisPoints, basisPointsToPercent } from './money.js';

/*
 * Descrição automática da NFS-e (0.60.0, ADR-0049). Funções puras, as mesmas na API (a nota) e na tela (a prévia):
 * - a descrição sai dos itens reais da venda, com o lote e a validade só quando a aplicação está registrada (nunca um
 *   lote inventado ou "planejado");
 * - o modelo é por CNPJ, com variáveis `{{...}}` e interruptores por campo; um trecho cujo campo está desligado some
 *   inteiro (assim os dados pessoais e de saúde, desligados por padrão, nunca aparecem sem o administrador ligar);
 * - a soma das linhas tem de fechar com o valor da nota; acima do limite do leiaute (xDescServ, 2.000 caracteres) sai
 *   a versão compacta e, se ainda não couber, as vacinas vão para as informações complementares (xInfComp, também
 *   2.000). Nada é cortado em silêncio: se nem assim couber, a nota não sai e o erro diz por quê.
 * Custos de aquisição, margens e dados internos do estoque não existem na entrada: não há como irem para a nota.
 */

/** Tamanho máximo de xDescServ e de xInfComp no leiaute nacional v1.01 (TSDesc2000 e TSDescInfCompl). */
export const FISCAL_DESCRIPTION_MAX_LENGTH = 2000;
export const FISCAL_ADDITIONAL_INFO_MAX_LENGTH = 2000;
/** Tamanho máximo dos modelos gravados. */
export const FISCAL_NOTE_TEMPLATE_MAX_LENGTH = 1000;
export const FISCAL_ITEM_TEMPLATE_MAX_LENGTH = 600;

/** Texto inicial padrão do serviço (o que a configuração já usava). */
export const FISCAL_DEFAULT_SERVICE_DESCRIPTION = 'Serviços de vacinação e imunização humana – aplicação de vacinas';

export const FISCAL_DESCRIPTION_FIELDS = [
  'service_description',
  'vaccine_name',
  'quantity',
  'lot',
  'expiry',
  'unit_price',
  'item_total',
  'manufacturer',
  'application_date',
  'patient_name',
  'patient_cpf',
  'patient_birth_date',
] as const;
export type FiscalDescriptionField = (typeof FISCAL_DESCRIPTION_FIELDS)[number];

export const FISCAL_DESCRIPTION_FIELD_LABELS: Record<FiscalDescriptionField, string> = {
  service_description: 'Descrição padrão do serviço',
  vaccine_name: 'Nome da vacina',
  quantity: 'Quantidade de doses',
  lot: 'Número do lote',
  expiry: 'Data de validade',
  unit_price: 'Valor unitário',
  item_total: 'Valor total do item',
  manufacturer: 'Fabricante',
  application_date: 'Data de aplicação',
  patient_name: 'Nome do paciente',
  patient_cpf: 'CPF do paciente',
  patient_birth_date: 'Data de nascimento do paciente',
};

/** Ligados por padrão (pedido do proprietário, 15/12/2026). */
export const FISCAL_DESCRIPTION_DEFAULT_FIELDS: readonly FiscalDescriptionField[] = [
  'service_description',
  'vaccine_name',
  'quantity',
  'lot',
  'expiry',
  'unit_price',
  'item_total',
];

/**
 * Dados pessoais e de saúde (LGPD, art. 5º, I e II, e art. 6º, III: necessidade e minimização). Desligados por padrão;
 * ligar fica na auditoria e a tela avisa que vão para um documento fiscal entregue ao tomador e ao fisco.
 */
export const FISCAL_DESCRIPTION_SENSITIVE_FIELDS: readonly FiscalDescriptionField[] = [
  'application_date',
  'patient_name',
  'patient_cpf',
  'patient_birth_date',
];

/** Variáveis do modelo e o campo que cada uma exige (nulo: sempre disponível). */
export const FISCAL_NOTE_VARIABLES = {
  descricao_servico: 'service_description',
  vacinas: null,
  valor_total_venda: null,
} as const satisfies Record<string, FiscalDescriptionField | null>;
export const FISCAL_ITEM_VARIABLES = {
  numero_item: null,
  nome_vacina: 'vaccine_name',
  quantidade: 'quantity',
  lote: 'lot',
  validade: 'expiry',
  fabricante: 'manufacturer',
  valor_unitario: 'unit_price',
  desconto_item: 'unit_price',
  valor_total_item: 'item_total',
  data_aplicacao: 'application_date',
  nome_paciente: 'patient_name',
  cpf_paciente: 'patient_cpf',
  data_nascimento: 'patient_birth_date',
} as const satisfies Record<string, FiscalDescriptionField | null>;
export type FiscalNoteVariable = keyof typeof FISCAL_NOTE_VARIABLES;
export type FiscalItemVariable = keyof typeof FISCAL_ITEM_VARIABLES;

/** Modelo padrão da nota: uma variável por linha; a linha cujo campo está desligado some. */
export const FISCAL_DEFAULT_NOTE_TEMPLATE = [
  '{{descricao_servico}}',
  '{{vacinas}}',
  'VALOR TOTAL DOS SERVIÇOS: {{valor_total_venda}}',
].join('\n');

/** Modelo padrão de cada linha: trechos separados por " / "; o trecho cujo campo está desligado ou vazio some. */
export const FISCAL_DEFAULT_ITEM_TEMPLATE = [
  '{{numero_item}} – {{nome_vacina}}',
  'Quantidade: {{quantidade}}',
  'Lote: {{lote}}',
  'Validade: {{validade}}',
  'Fabricante: {{fabricante}}',
  'Valor unitário: {{valor_unitario}}',
  'Desconto: {{desconto_item}}',
  'Valor total: {{valor_total_item}}',
  'Aplicação: {{data_aplicacao}}',
  'Paciente: {{nome_paciente}}',
  'CPF: {{cpf_paciente}}',
  'Nascimento: {{data_nascimento}}',
].join(' / ');

/** Versão compacta (quando a completa passa do limite): mesmos campos, rótulos curtos. */
const COMPACT_ITEM_TEMPLATE = [
  '{{numero_item}} {{nome_vacina}}',
  'Qtd {{quantidade}}',
  'Lote {{lote}}',
  'Val {{validade}}',
  'Fab {{fabricante}}',
  'Unit {{valor_unitario}}',
  'Desc {{desconto_item}}',
  'Total {{valor_total_item}}',
  'Apl {{data_aplicacao}}',
  'Pac {{nome_paciente}}',
  'CPF {{cpf_paciente}}',
  'Nasc {{data_nascimento}}',
].join(' | ');

const ITEM_SEPARATOR = ' / ';
const CONTINUES = '(continua nas informações complementares)';
const COMPACT_SEPARATOR = ' | ';
const VARIABLE = /\{\{\s*([a-z_]+)\s*\}\}/g;

// ---------------------------------------------------------------- formatação

/** "1205.00" (ou centavos) → "R$ 1.205,00", sem depender do Intl (o mesmo texto no servidor e no navegador). */
export function formatFiscalMoney(cents: bigint): string {
  const [int = '0', frac = '00'] = centsToMoney(cents).replace('-', '').split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${cents < 0n ? '-' : ''}R$ ${grouped},${frac}`;
}
/** "15.00" → "15,00%". */
export const formatFiscalPercent = (percent: string): string =>
  `${basisPointsToPercent(percentToBasisPoints(percent)).replace('.', ',')}%`;
/** "2028-08-15" → "15/08/2028". */
export function formatFiscalDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}
/** 11 dígitos → "000.000.000-00"; mascarado: "***.456.789-**" (como na tela). */
export function formatFiscalCpf(cpf: string, masked: boolean): string {
  const d = cpf.replace(/\D/g, '');
  if (d.length !== 11) return masked ? '***.***.***-**' : d;
  return masked
    ? `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`
    : `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}
const pad2 = (n: number) => String(n).padStart(2, '0');

// ---------------------------------------------------------------- entrada

/**
 * Uma entrada da venda: uma dose (vacina avulsa ou de pacote) ou um serviço. O lote e a validade só existem com a
 * aplicação registrada; antes dela, `lotNumber`, `expiresOn` e `manufacturer` vêm nulos e a linha diz que o lote será
 * registrado na aplicação.
 */
export interface FiscalDescriptionEntry {
  readonly kind: 'vaccine' | 'service';
  /** Nome comercial da apresentação aplicada; antes da aplicação, o nome da vacina no catálogo (ou do serviço). */
  readonly name: string;
  readonly manufacturer: string | null;
  readonly lotNumber: string | null;
  /** AAAA-MM-DD. */
  readonly expiresOn: string | null;
  readonly applied: boolean;
  /** AAAA-MM-DD, no fuso da unidade. */
  readonly appliedOn: string | null;
  readonly quantity: number;
  /** Preço de tabela por unidade (dose ou serviço), em centavos. */
  readonly unitPriceCents: bigint;
  /** Desconto da entrada (o do item mais o rateio do desconto da venda), em centavos. */
  readonly discountCents: bigint;
  /** Valor líquido da entrada, em centavos. */
  readonly totalCents: bigint;
  /** Dose de pacote: o nome do pacote (a linha diz que é do pacote). */
  readonly packageName: string | null;
  /** Beneficiário da dose (só sai com os interruptores de dados pessoais ligados). */
  readonly patient: { readonly name: string; readonly cpf: string | null; readonly birthDate: string | null } | null;
}

export interface FiscalDescriptionSettings {
  readonly serviceDescription: string;
  readonly noteTemplate: string;
  readonly itemTemplate: string;
  readonly fields: readonly FiscalDescriptionField[];
  /** Agrupar entradas com o mesmo produto, lote, validade e valor unitário. */
  readonly groupItems: boolean;
}

export interface FiscalDescriptionInput {
  readonly settings: FiscalDescriptionSettings;
  readonly entries: readonly FiscalDescriptionEntry[];
  /** Valor da nota (vServ), em centavos: a soma das linhas tem de fechar com ele. */
  readonly expectedTotalCents: bigint;
  /** Texto que vai sempre nas informações complementares (ex.: os tributos aproximados da Lei 12.741). */
  readonly additionalInfo?: string | null;
  /** Prévia na tela: CPF mascarado. A nota real leva o CPF inteiro (só com o interruptor ligado). */
  readonly maskPersonalData?: boolean;
}

export interface FiscalDescriptionLine {
  readonly number: number;
  readonly kind: 'vaccine' | 'service';
  readonly name: string;
  readonly manufacturer: string | null;
  readonly lotNumber: string | null;
  readonly expiresOn: string | null;
  readonly applied: boolean;
  readonly appliedOn: string | null;
  readonly quantity: number;
  readonly unitPriceCents: bigint;
  readonly discountCents: bigint;
  readonly totalCents: bigint;
  readonly packageName: string | null;
  /** Índices das entradas agrupadas nesta linha. */
  readonly entryIndexes: readonly number[];
}

export const FISCAL_DESCRIPTION_ERROR_CODES = [
  'no_items',
  'line_inconsistent',
  'lot_without_expiry',
  'applied_without_lot',
  'total_mismatch',
  'template_invalid',
  'too_long',
] as const;
export type FiscalDescriptionErrorCode = (typeof FISCAL_DESCRIPTION_ERROR_CODES)[number];

export type FiscalDescriptionResult =
  | {
      readonly ok: true;
      /** xDescServ. */
      readonly description: string;
      /** xInfComp (nulo: nada a informar). */
      readonly additionalInfo: string | null;
      /** full: completa; compact: rótulos curtos; split: vacinas nas informações complementares. */
      readonly mode: 'full' | 'compact' | 'split';
      readonly lines: readonly FiscalDescriptionLine[];
      readonly warnings: readonly string[];
    }
  | { readonly ok: false; readonly errors: readonly { code: FiscalDescriptionErrorCode; message: string }[] };

// ---------------------------------------------------------------- modelos

export interface FiscalTemplateIssue {
  readonly template: 'note' | 'item';
  readonly message: string;
}

/** Confere os modelos: variáveis conhecidas, no lugar certo, e a lista das vacinas presente (nada some em silêncio). */
export function validateFiscalTemplates(noteTemplate: string, itemTemplate: string): FiscalTemplateIssue[] {
  const issues: FiscalTemplateIssue[] = [];
  const note = noteTemplate.trim();
  const item = itemTemplate.trim();
  if (!note) issues.push({ template: 'note', message: 'O modelo da nota está vazio' });
  if (!item) issues.push({ template: 'item', message: 'O modelo da linha está vazio' });
  if (note.length > FISCAL_NOTE_TEMPLATE_MAX_LENGTH) {
    issues.push({
      template: 'note',
      message: `O modelo da nota passa de ${FISCAL_NOTE_TEMPLATE_MAX_LENGTH} caracteres`,
    });
  }
  if (item.length > FISCAL_ITEM_TEMPLATE_MAX_LENGTH) {
    issues.push({
      template: 'item',
      message: `O modelo da linha passa de ${FISCAL_ITEM_TEMPLATE_MAX_LENGTH} caracteres`,
    });
  }
  const noteVars = [...note.matchAll(VARIABLE)].map((m) => m[1]!);
  for (const v of noteVars) {
    if (v in FISCAL_ITEM_VARIABLES) {
      issues.push({ template: 'note', message: `{{${v}}} só vale no modelo da linha de cada vacina` });
    } else if (!(v in FISCAL_NOTE_VARIABLES)) {
      issues.push({ template: 'note', message: `Variável desconhecida: {{${v}}}` });
    }
  }
  const vacinas = noteVars.filter((v) => v === 'vacinas').length;
  if (vacinas !== 1) {
    issues.push({ template: 'note', message: 'O modelo da nota precisa de {{vacinas}} uma vez, numa linha só dela' });
  } else if (!note.split('\n').some((line) => line.trim().replace(/\s+/g, '') === '{{vacinas}}')) {
    issues.push({ template: 'note', message: '{{vacinas}} precisa ficar sozinha na linha' });
  }
  for (const v of [...item.matchAll(VARIABLE)].map((m) => m[1]!)) {
    if (v in FISCAL_NOTE_VARIABLES) {
      issues.push({ template: 'item', message: `{{${v}}} só vale no modelo da nota` });
    } else if (!(v in FISCAL_ITEM_VARIABLES)) {
      issues.push({ template: 'item', message: `Variável desconhecida: {{${v}}}` });
    }
  }
  if (item.includes('\n')) issues.push({ template: 'item', message: 'O modelo da linha não pode quebrar linha' });
  return issues;
}

/** Os trechos que usam um campo desligado (a prévia avisa que eles somem). */
export function fiscalTemplateHiddenFields(
  noteTemplate: string,
  itemTemplate: string,
  fields: readonly FiscalDescriptionField[],
): FiscalDescriptionField[] {
  const on = new Set(fields);
  const used = new Set<FiscalDescriptionField>();
  for (const m of `${noteTemplate}\n${itemTemplate}`.matchAll(VARIABLE)) {
    const v = m[1]!;
    const field =
      (FISCAL_NOTE_VARIABLES as Record<string, FiscalDescriptionField | null>)[v] ??
      (FISCAL_ITEM_VARIABLES as Record<string, FiscalDescriptionField | null>)[v] ??
      null;
    if (field && !on.has(field)) used.add(field);
  }
  return FISCAL_DESCRIPTION_FIELDS.filter((f) => used.has(f));
}

// ---------------------------------------------------------------- geração

const sameEntry = (a: FiscalDescriptionEntry, b: FiscalDescriptionEntry, fields: Set<FiscalDescriptionField>) =>
  a.kind === b.kind &&
  a.name === b.name &&
  a.manufacturer === b.manufacturer &&
  a.lotNumber === b.lotNumber &&
  a.expiresOn === b.expiresOn &&
  a.applied === b.applied &&
  a.unitPriceCents === b.unitPriceCents &&
  a.packageName === b.packageName &&
  (!fields.has('application_date') || a.appliedOn === b.appliedOn) &&
  (!(fields.has('patient_name') || fields.has('patient_cpf') || fields.has('patient_birth_date')) ||
    (a.patient?.name === b.patient?.name &&
      a.patient?.cpf === b.patient?.cpf &&
      a.patient?.birthDate === b.patient?.birthDate));

function groupEntries(
  entries: readonly FiscalDescriptionEntry[],
  group: boolean,
  fields: Set<FiscalDescriptionField>,
): FiscalDescriptionLine[] {
  const lines: (FiscalDescriptionEntry & { entryIndexes: number[] })[] = [];
  entries.forEach((entry, index) => {
    const target = group ? lines.find((l) => sameEntry(l, entry, fields)) : undefined;
    if (target) {
      Object.assign(target, {
        quantity: target.quantity + entry.quantity,
        discountCents: target.discountCents + entry.discountCents,
        totalCents: target.totalCents + entry.totalCents,
      });
      target.entryIndexes.push(index);
      return;
    }
    lines.push({ ...entry, entryIndexes: [index] });
  });
  return lines.map(({ patient: _patient, ...l }, i): FiscalDescriptionLine => ({ ...l, number: i + 1 }));
}

function checkEntries(input: FiscalDescriptionInput) {
  const errors: { code: FiscalDescriptionErrorCode; message: string }[] = [];
  if (input.entries.length === 0) errors.push({ code: 'no_items', message: 'A venda não tem itens para a nota' });
  let sum = 0n;
  input.entries.forEach((e, i) => {
    const label = `Item ${String(i + 1)} (${e.name})`;
    if (
      !Number.isInteger(e.quantity) ||
      e.quantity < 1 ||
      e.discountCents < 0n ||
      e.totalCents < 0n ||
      e.unitPriceCents * BigInt(e.quantity) - e.discountCents !== e.totalCents
    ) {
      errors.push({ code: 'line_inconsistent', message: `${label}: quantidade, preço, desconto e total não fecham` });
    }
    if (e.lotNumber && !e.expiresOn) {
      errors.push({ code: 'lot_without_expiry', message: `${label}: lote ${e.lotNumber} sem data de validade` });
    }
    if (e.kind === 'vaccine' && e.applied && !e.lotNumber) {
      errors.push({ code: 'applied_without_lot', message: `${label}: aplicação registrada sem lote` });
    }
    sum += e.totalCents;
  });
  if (input.entries.length > 0 && sum !== input.expectedTotalCents) {
    errors.push({
      code: 'total_mismatch',
      message: `A soma dos itens (${formatFiscalMoney(sum)}) não fecha com o valor da nota (${formatFiscalMoney(input.expectedTotalCents)})`,
    });
  }
  return errors;
}

type Values = Partial<Record<FiscalItemVariable, string | null>>;

function lineValues(
  line: FiscalDescriptionLine,
  entries: readonly FiscalDescriptionEntry[],
  compact: boolean,
  mask: boolean,
): Values {
  const patient = entries[line.entryIndexes[0]!]!.patient;
  const doses = line.kind === 'vaccine';
  const quantity = compact
    ? String(line.quantity)
    : `${pad2(line.quantity)}${doses ? (line.quantity === 1 ? ' dose' : ' doses') : ''}`;
  const pending = doses && !line.lotNumber;
  const name = line.packageName ? `${line.name} (pacote ${line.packageName})` : line.name;
  return {
    numero_item: pad2(line.number),
    nome_vacina: name,
    quantidade: quantity,
    // Antes da aplicação o lote é dito "a registrar", nunca inventado; a validade e o fabricante somem com ele.
    lote: doses ? (pending ? (compact ? 'a registrar' : 'a registrar na aplicação') : line.lotNumber) : null,
    validade: line.expiresOn ? formatFiscalDate(line.expiresOn) : null,
    fabricante: line.manufacturer,
    valor_unitario: formatFiscalMoney(line.unitPriceCents),
    desconto_item: line.discountCents > 0n ? formatFiscalMoney(line.discountCents) : null,
    valor_total_item: formatFiscalMoney(line.totalCents),
    data_aplicacao: line.applied && line.appliedOn ? formatFiscalDate(line.appliedOn) : null,
    nome_paciente: patient?.name ?? null,
    cpf_paciente: patient?.cpf ? formatFiscalCpf(patient.cpf, mask) : null,
    data_nascimento: patient?.birthDate ? formatFiscalDate(patient.birthDate) : null,
  };
}

/** Preenche um trecho; devolve nulo se ele usa um campo desligado ou uma variável sem valor. */
function fill(
  segment: string,
  values: Record<string, string | null | undefined>,
  map: Record<string, FiscalDescriptionField | null>,
  fields: Set<FiscalDescriptionField>,
): string | null {
  let dropped = false;
  const out = segment.replace(VARIABLE, (_, name: string) => {
    const field = map[name];
    const value = values[name];
    if ((field && !fields.has(field)) || value === null || value === undefined || value === '') {
      dropped = true;
      return '';
    }
    return value;
  });
  return dropped ? null : out;
}

function renderLine(template: string, separator: string, values: Values, fields: Set<FiscalDescriptionField>): string {
  return template
    .split(separator)
    .map((segment) => fill(segment, values, FISCAL_ITEM_VARIABLES, fields))
    .filter((s): s is string => s !== null && s.trim() !== '')
    .map((s) => s.trim())
    .join(separator);
}

function vaccinesBlock(
  lines: readonly FiscalDescriptionLine[],
  entries: readonly FiscalDescriptionEntry[],
  settings: FiscalDescriptionSettings,
  fields: Set<FiscalDescriptionField>,
  compact: boolean,
  mask: boolean,
): string {
  const template = compact ? COMPACT_ITEM_TEMPLATE : settings.itemTemplate;
  const separator = compact ? COMPACT_SEPARATOR : ITEM_SEPARATOR;
  const render = (l: FiscalDescriptionLine) =>
    renderLine(template, separator, lineValues(l, entries, compact, mask), fields);
  const vaccines = lines.filter((l) => l.kind === 'vaccine');
  const services = lines.filter((l) => l.kind === 'service');
  const out: string[] = [];
  if (vaccines.length > 0) {
    // "Vacinas aplicadas" só quando todas as aplicações estão registradas.
    const applied = vaccines.filter((l) => l.applied).length;
    out.push(
      applied === vaccines.length ? 'VACINAS APLICADAS:' : applied === 0 ? 'VACINAS CONTRATADAS:' : 'VACINAS:',
      ...vaccines.map(render),
    );
  }
  if (services.length > 0) out.push('SERVIÇOS:', ...services.map(render));
  return out.join('\n');
}

function renderNote(
  settings: FiscalDescriptionSettings,
  fields: Set<FiscalDescriptionField>,
  block: string,
  totalCents: bigint,
): string {
  const values: Record<string, string> = {
    descricao_servico: settings.serviceDescription.trim(),
    vacinas: block,
    valor_total_venda: formatFiscalMoney(totalCents),
  };
  return settings.noteTemplate
    .split('\n')
    .map((line) => fill(line, values, FISCAL_NOTE_VARIABLES, fields))
    .filter((l): l is string => l !== null && l.trim() !== '')
    .map((l) => l.replace(/[ \t]+$/gm, ''))
    .join('\n');
}

/**
 * As informações complementares (xInfComp, tipo TSString do leiaute) não aceitam quebra de linha nem caractere fora do
 * Latin-1: as linhas viram uma só, separadas por " | ", e os travessões e aspas tipográficas viram os simples.
 */
export function fiscalInfoLine(text: string): string {
  return Array.from(
    text
      .normalize('NFC')
      .replace(/[‘’‚′]/g, "'")
      .replace(/[“”„″]/g, '"')
      .replace(/[–—−]/g, '-')
      .replace(/…/g, '...'),
  )
    .map((ch) => ((ch.codePointAt(0) ?? 0) > 0xff ? ' ' : ch))
    .join('')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' | ');
}

const joinInfo = (...parts: (string | null | undefined)[]) =>
  parts
    .map((p) => (p ? fiscalInfoLine(p) : ''))
    .filter(Boolean)
    .join(' | ') || null;

/**
 * Gera a descrição (xDescServ) e as informações complementares (xInfComp) da nota a partir das entradas da venda.
 * Ordem: completa → compacta → vacinas nas informações complementares → erro (nunca corta).
 */
export function buildFiscalDescription(input: FiscalDescriptionInput): FiscalDescriptionResult {
  const { settings } = input;
  const templateIssues = validateFiscalTemplates(settings.noteTemplate, settings.itemTemplate);
  if (templateIssues.length > 0) {
    return {
      ok: false,
      errors: templateIssues.map((i) => ({ code: 'template_invalid' as const, message: i.message })),
    };
  }
  const errors = checkEntries(input);
  if (errors.length > 0) return { ok: false, errors };

  const fields = new Set(settings.fields);
  const mask = input.maskPersonalData ?? false;
  const lines = groupEntries(input.entries, settings.groupItems, fields);
  const warnings: string[] = [];
  if (!fields.has('lot') || !fields.has('expiry')) {
    warnings.push('O lote ou a validade estão desligados: a nota sai sem a rastreabilidade das vacinas');
  }
  if (lines.some((l) => l.kind === 'vaccine' && !l.applied)) {
    warnings.push('Há vacinas sem aplicação registrada: o lote aparece como "a registrar na aplicação"');
  }
  const extra = joinInfo(input.additionalInfo);
  const fits = (description: string, info: string | null) =>
    description.length <= FISCAL_DESCRIPTION_MAX_LENGTH && (info?.length ?? 0) <= FISCAL_ADDITIONAL_INFO_MAX_LENGTH;

  const full = renderNote(
    settings,
    fields,
    vaccinesBlock(lines, input.entries, settings, fields, false, mask),
    input.expectedTotalCents,
  );
  if (fits(full, extra)) return { ok: true, description: full, additionalInfo: extra, mode: 'full', lines, warnings };

  const compactBlock = vaccinesBlock(lines, input.entries, settings, fields, true, mask);
  const compact = renderNote(settings, fields, compactBlock, input.expectedTotalCents);
  if (fits(compact, extra)) {
    return {
      ok: true,
      description: compact,
      additionalInfo: extra,
      mode: 'compact',
      lines,
      warnings: [...warnings, 'A descrição completa passou de 2.000 caracteres: saiu a versão compacta'],
    };
  }

  // Continua nas informações complementares: as primeiras linhas na descrição, o resto em xInfComp, sem cortar.
  const blockLines = compactBlock.split('\n');
  for (let keep = blockLines.length - 1; keep >= 0; keep--) {
    const head = [...blockLines.slice(0, keep), CONTINUES].join('\n');
    const description = renderNote(settings, fields, head, input.expectedTotalCents);
    if (description.length > FISCAL_DESCRIPTION_MAX_LENGTH) continue;
    const info = joinInfo(['VACINAS (continuação):', ...blockLines.slice(keep)].join('\n'), extra);
    if (!fits(description, info)) break;
    return {
      ok: true,
      description,
      additionalInfo: info,
      mode: 'split',
      lines,
      warnings: [
        ...warnings,
        'A lista das vacinas continua nas informações complementares da nota (limite de 2.000 caracteres)',
      ],
    };
  }
  return {
    ok: false,
    errors: [
      {
        code: 'too_long',
        message:
          'Os itens não cabem na nota nem na versão compacta (2.000 caracteres na descrição e 2.000 nas informações complementares). Divida a venda em mais de uma.',
      },
    ],
  };
}

// ---------------------------------------------------------------- tributos

/** Alíquota efetiva = nominal × (1 − redução/100), com 2 casas (pAliqEfet do leiaute), arredondada meio para cima. */
export function fiscalEffectiveRate(nominal: string, reduction: string): string {
  const n = percentToBasisPoints(nominal);
  const r = percentToBasisPoints(reduction);
  if (n < 0n || r < 0n || r > 10000n) throw new RangeError('percentual fora de 0 a 100');
  return basisPointsToPercent((n * (10000n - r) * 2n + 10000n) / 20000n);
}

export interface IbsCbsRates {
  readonly cbs: string;
  readonly ibsState: string;
  readonly ibsMunicipal: string;
}

export interface IbsCbsInput {
  /** vServ, em centavos. */
  readonly serviceCents: bigint;
  /** Desconto incondicionado informado na nota (a v1 manda o valor líquido: zero). */
  readonly unconditionalDiscountCents: bigint;
  /** vISSQN (excluído da base enquanto a regra da competência mandar). */
  readonly issCents: bigint;
  /** PIS e COFINS informados na nota (a v1 não informa: zero). */
  readonly pisCofinsCents: bigint;
  readonly excludeIss: boolean;
  readonly excludePisCofins: boolean;
  /** Alíquotas nominais da competência (%). */
  readonly nominal: IbsCbsRates;
  /** Reduções da classificação tributária (%, 0 a 100). */
  readonly reduction: IbsCbsRates;
}

export interface IbsCbsTax {
  readonly nominalRate: string;
  readonly reduction: string;
  readonly effectiveRate: string;
  readonly amountCents: bigint;
}

export interface IbsCbsResult {
  readonly baseCents: bigint;
  readonly cbs: IbsCbsTax;
  readonly ibsState: IbsCbsTax;
  readonly ibsMunicipal: IbsCbsTax;
  readonly totalCents: bigint;
}

/**
 * IBS e CBS da nota (LC 214/2025; leiaute nacional: vBC = vServ − descIncond − vISSQN − vPIS − vCOFINS até 2026, sem
 * PIS/COFINS de 2027 a 2032). A redução entra uma vez, na alíquota efetiva; o valor é a base × efetiva, meio para cima.
 * O cálculo é a prévia e a conferência: na NFS-e nacional, o ambiente autorizador calcula de novo pelos parâmetros
 * dele, e o valor da nota autorizada é o que vale.
 */
export function computeIbsCbs(input: IbsCbsInput): IbsCbsResult {
  const base =
    input.serviceCents -
    input.unconditionalDiscountCents -
    (input.excludeIss ? input.issCents : 0n) -
    (input.excludePisCofins ? input.pisCofinsCents : 0n);
  const baseCents = base > 0n ? base : 0n;
  const tax = (nominal: string, reduction: string): IbsCbsTax => {
    const effectiveRate = fiscalEffectiveRate(nominal, reduction);
    return {
      nominalRate: basisPointsToPercent(percentToBasisPoints(nominal)),
      reduction: basisPointsToPercent(percentToBasisPoints(reduction)),
      effectiveRate,
      amountCents: percentOfCents(baseCents, effectiveRate),
    };
  };
  const cbs = tax(input.nominal.cbs, input.reduction.cbs);
  const ibsState = tax(input.nominal.ibsState, input.reduction.ibsState);
  const ibsMunicipal = tax(input.nominal.ibsMunicipal, input.reduction.ibsMunicipal);
  return {
    baseCents,
    cbs,
    ibsState,
    ibsMunicipal,
    totalCents: cbs.amountCents + ibsState.amountCents + ibsMunicipal.amountCents,
  };
}

/** ISS da nota: valor × alíquota, meio para cima (o mesmo arredondamento do gatilho da fila). */
export const fiscalIssCents = (serviceCents: bigint, rate: string): bigint => percentOfCents(serviceCents, rate);

export interface ApproximateTaxesText {
  readonly federal: string;
  readonly state: string;
  readonly municipal: string;
  /** "IBPT" ou "Tabela informada pelo administrador". */
  readonly source: string;
  readonly version: string | null;
}

/** Tributos aproximados (Lei 12.741/2012): o valor de cada esfera, sobre o valor da nota. */
export function approximateTaxesCents(
  serviceCents: bigint,
  pct: { federal: string; state: string; municipal: string },
) {
  return {
    federal: percentOfCents(serviceCents, pct.federal),
    state: percentOfCents(serviceCents, pct.state),
    municipal: percentOfCents(serviceCents, pct.municipal),
  };
}

/** O texto das informações complementares, no formato pedido pelo proprietário. */
export function approximateTaxesText(serviceCents: bigint, t: ApproximateTaxesText): string {
  const v = approximateTaxesCents(serviceCents, t);
  const sphere = (label: string, cents: bigint, pct: string) =>
    `${label}: ${formatFiscalMoney(cents)} (${formatFiscalPercent(pct)})`;
  return [
    `Tributos aproximados conforme Lei nº 12.741/2012: ${sphere('Federais', v.federal, t.federal)}`,
    sphere('Estaduais', v.state, t.state),
    sphere('Municipais', v.municipal, t.municipal),
    `Fonte: ${t.source}${t.version ? ` – versão ${t.version}` : ''}.`,
  ].join(' / ');
}
