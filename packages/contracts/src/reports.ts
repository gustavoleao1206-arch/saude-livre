import { z } from 'zod';
import { hasNoDuplicates, hasOneDecimal, IsoDateTimeSchema, listOf, UuidSchema } from './common.js';
import { SIGNED_MONEY_VALUE_PATTERN } from './finance.js';
import { MONEY_VALUE_PATTERN } from './money.js';
import { IsoDateSchema } from './patients.js';
import { StockLossReasonSchema } from './stock.js';

/*
 * M12 Relatórios (0.20.0, ADR-0021; `.ai/architecture/M12-relatorios.md`, seção 16).
 *
 * - Um catálogo (`REPORT_CATALOG`) descreve cada relatório; `reportColumns` dá as colunas de cada combinação de
 *   agrupamento e comparação; todos respondem o mesmo envelope (`ReportTable`), conferido linha a linha.
 * - Só agregados (RL4): nenhuma coluna traz nome, CPF, nascimento ou contato de paciente ou responsável. O nome do
 *   funcionário aparece onde é a própria medida (aplicador, operador).
 * - Ver: `reports.read` nas unidades pedidas. Exportar (CSV ou impressão): `reports.export` (sensível, MFA; RL3),
 *   auditado (`report.exported`) e limitado a `REPORT_EXPORTS_PER_HOUR` por pessoa.
 */

/** Período máximo de um relatório (dias, contando o primeiro e o último). */
export const REPORT_MAX_DAYS = 366;
/** Linhas no máximo por relatório; acima disso, `truncated`. */
export const REPORT_MAX_ROWS = 20_000;
/** Exportações (CSV e impressão) por pessoa em uma hora. */
export const REPORT_EXPORTS_PER_HOUR = 30;
/** Unidades no máximo em `unitIds`. */
export const REPORT_MAX_UNITS = 200;

// ---------------------------------------------------------------- domínios

export const REPORT_CATEGORIES = ['operational', 'management', 'regulatory'] as const;
export const ReportCategorySchema = z.enum(REPORT_CATEGORIES);
export type ReportCategory = z.infer<typeof ReportCategorySchema>;
export const REPORT_CATEGORY_LABELS: Record<ReportCategory, string> = {
  operational: 'Operacionais',
  management: 'Gerenciais',
  regulatory: 'Regulatórios',
};

/** 1ª entrega (RL1): os operacionais REL-01 a REL-08. */
export const REPORT_CODES = [
  'applied-doses',
  'stock-movement',
  'expiry',
  'losses',
  'appointments',
  'cash-sessions',
  'packages',
  'package-demand',
  // (0.21.0, ADR-0022) Gerencial: o cadastro das empresas (cartão CNPJ) e das unidades.
  'registry',
  // (0.54.0, ADR-0045 etapa 4) Regulatórios: os relatórios sanitários.
  'temperature-log',
  'conservation-occurrences',
  'quarantine',
  'disposals',
  // (0.64.0, ADR-0052 etapa 0) Gerencial: o estoque no fim de um dia, para o contador (LC 214/2025, art. 381).
  'stock-position',
] as const;
export const ReportCodeSchema = z.enum(REPORT_CODES, { error: 'Relatório desconhecido' });
export type ReportCode = z.infer<typeof ReportCodeSchema>;

export const REPORT_GROUPS = [
  'vaccine',
  'vaccine_dose',
  'vaccinator',
  'unit',
  'origin',
  'day',
  'week',
  'month',
  'lot',
  'reason',
  'session',
  'operator',
  'package',
  'legal_entity',
  // (0.54.0) Relatórios sanitários e perdas por fornecedor.
  'equipment',
  'equipment_day',
  'supplier',
  'destination',
  // (0.64.0) Estoque em uma data.
  'ncm',
] as const;
export const ReportGroupSchema = z.enum(REPORT_GROUPS, { error: 'Selecione o agrupamento' });
export type ReportGroup = z.infer<typeof ReportGroupSchema>;
export const REPORT_GROUP_LABELS: Record<ReportGroup, string> = {
  vaccine: 'Por vacina',
  vaccine_dose: 'Por vacina e dose',
  vaccinator: 'Por aplicador',
  unit: 'Por unidade',
  origin: 'Por origem',
  day: 'Por dia',
  week: 'Por semana',
  month: 'Por mês',
  lot: 'Por lote',
  reason: 'Por motivo',
  session: 'Por sessão',
  operator: 'Por operador',
  package: 'Por pacote',
  legal_entity: 'Por CNPJ',
  equipment: 'Por equipamento',
  equipment_day: 'Por equipamento e dia',
  supplier: 'Por fornecedor',
  destination: 'Por destino',
  ncm: 'Por NCM',
};
/** Agrupamentos de tempo: não aceitam comparação (os períodos não se alinham dia a dia). */
export const REPORT_TIME_GROUPS: readonly ReportGroup[] = ['day', 'week', 'month', 'equipment_day'];

export const REPORT_COMPARES = ['none', 'previous_period', 'previous_year'] as const;
export const ReportCompareSchema = z.enum(REPORT_COMPARES, { error: 'Selecione a comparação' });
export type ReportCompare = z.infer<typeof ReportCompareSchema>;
export const REPORT_COMPARE_LABELS: Record<ReportCompare, string> = {
  none: 'Sem comparação',
  previous_period: 'Período anterior',
  previous_year: 'Mesmo período do ano anterior',
};

export const REPORT_FILTERS = ['vaccineId', 'packageId', 'lossReason'] as const;
export type ReportFilter = (typeof REPORT_FILTERS)[number];

/** Origem da dose aplicada (REL-01): o item da venda é pacote; a venda é de empresa; o resto. */
export const REPORT_DOSE_ORIGINS = ['single', 'package', 'company'] as const;
export type ReportDoseOrigin = (typeof REPORT_DOSE_ORIGINS)[number];
export const REPORT_DOSE_ORIGIN_LABELS: Record<ReportDoseOrigin, string> = {
  single: 'Avulsa',
  package: 'Pacote',
  company: 'Empresa',
};

// ---------------------------------------------------------------- colunas

export const REPORT_COLUMN_TYPES = [
  'text',
  'integer',
  'signed_integer',
  'money',
  'signed_money',
  'percent',
  'date',
  'month',
  'datetime',
] as const;
export const ReportColumnTypeSchema = z.enum(REPORT_COLUMN_TYPES);
export type ReportColumnType = z.infer<typeof ReportColumnTypeSchema>;

export interface ReportColumnDefinition {
  readonly key: string;
  readonly label: string;
  readonly type: ReportColumnType;
}

export interface ReportMeasureDefinition extends ReportColumnDefinition {
  /** Ganha as colunas do período comparado e da variação quando há comparação. */
  readonly comparable?: boolean;
  /** `cash_review`: só para quem confere o caixa (`sales.approve` ou `finance.read`; S1); nulo para os outros. */
  readonly restricted?: 'cash_review';
}

export interface ReportDefinition {
  readonly code: ReportCode;
  /** Trecho da URL da tela e do nome do arquivo (pt-BR, sem acento). */
  readonly slug: string;
  readonly category: ReportCategory;
  readonly title: string;
  readonly description: string;
  /**
   * `range`: `from` e `to` obrigatórios; `none`: uma foto de agora, sem período; `as_of` (0.64.0): uma data só, em `to`
   * (a posição no fim daquele dia; a consulta resolvida repete a data em `from`).
   */
  readonly period: 'range' | 'none' | 'as_of';
  /** `single`: exatamente uma unidade (o serviço de origem é de uma unidade). */
  readonly units: 'multi' | 'single';
  /** O primeiro é o padrão. */
  readonly groups: readonly ReportGroup[];
  readonly filters: readonly ReportFilter[];
  readonly compare: boolean;
  /** Medidas padrão; `measuresByGroup` substitui para um agrupamento. */
  readonly measures: readonly ReportMeasureDefinition[];
  readonly measuresByGroup?: Partial<Record<ReportGroup, readonly ReportMeasureDefinition[]>>;
}

const col = (key: string, label: string, type: ReportColumnType = 'text'): ReportColumnDefinition => ({
  key,
  label,
  type,
});

const UNIT = col('unit', 'Unidade');
const VACCINE = col('vaccine', 'Vacina');
const LOT_COLUMNS = [UNIT, VACCINE, col('lot', 'Lote'), col('expiresOn', 'Validade', 'date')];

/** Colunas de rótulo de cada agrupamento (as mesmas em todos os relatórios). */
export const REPORT_GROUP_COLUMNS: Record<ReportGroup, readonly ReportColumnDefinition[]> = {
  vaccine: [VACCINE],
  vaccine_dose: [VACCINE, col('dose', 'Dose')],
  vaccinator: [col('vaccinator', 'Aplicador')],
  unit: [UNIT],
  origin: [col('origin', 'Origem')],
  day: [col('date', 'Dia', 'date')],
  week: [col('weekStart', 'Semana (início)', 'date')],
  month: [col('month', 'Mês', 'month')],
  lot: LOT_COLUMNS,
  reason: [col('reason', 'Motivo')],
  session: [
    UNIT,
    col('businessDate', 'Dia', 'date'),
    col('register', 'Caixa'),
    col('operator', 'Operador'),
    col('status', 'Situação'),
  ],
  operator: [col('operator', 'Operador')],
  package: [col('package', 'Pacote')],
  legal_entity: [col('cnpj', 'CNPJ'), col('corporateName', 'Razão social')],
  equipment: [UNIT, col('equipment', 'Equipamento')],
  equipment_day: [UNIT, col('equipment', 'Equipamento'), col('date', 'Dia', 'date')],
  supplier: [col('supplier', 'Fornecedor')],
  destination: [col('destination', 'Destino')],
  ncm: [col('ncm', 'NCM')],
};

const m = (
  key: string,
  label: string,
  type: ReportColumnType = 'integer',
  extra: Pick<ReportMeasureDefinition, 'comparable' | 'restricted'> = {},
): ReportMeasureDefinition => ({ key, label, type, ...extra });

const PACKAGE_DOSES = [
  m('applied', 'Doses aplicadas'),
  m('pending', 'Doses a aplicar'),
  m('scheduled', 'Doses agendadas'),
  m('expired', 'Doses vencidas'),
];

const REGISTRY_ADDRESS = m('address', 'Endereço', 'text');

export const REPORT_CATALOG: Record<ReportCode, ReportDefinition> = {
  'applied-doses': {
    code: 'applied-doses',
    slug: 'doses-aplicadas',
    category: 'operational',
    title: 'Doses aplicadas',
    description:
      'Doses aplicadas por vacina, dose, aplicador, unidade, origem ou período. As estornadas ficam à parte.',
    period: 'range',
    units: 'multi',
    groups: ['vaccine', 'vaccine_dose', 'vaccinator', 'unit', 'origin', 'day', 'week', 'month'],
    filters: ['vaccineId'],
    compare: true,
    measures: [m('applied', 'Aplicadas', 'integer', { comparable: true }), m('reversed', 'Estornadas')],
  },
  'stock-movement': {
    code: 'stock-movement',
    slug: 'movimento-do-estoque',
    category: 'operational',
    title: 'Movimento do estoque',
    description:
      'Saldo inicial, recebido, aplicado, perdas, transferências, ajustes e saldo final do período, por vacina ou lote.',
    period: 'range',
    units: 'multi',
    groups: ['vaccine', 'lot'],
    filters: ['vaccineId'],
    compare: false,
    measures: [
      m('opening', 'Saldo inicial'),
      m('received', 'Recebido'),
      m('applied', 'Aplicado'),
      m('losses', 'Perdas'),
      m('transfers', 'Transferências', 'signed_integer'),
      m('adjustments', 'Outros ajustes', 'signed_integer'),
      m('closing', 'Saldo final'),
      m('closingCost', 'Custo do saldo final', 'money'),
    ],
  },
  expiry: {
    code: 'expiry',
    slug: 'validade',
    category: 'operational',
    title: 'Validade',
    description: 'Lotes vencidos com saldo e vencendo em até 90 dias, em doses e em custo. É a situação de agora.',
    period: 'none',
    units: 'multi',
    groups: ['lot', 'vaccine'],
    filters: ['vaccineId'],
    compare: false,
    measures: [
      m('daysLeft', 'Dias para vencer', 'signed_integer'),
      m('onHand', 'Doses em mãos'),
      m('cost', 'Custo', 'money'),
    ],
    measuresByGroup: {
      vaccine: [
        m('expired', 'Vencidas com saldo'),
        m('within30', 'Vencem em até 30 dias'),
        m('within60', 'Vencem em 31 a 60 dias'),
        m('within90', 'Vencem em 61 a 90 dias'),
        m('costAtRisk', 'Custo em risco', 'money'),
      ],
    },
  },
  losses: {
    code: 'losses',
    slug: 'perdas',
    category: 'operational',
    title: 'Perdas',
    description: 'Perdas aprovadas no período, em doses e em custo, e as pedidas que ainda esperam aprovação.',
    period: 'range',
    units: 'multi',
    groups: ['reason', 'vaccine', 'lot', 'unit', 'month', 'supplier'],
    filters: ['vaccineId', 'lossReason'],
    compare: true,
    measures: [
      m('approvedDoses', 'Doses perdidas', 'integer', { comparable: true }),
      m('approvedCost', 'Custo das perdas', 'money', { comparable: true }),
      m('pendingDoses', 'Pedidas e pendentes'),
    ],
  },
  appointments: {
    code: 'appointments',
    slug: 'agenda',
    category: 'operational',
    title: 'Agenda',
    description:
      'Agendados, atendidos, faltas, cancelados e remarcados, com a taxa de falta, a confirmação e a ocupação da grade (pela grade de hoje).',
    period: 'range',
    units: 'multi',
    groups: ['day', 'week', 'month', 'unit'],
    filters: [],
    compare: true,
    measures: [
      m('scheduled', 'Agendados', 'integer', { comparable: true }),
      m('attended', 'Atendidos', 'integer', { comparable: true }),
      m('noShow', 'Faltas', 'integer', { comparable: true }),
      m('cancelled', 'Cancelados'),
      m('rescheduled', 'Remarcados'),
      m('open', 'Em aberto'),
      m('noShowRate', 'Taxa de falta (%)', 'percent'),
      // (0.46.0, A5) Confirmados e ocupados: os horários que ocupam vaga (todos menos cancelado e remarcado).
      m('confirmed', 'Confirmados', 'integer', { comparable: true }),
      m('confirmationRate', 'Taxa de confirmação (%)', 'percent'),
      m('capacity', 'Vagas oferecidas'),
      m('occupied', 'Vagas usadas', 'integer', { comparable: true }),
      m('occupancyRate', 'Ocupação da grade (%)', 'percent'),
    ],
  },
  'cash-sessions': {
    code: 'cash-sessions',
    slug: 'sessoes-de-caixa',
    category: 'operational',
    title: 'Sessões de caixa',
    description:
      'As sessões do período: fundo, recebimentos, sangrias, suprimentos, despesas, receitas extras e o fechamento.',
    period: 'range',
    units: 'multi',
    groups: ['session', 'operator'],
    filters: [],
    compare: false,
    measures: [
      m('openingCounted', 'Fundo contado', 'money'),
      m('cashReceived', 'Recebido em dinheiro', 'money'),
      m('otherReceived', 'Recebido em outras formas', 'money'),
      m('cashRefunds', 'Devolvido em dinheiro', 'money'),
      m('withdrawals', 'Sangrias', 'money'),
      m('supplies', 'Suprimentos', 'money'),
      m('expenses', 'Despesas', 'money'),
      m('incomes', 'Receitas extras', 'money'),
      m('closingCounted', 'Contado no fechamento', 'money'),
      m('closingExpected', 'Esperado no fechamento', 'money', { restricted: 'cash_review' }),
      m('difference', 'Diferença', 'signed_money', { restricted: 'cash_review' }),
    ],
    measuresByGroup: {
      operator: [
        m('sessions', 'Sessões'),
        m('cashReceived', 'Recebido em dinheiro', 'money'),
        m('otherReceived', 'Recebido em outras formas', 'money'),
        m('expenses', 'Despesas', 'money'),
        m('incomes', 'Receitas extras', 'money'),
        m('difference', 'Diferença', 'signed_money', { restricted: 'cash_review' }),
        m('sessionsWithDifference', 'Sessões com diferença', 'integer', { restricted: 'cash_review' }),
      ],
    },
  },
  packages: {
    code: 'packages',
    slug: 'pacotes',
    category: 'operational',
    title: 'Pacotes',
    description: 'Pacotes vendidos, recebido e a receber, e as doses aplicadas, a aplicar, agendadas e vencidas.',
    period: 'range',
    units: 'single',
    groups: ['package', 'vaccine'],
    filters: ['packageId', 'vaccineId'],
    compare: false,
    measures: [
      m('sold', 'Vendidos'),
      m('total', 'Total vendido', 'money'),
      m('received', 'Recebido', 'money'),
      m('toReceive', 'A receber', 'money'),
      ...PACKAGE_DOSES,
    ],
    measuresByGroup: { vaccine: PACKAGE_DOSES },
  },
  'package-demand': {
    code: 'package-demand',
    slug: 'demanda-para-compras',
    category: 'operational',
    title: 'Demanda para as compras',
    description: 'Por vacina: as doses a entregar, as agendadas no período e o estoque disponível hoje.',
    period: 'range',
    units: 'multi',
    groups: ['vaccine'],
    filters: ['vaccineId'],
    compare: false,
    measures: [
      m('toDeliverPackages', 'A entregar (pacote)'),
      m('toDeliverSingle', 'A entregar (avulsa)'),
      m('scheduled', 'Agendadas no período'),
      m('available', 'Disponível hoje', 'signed_integer'),
      m('missingForScheduled', 'Falta para o agendado'),
      m('reserved', 'Reservas vinculadas'),
      m('fromFreeStock', 'Cobertas pelo saldo livre'),
      m('firstShortage', 'Primeira falta', 'date'),
      m('fromOrders', 'Cobertura prevista por compras'),
      m('projectedMissing', 'Falta projetada'),
      m('withoutDate', 'A entregar sem agendamento'),
    ],
  },
  registry: {
    code: 'registry',
    slug: 'cadastro-das-empresas',
    category: 'management',
    title: 'Cadastro das empresas e unidades',
    description:
      'Os dados do cartão CNPJ (endereço, atividades, situação na Receita, abertura, natureza e porte) e o endereço de cada unidade.',
    period: 'none',
    units: 'multi',
    groups: ['legal_entity', 'unit'],
    filters: [],
    compare: false,
    measures: [
      m('tradeName', 'Nome fantasia', 'text'),
      REGISTRY_ADDRESS,
      m('mainCnae', 'Atividade principal (CNAE)', 'text'),
      m('secondaryCnaes', 'Atividades secundárias', 'text'),
      m('receitaStatus', 'Situação na Receita', 'text'),
      m('receitaStatusDate', 'Data da situação', 'date'),
      m('openedOn', 'Abertura', 'date'),
      m('legalNature', 'Natureza jurídica', 'text'),
      m('size', 'Porte', 'text'),
      m('checkedAt', 'Consultado na Receita em', 'datetime'),
      m('units', 'Unidades'),
    ],
    measuresByGroup: {
      unit: [
        m('code', 'Código', 'text'),
        m('cnpj', 'CNPJ', 'text'),
        REGISTRY_ADDRESS,
        m('cnes', 'CNES', 'text'),
        m('status', 'Situação no sistema', 'text'),
      ],
    },
  },
  // (0.54.0, ADR-0045 etapa 4) Relatórios sanitários.
  'temperature-log': {
    code: 'temperature-log',
    slug: 'mapa-de-temperatura',
    category: 'regulatory',
    title: 'Mapa de temperatura',
    description:
      'As leituras registradas de cada equipamento de conservação: a menor e a maior temperatura, as leituras fora da faixa e os dias sem leitura. Registro manual da equipe.',
    period: 'range',
    units: 'multi',
    groups: ['equipment_day', 'equipment', 'month'],
    filters: [],
    compare: false,
    measures: [
      m('readings', 'Leituras'),
      m('lowestC', 'Menor temperatura (°C)', 'text'),
      m('highestC', 'Maior temperatura (°C)', 'text'),
      m('outOfRange', 'Fora da faixa'),
      m('range', 'Faixa (°C)', 'text'),
      m('recordedBy', 'Registrado por', 'text'),
    ],
    measuresByGroup: {
      equipment: [
        m('readings', 'Leituras'),
        m('daysWithoutReading', 'Dias sem leitura'),
        m('lowestC', 'Menor temperatura (°C)', 'text'),
        m('highestC', 'Maior temperatura (°C)', 'text'),
        m('outOfRange', 'Fora da faixa'),
        m('range', 'Faixa (°C)', 'text'),
      ],
      month: [
        m('readings', 'Leituras'),
        m('lowestC', 'Menor temperatura (°C)', 'text'),
        m('highestC', 'Maior temperatura (°C)', 'text'),
        m('outOfRange', 'Fora da faixa'),
      ],
    },
  },
  'conservation-occurrences': {
    code: 'conservation-occurrences',
    slug: 'ocorrencias-de-conservacao',
    category: 'regulatory',
    title: 'Ocorrências de conservação',
    description:
      'Leituras fora da faixa, falhas de energia, portas abertas, transferências emergenciais, manutenções, calibrações e as doses postas em quarentena por equipamento.',
    period: 'range',
    units: 'multi',
    groups: ['equipment', 'month'],
    filters: [],
    compare: false,
    measures: [
      m('outOfRange', 'Leituras fora da faixa'),
      m('powerFailures', 'Falhas de energia'),
      m('doorOpenings', 'Portas abertas'),
      m('emergencyTransfers', 'Transferências emergenciais'),
      m('maintenances', 'Manutenções'),
      m('calibrations', 'Calibrações'),
      m('otherOccurrences', 'Outras ocorrências'),
      m('quarantinedDoses', 'Doses em quarentena'),
    ],
  },
  quarantine: {
    code: 'quarantine',
    slug: 'quarentena',
    category: 'regulatory',
    title: 'Quarentena',
    description:
      'Doses postas em quarentena sanitária ou bloqueadas por temperatura no período e o resultado da avaliação técnica: liberadas, descartadas e ainda em avaliação.',
    period: 'range',
    units: 'multi',
    groups: ['reason', 'vaccine', 'lot', 'unit', 'month'],
    filters: ['vaccineId'],
    compare: false,
    measures: [
      m('blocks', 'Bloqueios'),
      m('quarantined', 'Doses bloqueadas'),
      m('released', 'Liberadas pela avaliação'),
      m('discarded', 'Descartadas pela avaliação'),
      m('awaiting', 'Aguardando avaliação'),
    ],
  },
  disposals: {
    code: 'disposals',
    slug: 'descartes',
    category: 'regulatory',
    title: 'Descartes',
    description:
      'Doses descartadas no período com o destino registrado (empresa, manifesto ou certificado) e o custo, e as perdas que ainda aguardam destinação.',
    period: 'range',
    units: 'multi',
    groups: ['destination', 'vaccine', 'lot', 'unit', 'month'],
    filters: ['vaccineId'],
    compare: false,
    measures: [
      m('disposals', 'Registros de descarte'),
      m('disposedDoses', 'Doses descartadas'),
      m('disposedCost', 'Custo', 'money'),
    ],
  },
  // (0.64.0, ADR-0052 etapa 0) O estoque no fim de um dia, com a origem de cada lote.
  'stock-position': {
    code: 'stock-position',
    slug: 'estoque-em-uma-data',
    category: 'management',
    title: 'Estoque em uma data',
    description:
      'As doses em estoque no fim de um dia, com o custo, o CNPJ, o fornecedor, a nota de entrada e o NCM de cada lote. Inclui o saldo inicial com cadastro pendente.',
    period: 'as_of',
    units: 'multi',
    groups: ['lot', 'ncm', 'vaccine', 'legal_entity', 'unit'],
    filters: ['vaccineId'],
    compare: false,
    measures: [m('lots', 'Lotes'), m('onHand', 'Doses'), m('cost', 'Valor do estoque', 'money')],
    measuresByGroup: {
      lot: [
        m('onHand', 'Doses'),
        m('unitCost', 'Custo por dose', 'money'),
        m('cost', 'Valor do estoque', 'money'),
        m('product', 'Apresentação', 'text'),
        m('manufacturer', 'Fabricante', 'text'),
        m('cnpj', 'CNPJ', 'text'),
        m('origin', 'Origem', 'text'),
        m('ncm', 'NCM', 'text'),
        m('supplier', 'Fornecedor', 'text'),
        m('invoices', 'Notas de entrada', 'text'),
        m('invoiceKeys', 'Chaves das notas', 'text'),
      ],
    },
  },
};

/** (0.64.0) A origem de cada lote no estoque em uma data. */
export const REPORT_STOCK_ORIGINS = ['receipt', 'transfer', 'opening', 'pending'] as const;
export type ReportStockOrigin = (typeof REPORT_STOCK_ORIGINS)[number];
export const REPORT_STOCK_ORIGIN_LABELS: Record<ReportStockOrigin, string> = {
  receipt: 'Nota de entrada',
  transfer: 'Nota de entrada de outro CNPJ',
  opening: 'Saldo inicial',
  pending: 'Saldo inicial (cadastro pendente)',
};

/** NCM com os pontos (`3002.41.20`): no Excel fica texto, sem virar número. */
export const formatNcm = (ncm: string): string => ncm.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1.$2.$3');
/** Chave de acesso em blocos de 4, como na DANFE: no Excel fica texto, sem virar número arredondado. */
export const formatAccessKey = (key: string): string => key.replace(/(.{4})(?=.)/g, '$1 ');

/** O código pelo trecho da URL da tela (`/relatorios/doses-aplicadas`); nulo se não existe. */
export const reportCodeBySlug = (slug: string): ReportCode | null =>
  REPORT_CODES.find((code) => REPORT_CATALOG[code].slug === slug) ?? null;

/** Medidas de um relatório num agrupamento. */
export const reportMeasures = (code: ReportCode, group: ReportGroup): readonly ReportMeasureDefinition[] => {
  const definition = REPORT_CATALOG[code];
  return definition.measuresByGroup?.[group] ?? definition.measures;
};

/** Chaves das colunas que a comparação acrescenta a uma medida comparável. */
export const reportPreviousKey = (key: string): string => `${key}Previous`;
export const reportVariationKey = (key: string): string => `${key}Variation`;

/**
 * As colunas do relatório: as de rótulo do agrupamento e as medidas; com comparação, cada medida comparável ganha
 * o valor do período comparado e a variação (%). A mesma função serve a API, os testes e a tela.
 */
export const reportColumns = (
  code: ReportCode,
  group: ReportGroup,
  compare: ReportCompare = 'none',
): ReportColumnDefinition[] => {
  const columns: ReportColumnDefinition[] = [...REPORT_GROUP_COLUMNS[group]];
  for (const measure of reportMeasures(code, group)) {
    columns.push(col(measure.key, measure.label, measure.type));
    if (compare !== 'none' && measure.comparable) {
      columns.push(col(reportPreviousKey(measure.key), `${measure.label} (comparado)`, measure.type));
      columns.push(col(reportVariationKey(measure.key), `${measure.label}: variação (%)`, 'percent'));
    }
  }
  return columns;
};

// ---------------------------------------------------------------- períodos

const DAY_MS = 86_400_000;
const toUtc = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const fromUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Dias do período, contando o primeiro e o último. */
export const reportPeriodDays = (from: string, to: string): number =>
  Math.round((toUtc(to) - toUtc(from)) / DAY_MS) + 1;

const minusOneYear = (date: string): string => {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  // 29/02 vira 28/02 no ano anterior.
  const lastDay = new Date(Date.UTC(year - 1, month, 0)).getUTCDate();
  return `${String(year - 1).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
};

/**
 * O período comparado: o anterior de mesma duração, terminando na véspera de `from`, ou as mesmas datas um ano
 * antes. Nulo sem comparação.
 */
export const reportComparedPeriod = (
  from: string,
  to: string,
  compare: ReportCompare,
): { from: string; to: string } | null => {
  if (compare === 'none') return null;
  if (compare === 'previous_year') return { from: minusOneYear(from), to: minusOneYear(to) };
  const days = reportPeriodDays(from, to);
  const end = toUtc(from) - DAY_MS;
  return { from: fromUtc(end - (days - 1) * DAY_MS), to: fromUtc(end) };
};

/** Variação percentual com uma casa; nula quando o comparado é zero. */
export const reportVariation = (current: number, previous: number): number | null => {
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
};

// ---------------------------------------------------------------- consulta

const UnitIdsQuerySchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, { message: 'Selecione a unidade', abort: true })
  .max(REPORT_MAX_UNITS * 37, { message: `Selecione no máximo ${REPORT_MAX_UNITS} unidades`, abort: true })
  .transform((value) => value.split(',').map((entry) => entry.trim()))
  .pipe(
    z
      .array(z.uuid({ error: 'Unidade inválida' }))
      .min(1, 'Selecione a unidade')
      .max(REPORT_MAX_UNITS, `Selecione no máximo ${REPORT_MAX_UNITS} unidades`)
      .refine(hasNoDuplicates, 'Unidade repetida'),
  )
  .meta({
    description: `Até ${REPORT_MAX_UNITS} ids de unidade separados por vírgula. Sem o campo: todas as unidades em que a pessoa lê relatórios.`,
  });

const ReportQueryBaseSchema = z.object({
  unitIds: UnitIdsQuerySchema.optional(),
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
  groupBy: ReportGroupSchema.optional(),
  compare: ReportCompareSchema.optional(),
  vaccineId: z.uuid({ error: 'Selecione a vacina' }).optional(),
  packageId: z.uuid({ error: 'Selecione o pacote' }).optional(),
  lossReason: StockLossReasonSchema.optional(),
});

/** Consulta validada de um relatório (os padrões já aplicados). */
export interface ReportQueryParsed {
  unitIds: string[] | null;
  from: string | null;
  to: string | null;
  groupBy: ReportGroup;
  compare: ReportCompare;
  vaccineId: string | null;
  packageId: string | null;
  lossReason: z.infer<typeof StockLossReasonSchema> | null;
}

/** A consulta depois do esquema genérico (`ReportQuerySchema`), antes das regras do relatório. */
export type ReportQueryInput = z.output<typeof ReportQueryBaseSchema>;

const checkReportQuery = (
  code: ReportCode,
  q: ReportQueryInput,
  issue: (path: string, message: string) => void,
): void => {
  const definition = REPORT_CATALOG[code];
  if (definition.period === 'range') {
    if (!q.from) issue('from', 'Informe o início do período');
    if (!q.to) issue('to', 'Informe o fim do período');
    if (q.from && q.to) {
      if (q.from > q.to) issue('to', 'O fim do período vem antes do início');
      else if (reportPeriodDays(q.from, q.to) > REPORT_MAX_DAYS)
        issue('to', `Escolha um período de até ${REPORT_MAX_DAYS} dias`);
    }
  } else if (definition.period === 'as_of') {
    if (!q.to) issue('to', 'Informe a data');
    if (q.from) issue('from', 'Este relatório usa uma data só');
  } else {
    if (q.from) issue('from', 'Este relatório mostra a situação de agora, sem período');
    if (q.to) issue('to', 'Este relatório mostra a situação de agora, sem período');
  }
  if (definition.units === 'single' && q.unitIds?.length !== 1) issue('unitIds', 'Selecione uma unidade');
  if (q.groupBy && !definition.groups.includes(q.groupBy))
    issue('groupBy', 'Agrupamento não disponível neste relatório');
  const compare = q.compare ?? 'none';
  if (compare !== 'none') {
    if (!definition.compare) issue('compare', 'Este relatório não tem comparação');
    else if (REPORT_TIME_GROUPS.includes(q.groupBy ?? definition.groups[0]!))
      issue('compare', 'A comparação vale para os agrupamentos que não são de tempo');
  }
  for (const filter of REPORT_FILTERS) {
    if (q[filter] !== undefined && !definition.filters.includes(filter))
      issue(filter, 'Filtro não disponível neste relatório');
  }
};

const toParsed = (code: ReportCode, q: ReportQueryInput): ReportQueryParsed => ({
  unitIds: q.unitIds ?? null,
  from: (REPORT_CATALOG[code].period === 'as_of' ? q.to : q.from) ?? null,
  to: q.to ?? null,
  groupBy: q.groupBy ?? REPORT_CATALOG[code].groups[0]!,
  compare: q.compare ?? 'none',
  vaccineId: q.vaccineId ?? null,
  packageId: q.packageId ?? null,
  lossReason: q.lossReason ?? null,
});

/**
 * A mesma consulta nas três rotas do relatório (0.20.1):
 * - `GET /reports/:code` (`reports.read` em todas as unidades pedidas) → `ReportTable`;
 * - `GET /reports/:code/export` (`reports.export` em todas; sensível, MFA) → o CSV (`text/csv`, `attachment`,
 *   `no-store`);
 * - `GET /reports/:code/print` (idem) → o `ReportTable` para a página de impressão;
 * - `GET /reports/:code/spreadsheet` (idem; 0.64.0) → o `ReportTable` para a planilha que o navegador monta.
 *
 * A exportação, a impressão e a planilha são auditadas (`report.exported`) e contam no limite de `REPORT_EXPORTS_PER_HOUR`.
 * O esquema genérico (`ReportQuerySchema`) valida e descreve a rota; `reportQuerySchema(code)` (ou
 * `applyReportQueryRules`, sobre a consulta já validada) aplica as regras do relatório (período, unidades,
 * agrupamento, comparação e filtros) e os padrões.
 */
export const ReportQuerySchema = ReportQueryBaseSchema;
export type ReportQuery = z.input<typeof ReportQueryBaseSchema>;
export const reportQuerySchema = (code: ReportCode) =>
  ReportQueryBaseSchema.superRefine((q, ctx) =>
    checkReportQuery(code, q, (path, message) => ctx.addIssue({ code: 'custom', path: [path], message })),
  ).transform((q) => toParsed(code, q));

export type ReportQueryRulesResult =
  | { readonly success: true; readonly data: ReportQueryParsed }
  | { readonly success: false; readonly issues: readonly { path: string[]; message: string }[] };

/** As regras do relatório sobre a consulta que o esquema genérico já validou (como a API faz, em dois passos). */
export const applyReportQueryRules = (code: ReportCode, q: ReportQueryInput): ReportQueryRulesResult => {
  const issues: { path: string[]; message: string }[] = [];
  checkReportQuery(code, q, (path, message) => issues.push({ path: [path], message }));
  return issues.length > 0 ? { success: false, issues } : { success: true, data: toParsed(code, q) };
};

/** Formatos da exportação (gravados na auditoria). */
export const REPORT_EXPORT_FORMATS = ['csv', 'print', 'spreadsheet'] as const;
export const ReportExportFormatSchema = z.enum(REPORT_EXPORT_FORMATS);
export type ReportExportFormat = z.infer<typeof ReportExportFormatSchema>;

// ---------------------------------------------------------------- envelope

const DATE_VALUE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTH_VALUE = /^\d{4}-(0[1-9]|1[0-2])$/;
const isDateTime = (value: string): boolean => IsoDateTimeSchema.safeParse(value).success;

export type ReportCell = string | number | null;

/** A célula vale para o tipo da coluna (nula sempre vale). */
export const reportCellMatches = (type: ReportColumnType, value: ReportCell): boolean => {
  if (value === null) return true;
  switch (type) {
    case 'text':
      return typeof value === 'string';
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
    case 'signed_integer':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'money':
      return typeof value === 'string' && MONEY_VALUE_PATTERN.test(value);
    case 'signed_money':
      return typeof value === 'string' && SIGNED_MONEY_VALUE_PATTERN.test(value);
    case 'percent':
      return typeof value === 'number' && Number.isFinite(value) && hasOneDecimal(value);
    case 'date':
      return typeof value === 'string' && DATE_VALUE.test(value);
    case 'month':
      return typeof value === 'string' && MONTH_VALUE.test(value);
    case 'datetime':
      return typeof value === 'string' && isDateTime(value);
  }
};

export const ReportCellSchema = z.union([z.string(), z.number(), z.null()]);

export const ReportColumnSchema = z
  .object({ key: z.string().regex(/^[a-z][A-Za-z0-9]*$/), label: z.string().min(1), type: ReportColumnTypeSchema })
  .meta({ id: 'ReportColumn' });
export type ReportColumn = z.infer<typeof ReportColumnSchema>;

export const ReportRowSchema = z
  .object({ key: z.string().min(1), values: z.record(z.string(), ReportCellSchema) })
  .meta({ id: 'ReportRow' });
export type ReportRow = z.infer<typeof ReportRowSchema>;

const checkValues = (
  columns: readonly ReportColumn[],
  values: Record<string, ReportCell>,
  path: (string | number)[],
  ctx: z.RefinementCtx,
): void => {
  const keys = new Set(columns.map((column) => column.key));
  for (const key of Object.keys(values)) {
    if (!keys.has(key)) ctx.addIssue({ code: 'custom', path: [...path, key], message: 'Coluna desconhecida' });
  }
  for (const column of columns) {
    if (!(column.key in values)) {
      ctx.addIssue({ code: 'custom', path: [...path, column.key], message: 'Coluna sem valor' });
    } else if (!reportCellMatches(column.type, values[column.key]!)) {
      ctx.addIssue({ code: 'custom', path: [...path, column.key], message: `Valor fora do tipo ${column.type}` });
    }
  }
};

export const ReportTableSchema = z
  .object({
    code: ReportCodeSchema,
    title: z.string(),
    generatedAt: IsoDateTimeSchema,
    /** A consulta resolvida: as unidades de fato usadas, o agrupamento e a comparação com os padrões. */
    query: z.object({
      unitIds: z.array(UuidSchema),
      from: IsoDateSchema.nullable(),
      to: IsoDateSchema.nullable(),
      groupBy: ReportGroupSchema,
      compare: ReportCompareSchema,
      comparedFrom: IsoDateSchema.nullable(),
      comparedTo: IsoDateSchema.nullable(),
      vaccineId: UuidSchema.nullable(),
      packageId: UuidSchema.nullable(),
      lossReason: StockLossReasonSchema.nullable(),
    }),
    units: z.array(z.object({ id: UuidSchema, name: z.string() })),
    columns: z.array(ReportColumnSchema).min(1),
    rows: z.array(ReportRowSchema),
    /** Totais no formato das linhas (o percentual é recalculado, nunca somado), ou nulo. */
    totals: z.record(z.string(), ReportCellSchema).nullable(),
    /** Avisos do relatório (ex.: "Lotes sem custo entram a zero."). */
    notes: z.array(z.string()),
    /** Passou de `REPORT_MAX_ROWS` linhas. */
    truncated: z.boolean(),
  })
  .superRefine((table, ctx) => {
    const keys = table.columns.map((column) => column.key);
    if (!hasNoDuplicates(keys)) ctx.addIssue({ code: 'custom', path: ['columns'], message: 'Coluna repetida' });
    if (!hasNoDuplicates(table.rows.map((row) => row.key)))
      ctx.addIssue({ code: 'custom', path: ['rows'], message: 'Linha repetida' });
    table.rows.forEach((row, index) => checkValues(table.columns, row.values, ['rows', index, 'values'], ctx));
    if (table.totals) checkValues(table.columns, table.totals, ['totals'], ctx);
  })
  .meta({ id: 'ReportTable' });
export type ReportTable = z.infer<typeof ReportTableSchema>;

/** `GET /reports/catalog` (`reports.read` em alguma unidade): os relatórios que a pessoa vê e onde exporta. */
export const ReportCatalogItemSchema = z
  .object({
    code: ReportCodeSchema,
    /** Unidades em que a pessoa vê o relatório. */
    unitIds: z.array(UuidSchema),
    /** Unidades em que a pessoa exporta (`reports.export`); vazia se não exporta. */
    exportUnitIds: z.array(UuidSchema),
  })
  .meta({ id: 'ReportCatalogItem' });
export type ReportCatalogItem = z.infer<typeof ReportCatalogItemSchema>;
export const ReportCatalogSchema = listOf(ReportCatalogItemSchema).meta({ id: 'ReportCatalog' });
export type ReportCatalog = z.infer<typeof ReportCatalogSchema>;

/**
 * `GET /reports/options` (`reports.read` em alguma unidade; 0.20.2): as vacinas e os pacotes ativos da rede para os
 * filtros dos relatórios. Só id e nome: quem lê relatórios não precisa de `stock.read` nem de `packages.read` para
 * escolher o filtro.
 */
export const ReportOptionsSchema = z
  .object({
    vaccines: z.array(z.object({ id: UuidSchema, name: z.string() })),
    packages: z.array(z.object({ id: UuidSchema, name: z.string() })),
  })
  .meta({ id: 'ReportOptions' });
export type ReportOptions = z.infer<typeof ReportOptionsSchema>;

// ---------------------------------------------------------------- CSV (RL2)

const brDate = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const brMonth = (iso: string): string => `${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Data e hora `dd/mm/aaaa hh:mm` no fuso indicado. */
export const reportDateTimeLabel = (iso: string, timeZone: string): string => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('pt-BR', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(iso))
      .map((part) => [part.type, part.value]),
  );
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
};

/** Texto da célula no CSV (vírgula decimal, datas brasileiras, sem separador de milhar). */
export const reportCsvValue = (type: ReportColumnType, value: ReportCell, timeZone: string): string => {
  if (value === null) return '';
  switch (type) {
    case 'money':
    case 'signed_money':
      return String(value).replace('.', ',');
    case 'percent':
      return (value as number).toFixed(1).replace('.', ',');
    case 'date':
      return brDate(String(value));
    case 'month':
      return brMonth(String(value));
    case 'datetime':
      return reportDateTimeLabel(String(value), timeZone);
    default:
      return String(value);
  }
};

const FORMULA_START = /^[=+\-@\t\r]/;

/** Texto livre no CSV: apóstrofo antes de fórmula; aspas quando tem `;`, aspas ou quebra de linha. */
export const reportCsvText = (text: string): string => {
  const safe = FORMULA_START.test(text) ? `'${text}` : text;
  return /[;"\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

const csvCell = (type: ReportColumnType, value: ReportCell, timeZone: string): string =>
  type === 'text' ? reportCsvText(value === null ? '' : String(value)) : reportCsvValue(type, value, timeZone);

/** Período legível do envelope (`01/11/2026 a 30/11/2026`), ou nulo. */
const periodLabel = (from: string | null, to: string | null): string | null =>
  from && to ? `${brDate(from)} a ${brDate(to)}` : null;

/**
 * O CSV do relatório (RL2): BOM UTF-8, `;`, CRLF. Um bloco de cabeçalho (relatório, unidades, período,
 * agrupamento, comparação, gerado em), uma linha em branco, a tabela, os totais e as observações. Só agregados.
 */
export const reportToCsv = (table: ReportTable, options: { timeZone: string; generatedBy?: string }): string => {
  const line = (cells: string[]) => cells.join(';');
  const meta: [string, string | null][] = [
    ['Relatório', table.title],
    ['Unidades', table.units.map((unit) => unit.name).join(', ')],
    REPORT_CATALOG[table.code].period === 'as_of'
      ? ['Posição em', table.query.to ? brDate(table.query.to) : null]
      : ['Período', periodLabel(table.query.from, table.query.to)],
    ['Agrupamento', REPORT_GROUP_LABELS[table.query.groupBy]],
    [
      'Comparação',
      table.query.compare === 'none'
        ? null
        : `${REPORT_COMPARE_LABELS[table.query.compare]} (${periodLabel(table.query.comparedFrom, table.query.comparedTo) ?? ''})`,
    ],
    ['Gerado em', reportDateTimeLabel(table.generatedAt, options.timeZone)],
    ['Gerado por', options.generatedBy ?? null],
  ];
  const lines: string[] = meta
    .filter((entry): entry is [string, string] => entry[1] !== null)
    .map(([label, value]) => line([reportCsvText(label), reportCsvText(value)]));
  lines.push('');
  lines.push(line(table.columns.map((column) => reportCsvText(column.label))));
  for (const row of table.rows) {
    lines.push(
      line(table.columns.map((column) => csvCell(column.type, row.values[column.key] ?? null, options.timeZone))),
    );
  }
  if (table.totals) {
    const totals = table.totals;
    lines.push(
      line(
        table.columns.map((column, index) =>
          index === 0 && totals[column.key] === null
            ? 'Total'
            : csvCell(column.type, totals[column.key] ?? null, options.timeZone),
        ),
      ),
    );
  }
  if (table.truncated) lines.push('', reportCsvText(`Relatório cortado em ${REPORT_MAX_ROWS} linhas.`));
  if (table.notes.length > 0) {
    lines.push('');
    for (const note of table.notes) lines.push(line([reportCsvText('Observação'), reportCsvText(note)]));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
};

/** Nome do arquivo, sem dado pessoal: `doses-aplicadas_2026-11-01_2026-11-30.csv` (ou com a data da foto). */
export const reportFileName = (table: ReportTable, extension = 'csv'): string => {
  const slug = REPORT_CATALOG[table.code].slug;
  const { from, to } = table.query;
  const asOf = REPORT_CATALOG[table.code].period === 'as_of';
  const dates = from && to ? (asOf ? to : `${from}_${to}`) : table.generatedAt.slice(0, 10);
  return `${slug}_${dates}.${extension}`;
};

/** `dd/mm/aaaa` (para a tela e a impressão). */
export const reportDateLabel = brDate;
/** `mm/aaaa`. */
export const reportMonthLabel = brMonth;
