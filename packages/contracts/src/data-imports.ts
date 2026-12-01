import { z } from 'zod';
import { IsoDateTimeSchema, PersonStampSchema, UuidSchema } from './common.js';
import { problemCodeInfo, PROBLEM_CODE_VALUES, type ProblemCode } from './problems.js';

/**
 * Importação de planilhas pela tela (ADR-0033; contratos 0.34.0).
 *
 * O Administrador da rede sobe a planilha de PACIENTES (o relatório do SuaERPWeb, o mesmo do comando `patients:import`,
 * ADR-0023) ou a de FORNECEDORES, em CSV ou XLSX. A API confere o formato e o cabeçalho na hora e devolve a importação
 * em `checking`; a conferência (a simulação, sem gravar) roda em segundo plano e termina em `ready`, com a prévia e as
 * linhas com problema. "Cadastrar" (`confirm`) roda a carga em segundo plano, linha a linha pelos serviços de sempre
 * (CPF cifrado, duplicidade e auditoria do paciente; CNPJ e auditoria do fornecedor), e termina em `done`.
 *
 * O arquivo e as linhas ficam só na memória do processo da API, nunca em banco, disco, log ou erro. A prévia vence em
 * `DATA_IMPORT_READY_MINUTES`; ao terminar, as linhas saem da memória e fica só o resumo (contagens e, por linha,
 * o número e os códigos dos motivos, sem nome, CPF, telefone ou e-mail).
 *
 * Permissão `admin.data.import` (só de rede, sensível: MFA). Os pacientes também pedem `patients.write` na unidade
 * ativa; os fornecedores, `suppliers.manage` de rede. Pacientes só com `DATA_ENVIRONMENT=real` (produção preparada
 * para dados reais) ou nos testes automáticos.
 */

export const DATA_IMPORT_KINDS = ['patients', 'suppliers'] as const;
export const DataImportKindSchema = z.enum(DATA_IMPORT_KINDS, { error: 'Use patients ou suppliers' });
export type DataImportKind = z.infer<typeof DataImportKindSchema>;

export const DATA_IMPORT_KIND_LABELS: Record<DataImportKind, string> = {
  patients: 'Pacientes',
  suppliers: 'Fornecedores',
};

export const DATA_IMPORT_STATUSES = ['checking', 'ready', 'running', 'done', 'failed', 'expired', 'canceled'] as const;
export const DataImportStatusSchema = z.enum(DATA_IMPORT_STATUSES);
export type DataImportStatus = z.infer<typeof DataImportStatusSchema>;

/** Importação aberta: trava a rede (uma por vez). */
export const DATA_IMPORT_OPEN_STATUSES = [
  'checking',
  'ready',
  'running',
] as const satisfies readonly DataImportStatus[];

export const DATA_IMPORT_STATUS_LABELS: Record<DataImportStatus, string> = {
  checking: 'Conferindo a planilha',
  ready: 'Prévia pronta — confira e cadastre',
  running: 'Cadastrando',
  done: 'Concluída',
  failed: 'Interrompida por uma falha',
  expired: 'Vencida sem cadastrar',
  canceled: 'Cancelada',
};

// ---------------------------------------------------------------- arquivo e limites

export const DATA_IMPORT_CSV_TYPE = 'text/csv';
export const DATA_IMPORT_XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** `Content-Type` aceitos no envio (o corpo é o próprio arquivo). */
export const DATA_IMPORT_FILE_TYPES = [DATA_IMPORT_CSV_TYPE, DATA_IMPORT_XLSX_TYPE] as const;
export type DataImportFileType = (typeof DATA_IMPORT_FILE_TYPES)[number];

export const DATA_IMPORT_FORMATS = ['csv', 'xlsx'] as const;
export const DataImportFormatSchema = z.enum(DATA_IMPORT_FORMATS);
export type DataImportFormat = z.infer<typeof DataImportFormatSchema>;

/**
 * Cabeçalho opcional com o nome do arquivo, em percent-encoding (`encodeURIComponent`): o cabeçalho HTTP não leva
 * acento. A API tira o caminho, os caracteres de controle e corta em `DATA_IMPORT_FILE_NAME_MAX`.
 */
export const DATA_IMPORT_FILE_NAME_HEADER = 'x-file-name';
export const DATA_IMPORT_FILE_NAME_MAX = 120;

/** Tamanho do arquivo enviado (acima disso, 413). */
export const DATA_IMPORT_MAX_BYTES = 5 * 1024 * 1024;
/** XLSX: a soma descompactada das partes do ZIP e o número de partes. */
export const DATA_IMPORT_MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
export const DATA_IMPORT_MAX_ZIP_ENTRIES = 200;
/** Linhas de dados (sem o cabeçalho) e colunas com valor. */
export const DATA_IMPORT_MAX_ROWS = 10_000;
export const DATA_IMPORT_MAX_COLUMNS = 100;
/** Prazo da prévia pronta para "Cadastrar": depois disso, vence e as linhas saem da memória. */
export const DATA_IMPORT_READY_MINUTES = 30;
/** O resumo de uma importação encerrada fica na memória por este tempo (ou até a API reiniciar). */
export const DATA_IMPORT_SUMMARY_HOURS = 6;
/** Linhas com problema devolvidas (as demais só contam em `issuesTotal`). */
export const DATA_IMPORT_MAX_ISSUES = 500;

/** `Content-Type` pela extensão do nome (o navegador às vezes dá `application/vnd.ms-excel` a um CSV). */
export function dataImportFileType(fileName: string): DataImportFileType | null {
  const name = fileName.trim().toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.txt')) return DATA_IMPORT_CSV_TYPE;
  if (name.endsWith('.xlsx')) return DATA_IMPORT_XLSX_TYPE;
  return null;
}

// ---------------------------------------------------------------- pacientes (ADR-0023)

/** Por que a linha do relatório de pacientes não vira cadastro (`legacy-import/rows.ts`). */
export const PATIENT_IMPORT_EXCLUSIONS = [
  'sem_codigo',
  'codigo_repetido',
  'nome_invalido',
  'adulto_sem_cpf',
  'adulto_cpf_invalido',
  'sem_cpf_e_sem_nascimento',
  'dados_invalidos',
] as const;
export type PatientImportExclusion = (typeof PATIENT_IMPORT_EXCLUSIONS)[number];

/** O que a recepção confere depois (o cadastro entra, menos nas exclusões). */
export const PATIENT_IMPORT_REVIEW_REASONS = [
  'obito_provavel',
  'cpf_situacao_receita',
  'nascimento_diverge_receita',
  'nome_diverge_receita',
  'menor_cpf_invalido',
  'adulto_sem_telefone',
  'duplicidade_provavel',
  'cpf_ja_cadastrado',
  'cpf_de_outro_cadastro',
  'cartao_sus_ja_cadastrado',
] as const;
export type PatientImportReviewReason = (typeof PATIENT_IMPORT_REVIEW_REASONS)[number];

/** Campo descartado por estar inválido (o cadastro entra sem ele). */
export const PATIENT_IMPORT_FIELD_WARNINGS = [
  'nascimento',
  'cadastro_desde',
  'telefone',
  'cartao_sus',
  'email',
  'nome_mae',
  'bairro',
  'cidade',
] as const;
export type PatientImportFieldWarning = (typeof PATIENT_IMPORT_FIELD_WARNINGS)[number];

/** Colunas obrigatórias do relatório (pela chave sem acento e minúscula). */
export const PATIENT_IMPORT_REQUIRED_COLUMNS = ['clicodigo', 'clinome'] as const;

// ---------------------------------------------------------------- fornecedores

/**
 * Colunas da planilha de fornecedores. No formato que a rede usa, `Nome | telefone | E-mail | Nome | Razão Social |
 * CNPJ`, o PRIMEIRO "Nome" é o contato (representante) e o SEGUNDO é o nome fantasia. Também valem os cabeçalhos
 * explícitos ("Contato", "Nome fantasia", "Razão social", "CNPJ", "Telefone", "E-mail" ou "Email").
 */
export const SUPPLIER_IMPORT_REQUIRED_COLUMNS = ['CNPJ', 'Razão social'] as const;

/** Por que a linha de fornecedor não vira cadastro. */
export const SUPPLIER_IMPORT_INVALID_REASONS = [
  'cnpj_ausente',
  'cnpj_invalido',
  'cnpj_repetido',
  'razao_social_ausente',
  'razao_social_invalida',
] as const;
export type SupplierImportInvalidReason = (typeof SUPPLIER_IMPORT_INVALID_REASONS)[number];

/** Campo descartado por estar inválido (o fornecedor entra sem ele). */
export const SUPPLIER_IMPORT_FIELD_WARNINGS = ['nome_fantasia', 'contato', 'email', 'telefone'] as const;
export type SupplierImportFieldWarning = (typeof SUPPLIER_IMPORT_FIELD_WARNINGS)[number];

/** O CNPJ já está cadastrado na rede: a linha é pulada e o cadastro que existe não muda. */
export const SUPPLIER_IMPORT_ALREADY_REGISTERED = 'ja_cadastrado' as const;

// ---------------------------------------------------------------- contagens

const COUNT = z.number().int().nonnegative();

/** Um contador por código (todas as chaves sempre presentes, zeradas quando não houve). */
function countsBy<const K extends readonly [string, ...string[]]>(keys: K) {
  const shape = Object.fromEntries(keys.map((key) => [key, COUNT])) as { [P in K[number]]: typeof COUNT };
  return z.object(shape);
}

export const PatientImportCountsSchema = z
  .object({
    kind: z.literal('patients'),
    /** Linhas lidas. */
    total: COUNT,
    /** Cadastros novos (na prévia, os que seriam criados). */
    created: COUNT,
    createdMinors: COUNT,
    /** Entre os novos, os menores que entram como "ainda sem CPF". */
    createdCpfPending: COUNT,
    /** Código ligado a um cadastro que já existia com o mesmo CPF (o cadastro não muda). */
    linked: COUNT,
    /** Código já importado antes: pulado (rodar de novo não duplica). */
    alreadyImported: COUNT,
    /** CPF cadastrado em outra pessoa da rede: não entra. */
    cpfConflicts: COUNT,
    excluded: countsBy(PATIENT_IMPORT_EXCLUSIONS),
    review: countsBy(PATIENT_IMPORT_REVIEW_REASONS),
    warnings: countsBy(PATIENT_IMPORT_FIELD_WARNINGS),
    /** Recusas da API pelo código do problema. */
    errors: z.record(z.string(), COUNT),
  })
  .meta({ id: 'PatientImportCounts' });
export type PatientImportCounts = z.infer<typeof PatientImportCountsSchema>;

export const SupplierImportCountsSchema = z
  .object({
    kind: z.literal('suppliers'),
    total: COUNT,
    /** Fornecedores novos (na prévia, os que seriam cadastrados). */
    created: COUNT,
    /** CNPJ já cadastrado na rede: pulado, sem alterar. */
    alreadyRegistered: COUNT,
    /** Linhas que não viram cadastro (CNPJ ausente, inválido ou repetido no arquivo; razão social ausente). */
    invalid: COUNT,
    invalidReasons: countsBy(SUPPLIER_IMPORT_INVALID_REASONS),
    warnings: countsBy(SUPPLIER_IMPORT_FIELD_WARNINGS),
    errors: z.record(z.string(), COUNT),
  })
  .meta({ id: 'SupplierImportCounts' });
export type SupplierImportCounts = z.infer<typeof SupplierImportCountsSchema>;

export const DataImportCountsSchema = z
  .discriminatedUnion('kind', [PatientImportCountsSchema, SupplierImportCountsSchema])
  .meta({ id: 'DataImportCounts' });
export type DataImportCounts = z.infer<typeof DataImportCountsSchema>;

/** Linha com problema: só o número da linha na planilha e os códigos dos motivos (`DATA_IMPORT_REASON_LABELS`). */
export const DataImportIssueSchema = z
  .object({
    line: z.number().int().positive(),
    reasons: z.array(z.string()).min(1),
  })
  .meta({ id: 'DataImportIssue' });
export type DataImportIssue = z.infer<typeof DataImportIssueSchema>;

// ---------------------------------------------------------------- importação

export const DataImportSchema = z
  .object({
    id: UuidSchema,
    kind: DataImportKindSchema,
    status: DataImportStatusSchema,
    format: DataImportFormatSchema,
    /** Nome do arquivo (do cabeçalho `X-File-Name`, sem o caminho), se enviado. */
    fileName: z.string().nullable(),
    /** Linhas de dados (sem o cabeçalho e sem as linhas vazias). */
    rows: COUNT,
    /** Pacientes: a unidade dos cadastros (a ativa no envio). Fornecedores: nulo (são da rede). */
    unit: z.object({ id: UuidSchema, name: z.string() }).nullable(),
    /** Linhas já processadas na etapa atual (conferência ou carga). */
    progress: z.object({ processed: COUNT, total: COUNT }),
    createdAt: IsoDateTimeSchema,
    createdBy: z.object({ userId: UuidSchema, name: z.string() }),
    /** Até quando a prévia vale para "Cadastrar" (depois, `expired`). */
    expiresAt: IsoDateTimeSchema,
    confirmed: PersonStampSchema.nullable(),
    finishedAt: IsoDateTimeSchema.nullable(),
    /** A prévia (a simulação), quando a conferência termina. */
    preview: DataImportCountsSchema.nullable(),
    /** As contagens reais da carga (em `failed`, as de até a falha). */
    result: DataImportCountsSchema.nullable(),
    /** Linhas com problema da última etapa (a prévia; depois da carga, a da carga), até `DATA_IMPORT_MAX_ISSUES`. */
    issues: z.array(DataImportIssueSchema).max(DATA_IMPORT_MAX_ISSUES),
    issuesTotal: COUNT,
    /** Em `failed`: só o tipo do erro (nunca a mensagem, que pode trazer valores das linhas). */
    failureType: z.string().nullable(),
    /** O que a pessoa da sessão pode fazer agora (cadastrar: só quem enviou, com a prévia pronta). */
    can: z.object({ confirm: z.boolean(), cancel: z.boolean() }),
  })
  .meta({ id: 'DataImport' });
export type DataImport = z.infer<typeof DataImportSchema>;

export const DataImportListSchema = z.object({ items: z.array(DataImportSchema) }).meta({ id: 'DataImportList' });
export type DataImportList = z.infer<typeof DataImportListSchema>;

// ---------------------------------------------------------------- rótulos dos motivos

/** Rótulos pt-BR dos códigos de motivo das linhas (`issues[].reasons`) e das contagens. */
export const DATA_IMPORT_REASON_LABELS: Record<string, string> = {
  // pacientes: fora da carga
  sem_codigo: 'Sem o código do cliente (CLICODIGO)',
  codigo_repetido: 'Código do cliente repetido na planilha',
  nome_invalido: 'Nome ausente ou inválido',
  adulto_sem_cpf: 'Adulto sem CPF',
  adulto_cpf_invalido: 'Adulto com CPF inválido',
  sem_cpf_e_sem_nascimento: 'Sem CPF e sem data de nascimento',
  dados_invalidos: 'Dados que o cadastro não aceita',
  // pacientes: revisão (o cadastro entra)
  obito_provavel: 'Óbito provável (conferir)',
  cpf_situacao_receita: 'CPF com situação irregular na Receita',
  nascimento_diverge_receita: 'Nascimento diferente do da Receita',
  nome_diverge_receita: 'Nome diferente do da Receita',
  menor_cpf_invalido: 'Menor com CPF inválido (entra "ainda sem CPF")',
  adulto_sem_telefone: 'Adulto sem telefone',
  duplicidade_provavel: 'Provável cadastro repetido (conferir)',
  cpf_ja_cadastrado: 'CPF já cadastrado: código ligado ao cadastro que existe',
  cpf_de_outro_cadastro: 'CPF de outra pessoa da rede: não entra',
  cartao_sus_ja_cadastrado: 'Cartão SUS de outro cadastro: entra sem ele',
  // pacientes: campo descartado
  nascimento: 'Data de nascimento inválida (descartada)',
  cadastro_desde: '"Cliente desde" inválido (descartado)',
  telefone: 'Telefone inválido (descartado)',
  cartao_sus: 'Cartão SUS inválido (descartado)',
  email: 'E-mail inválido (descartado)',
  nome_mae: 'Nome da mãe inválido (descartado)',
  bairro: 'Bairro inválido (descartado)',
  cidade: 'Cidade inválida (descartada)',
  // fornecedores
  cnpj_ausente: 'Sem CNPJ',
  cnpj_invalido: 'CNPJ inválido',
  cnpj_repetido: 'CNPJ repetido na planilha',
  razao_social_ausente: 'Sem razão social',
  razao_social_invalida: 'Razão social inválida',
  nome_fantasia: 'Nome fantasia inválido (descartado)',
  contato: 'Nome do contato inválido (descartado)',
  ja_cadastrado: 'CNPJ já cadastrado na rede (pulado, sem alterar)',
};

const PROBLEM_CODE_SET = new Set<string>(PROBLEM_CODE_VALUES);

/** Rótulo de um código de motivo; `erro:<problema>` usa a mensagem do catálogo de problemas. */
export function dataImportReasonLabel(code: string): string {
  if (code.startsWith('erro:')) {
    const problem = code.slice('erro:'.length);
    return PROBLEM_CODE_SET.has(problem)
      ? `Recusado: ${problemCodeInfo(problem as ProblemCode).message}`
      : 'Recusado pelo cadastro';
  }
  return DATA_IMPORT_REASON_LABELS[code] ?? code;
}
