import { z } from 'zod';
import {
  AccountingLegalEntitySchema,
  AccountingMonthSchema,
  accountingScopeFields,
  oneAccountingScope,
} from './accounting.js';
import {
  cleanText,
  CursorQuerySchema,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  searchText,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { centsToMoney, MoneySchema, moneyToCents, MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * (0.77.0, ADR-0058) Imobilizado: o cadastro dos bens e a depreciação de cada mês, que entra sozinha no diário do Contábil.
 * Ver: `accounting.read`. Mudar: `accounting.manage`. O mapa em arquivo: `fiscal.export`. Todas de rede.
 */

// ---------------------------------------------------------------- tipos

export const FIXED_ASSET_USES = ['service', 'administrative'] as const;
export const FixedAssetUseSchema = z.enum(FIXED_ASSET_USES, { error: 'Selecione o uso' });
export type FixedAssetUse = z.infer<typeof FixedAssetUseSchema>;
/** O uso decide a conta: na vacinação, a depreciação é custo; no administrativo, despesa. */
export const FIXED_ASSET_USE_LABELS: Record<FixedAssetUse, string> = {
  service: 'Vacinação',
  administrative: 'Administrativo',
};

export interface FixedAssetKindRule {
  readonly key: string;
  readonly label: string;
  /** A posição do Anexo III da IN RFB 1.700/2017; nula quando não há referência. */
  readonly reference: string | null;
  /** A vida útil admitida pela Receita, em meses; nula quando a pessoa precisa informar. */
  readonly lifeMonths: number | null;
  readonly use: FixedAssetUse;
}
export const FIXED_ASSET_KINDS = [
  { key: 'cold_chain', label: 'Câmara fria ou refrigerador', reference: '8418', lifeMonths: 120, use: 'service' },
  { key: 'power', label: 'Gerador ou nobreak', reference: '8502 e 8504', lifeMonths: 120, use: 'service' },
  { key: 'medical', label: 'Equipamento de saúde', reference: '9018 e 9025', lifeMonths: 120, use: 'service' },
  { key: 'climate', label: 'Ar-condicionado', reference: '8415', lifeMonths: 120, use: 'administrative' },
  { key: 'furniture', label: 'Móveis', reference: '9402 e 9403', lifeMonths: 120, use: 'administrative' },
  { key: 'computer', label: 'Computador', reference: '8471', lifeMonths: 60, use: 'administrative' },
  { key: 'telecom', label: 'Telefonia e rede', reference: '8517', lifeMonths: 60, use: 'administrative' },
  { key: 'car', label: 'Automóvel', reference: '8703', lifeMonths: 60, use: 'administrative' },
  { key: 'motorcycle', label: 'Motocicleta', reference: '8711', lifeMonths: 48, use: 'administrative' },
  { key: 'installation', label: 'Instalações', reference: 'Instalações', lifeMonths: 120, use: 'administrative' },
  { key: 'other', label: 'Outro', reference: null, lifeMonths: null, use: 'administrative' },
] as const satisfies readonly FixedAssetKindRule[];
export type FixedAssetKind = (typeof FIXED_ASSET_KINDS)[number]['key'];
export const FixedAssetKindSchema = z.enum(
  FIXED_ASSET_KINDS.map((k) => k.key) as [FixedAssetKind, ...FixedAssetKind[]],
  { error: 'Selecione o tipo' },
);
export const fixedAssetKindRule = (kind: FixedAssetKind): FixedAssetKindRule =>
  FIXED_ASSET_KINDS.find((k) => k.key === kind)!;

/** `purchase`: comprado pelo Contas a pagar, que já lança o custo; `prior`: já era da empresa, sem conta a pagar no CRM. */
export const FIXED_ASSET_SOURCES = ['purchase', 'prior'] as const;
export const FixedAssetSourceSchema = z.enum(FIXED_ASSET_SOURCES, { error: 'Selecione de onde veio' });
export type FixedAssetSource = z.infer<typeof FixedAssetSourceSchema>;

export const FIXED_ASSET_DISPOSALS = ['sold', 'discarded', 'lost'] as const;
export const FixedAssetDisposalKindSchema = z.enum(FIXED_ASSET_DISPOSALS, { error: 'Selecione o motivo da baixa' });
export type FixedAssetDisposalKind = z.infer<typeof FixedAssetDisposalKindSchema>;
export const FIXED_ASSET_DISPOSAL_LABELS: Record<FixedAssetDisposalKind, string> = {
  sold: 'Venda',
  discarded: 'Descarte',
  lost: 'Perda ou roubo',
};

// ---------------------------------------------------------------- a conta

/** Abaixo disso, por unidade, a compra pode ir direto para despesa (RIR/2018, art. 313, § 1º). */
export const FIXED_ASSET_EXPENSE_LIMIT = '1200.00';
export const FIXED_ASSET_MAX_LIFE_MONTHS = 600;

const monthIndex = (isoMonth: string): number => Number(isoMonth.slice(0, 4)) * 12 + Number(isoMonth.slice(5, 7)) - 1;

export interface DepreciationInput {
  readonly cost: string;
  readonly lifeMonths: number;
  /** AAAA-MM-DD; nulo enquanto o bem não entrou em uso. */
  readonly inServiceOn: string | null;
  readonly disposedOn: string | null;
}
/** Meses depreciados até o mês, incluídos o de entrada em uso e o da baixa. */
export const depreciatedMonths = (a: DepreciationInput, month: string): number => {
  if (a.inServiceOn === null) return 0;
  const last = a.disposedOn !== null && a.disposedOn.slice(0, 7) < month ? a.disposedOn.slice(0, 7) : month;
  return Math.min(Math.max(monthIndex(last) - monthIndex(a.inServiceOn) + 1, 0), a.lifeMonths);
};
/** O acumulado depois de `months` quotas, meio para cima: no último mês da vida, é o custo inteiro. */
export const accumulatedDepreciation = (costCents: bigint, lifeMonths: number, months: number): bigint => {
  const life = BigInt(lifeMonths);
  return (costCents * BigInt(months) * 2n + life) / (life * 2n);
};
/** A depreciação do mês: o que já havia, a quota e o acumulado. Na soma, as quotas fecham no custo. */
export const depreciationOf = (
  a: DepreciationInput,
  month: string,
): { before: bigint; quota: bigint; accumulated: bigint } => {
  const cost = moneyToCents(a.cost);
  const upTo = depreciatedMonths(a, month);
  const accumulated = accumulatedDepreciation(cost, a.lifeMonths, upTo);
  const ended = a.disposedOn !== null && a.disposedOn.slice(0, 7) < month;
  const before = ended
    ? accumulated
    : accumulatedDepreciation(cost, a.lifeMonths, depreciatedMonths(a, previousMonth(month)));
  return { before, quota: accumulated - before, accumulated };
};
const previousMonth = (month: string): string => {
  const index = monthIndex(month) - 1;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
};

/**
 * A vida útil sugerida. O bem comprado usado fica com o maior prazo entre a metade da vida do bem novo e o que resta dela
 * (RIR/2018, art. 322).
 */
export const suggestedLifeMonths = (
  kind: FixedAssetKind,
  used: { firstUsedOn: string; acquiredOn: string } | null = null,
): number | null => {
  const life = fixedAssetKindRule(kind).lifeMonths;
  if (life === null || used === null) return life;
  const age = Math.max(monthIndex(used.acquiredOn) - monthIndex(used.firstUsedOn), 0);
  return Math.max(Math.ceil(life / 2), life - age);
};

/** O que conferir no cadastro: só avisa, não impede. */
export const fixedAssetNotices = (a: {
  kind: FixedAssetKind;
  cost: string;
  lifeMonths: number;
  acquiredOn: string;
  firstUsedOn: string | null;
  /** O mês de início do Contábil, no bem sem conta a pagar. */
  priorTo?: string;
}): string[] => {
  const notices: string[] = [];
  if (a.priorTo !== undefined && a.acquiredOn.slice(0, 7) >= a.priorTo) {
    notices.push(
      'O Contábil já tinha começado nesta data. Se a empresa comprou o bem, lance a conta a pagar e cadastre a partir dela.',
    );
  }
  const admitted = suggestedLifeMonths(
    a.kind,
    a.firstUsedOn === null ? null : { firstUsedOn: a.firstUsedOn, acquiredOn: a.acquiredOn },
  );
  if (admitted !== null && a.lifeMonths < admitted) {
    notices.push(
      `A vida útil está menor que a admitida pela Receita (${lifeLabel(admitted)}). Sem prova técnica, a diferença não abate o imposto. Confira com o contador.`,
    );
  }
  if (moneyToCents(a.cost) <= moneyToCents(FIXED_ASSET_EXPENSE_LIMIT)) {
    notices.push(
      'Bem de até R$ 1.200,00 pode ir direto para despesa, se não fizer parte de um conjunto. Nesse caso, troque a categoria da conta e não cadastre o bem.',
    );
  }
  return notices;
};
/** "10 anos", "5 anos e 6 meses", "8 meses". */
export const lifeLabel = (months: number): string => {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const parts = [
    ...(years > 0 ? [`${String(years)} ${years === 1 ? 'ano' : 'anos'}`] : []),
    ...(rest > 0 ? [`${String(rest)} ${rest === 1 ? 'mês' : 'meses'}`] : []),
  ];
  return parts.join(' e ');
};

// ---------------------------------------------------------------- leitura

const UnitRefSchema = z.object({ id: UuidSchema, name: z.string() });

export const FixedAssetRowSchema = z
  .object({
    id: UuidSchema,
    /** Sequencial da rede. */
    number: z.number().int().min(1),
    name: z.string(),
    kind: FixedAssetKindSchema,
    use: FixedAssetUseSchema,
    /** Onde estava no fim do mês consultado. */
    unit: UnitRefSchema,
    legalEntity: AccountingLegalEntitySchema,
    acquiredOn: IsoDateSchema,
    inServiceOn: IsoDateSchema.nullable(),
    lifeMonths: z.number().int().min(1),
    disposedOn: IsoDateSchema.nullable(),
    cost: MoneyValueSchema,
    /** A depreciação até o mês anterior, a do mês e a soma. */
    before: MoneyValueSchema,
    quota: MoneyValueSchema,
    accumulated: MoneyValueSchema,
    /** O custo menos a depreciação; zero no bem já baixado. */
    bookValue: MoneyValueSchema,
  })
  .meta({ id: 'FixedAssetRow' });
export type FixedAssetRow = z.infer<typeof FixedAssetRowSchema>;

export const FIXED_ASSET_SITUATIONS = ['active', 'waiting', 'disposed'] as const;
export const FIXED_ASSET_SITUATION_LABELS: Record<(typeof FIXED_ASSET_SITUATIONS)[number], string> = {
  active: 'Em uso',
  waiting: 'Ainda não entrou em uso',
  disposed: 'Baixados',
};
/** `GET /accounting/fixed-assets` (`accounting.read`; cursor): os bens do mês, pelo número. Sem situação: os da empresa e os baixados no mês. */
export const FixedAssetQuerySchema = CursorQuerySchema.extend({
  ...accountingScopeFields,
  month: AccountingMonthSchema,
  kind: FixedAssetKindSchema.optional(),
  situation: z.enum(FIXED_ASSET_SITUATIONS, { error: 'Selecione a situação' }).optional(),
  /** Nome, número, marca, modelo ou número de série. */
  search: searchText(60).optional(),
}).superRefine(oneAccountingScope);
export type FixedAssetQuery = z.input<typeof FixedAssetQuerySchema>;
export type FixedAssetQueryParsed = z.output<typeof FixedAssetQuerySchema>;
export const FixedAssetPageSchema = pageOf(FixedAssetRowSchema)
  .extend({
    /** Os totais do filtro inteiro, e não só da página. O bem baixado no mês só entra na quota: o resto já saiu do balancete. */
    summary: z.object({
      count: z.number().int().min(0),
      cost: MoneyValueSchema,
      quota: MoneyValueSchema,
      accumulated: MoneyValueSchema,
      bookValue: MoneyValueSchema,
    }),
  })
  .meta({ id: 'FixedAssetPage' });
export type FixedAssetPage = z.infer<typeof FixedAssetPageSchema>;

export const FixedAssetPurchaseSchema = z
  .object({
    /** A conta a pagar (a primeira parcela, quando há várias). */
    titleId: UuidSchema,
    description: z.string(),
    supplierName: z.string(),
    documentNumber: z.string().nullable(),
    issuedOn: IsoDateSchema,
    unit: UnitRefSchema,
    legalEntityId: UuidSchema,
    total: MoneyValueSchema,
    registered: MoneyValueSchema,
    /** O que ainda não virou bem. */
    missing: MoneyValueSchema,
  })
  .meta({ id: 'FixedAssetPurchase' });
export type FixedAssetPurchase = z.infer<typeof FixedAssetPurchaseSchema>;
/** `GET /accounting/fixed-assets/options` (`accounting.read`): o que falta cadastrar e os equipamentos da cadeia de frio livres. */
export const FixedAssetOptionsSchema = z
  .object({
    purchases: z.array(FixedAssetPurchaseSchema),
    equipments: z.array(
      z.object({
        id: UuidSchema,
        name: z.string(),
        unitId: UuidSchema,
        manufacturer: z.string().nullable(),
        model: z.string().nullable(),
        serialNumber: z.string().nullable(),
      }),
    ),
  })
  .meta({ id: 'FixedAssetOptions' });
export type FixedAssetOptions = z.infer<typeof FixedAssetOptionsSchema>;

export const FixedAssetSchema = FixedAssetRowSchema.extend({
  source: FixedAssetSourceSchema,
  /** A unidade em que foi cadastrado, antes das mudanças. */
  firstUnit: UnitRefSchema,
  title: z
    .object({
      id: UuidSchema,
      description: z.string(),
      supplierName: z.string(),
      documentNumber: z.string().nullable(),
      /** O que a compra lançou no Imobilizado e a soma dos bens dela. Iguais quando está tudo certo. */
      total: MoneyValueSchema,
      registered: MoneyValueSchema,
    })
    .nullable(),
  firstUsedOn: IsoDateSchema.nullable(),
  manufacturer: z.string().nullable(),
  model: z.string().nullable(),
  serialNumber: z.string().nullable(),
  equipment: z.object({ id: UuidSchema, name: z.string() }).nullable(),
  note: z.string().nullable(),
  created: PersonStampSchema,
  updated: PersonStampSchema.nullable(),
  moves: z.array(
    z.object({
      id: UuidSchema,
      from: UnitRefSchema,
      to: UnitRefSchema,
      movedOn: IsoDateSchema,
      moved: ReasonStampSchema,
    }),
  ),
  disposal: z
    .object({
      kind: FixedAssetDisposalKindSchema,
      disposedOn: IsoDateSchema,
      /** O valor contábil que foi para o resultado. */
      writtenOff: MoneyValueSchema,
      disposed: ReasonStampSchema,
    })
    .nullable(),
  /** As baixas que foram desfeitas, da mais antiga para a mais nova. */
  undoneDisposals: z.array(
    z.object({
      id: UuidSchema,
      kind: FixedAssetDisposalKindSchema,
      disposedOn: IsoDateSchema,
      disposed: ReasonStampSchema,
      undone: ReasonStampSchema,
    }),
  ),
  cancelled: ReasonStampSchema.nullable(),
  /** A depreciação de cada ano, do primeiro ao último da vida (ou da baixa). */
  years: z.array(
    z.object({
      year: z.number().int(),
      quota: MoneyValueSchema,
      accumulated: MoneyValueSchema,
      bookValue: MoneyValueSchema,
    }),
  ),
  version: z.number().int().min(1),
}).meta({ id: 'FixedAsset' });
/** `GET /accounting/fixed-assets/:id` (`accounting.read`): a ficha, com os valores do mês corrente. */
export type FixedAsset = z.infer<typeof FixedAssetSchema>;

/** A depreciação ano a ano, do primeiro mês até o fim da vida ou a baixa. */
export const depreciationYears = (
  a: DepreciationInput,
): { year: number; quota: string; accumulated: string; bookValue: string }[] => {
  if (a.inServiceOn === null) return [];
  const cost = moneyToCents(a.cost);
  const first = monthIndex(a.inServiceOn);
  const end = first + a.lifeMonths - 1;
  const last = a.disposedOn === null ? end : Math.min(end, monthIndex(a.disposedOn));
  const years: { year: number; quota: string; accumulated: string; bookValue: string }[] = [];
  let before = 0n;
  for (let year = Math.floor(first / 12); year <= Math.floor(last / 12); year += 1) {
    const accumulated = depreciationOf(a, `${String(year).padStart(4, '0')}-12`).accumulated;
    years.push({
      year,
      quota: centsToMoney(accumulated - before),
      accumulated: centsToMoney(accumulated),
      bookValue: centsToMoney(cost - accumulated),
    });
    before = accumulated;
  }
  return years;
};

// ---------------------------------------------------------------- mudanças

const LifeMonthsSchema = z
  .number({ error: 'Informe a vida útil' })
  .int('Use um número inteiro de meses')
  .min(1, 'Informe a vida útil em meses')
  .max(FIXED_ASSET_MAX_LIFE_MONTHS, 'A vida útil vai até 50 anos');
const CostSchema = MoneySchema.refine((v) => moneyToCents(v) > 0n, 'O custo precisa ser maior que zero');
const detailFields = {
  name: cleanText(2, 120),
  kind: FixedAssetKindSchema,
  use: FixedAssetUseSchema,
  cost: CostSchema,
  acquiredOn: IsoDateSchema,
  /** Quando foi instalado e começou a ser usado; nulo enquanto não entrou em uso. */
  inServiceOn: IsoDateSchema.nullable(),
  lifeMonths: LifeMonthsSchema,
  /** O primeiro uso, no bem comprado usado. */
  firstUsedOn: IsoDateSchema.nullable(),
  manufacturer: nullableFormField(cleanText(1, 80)),
  model: nullableFormField(cleanText(1, 80)),
  serialNumber: nullableFormField(cleanText(1, 60)),
  equipmentId: z.uuid({ error: 'Selecione o equipamento' }).nullable(),
  note: nullableFormField(cleanText(3, 500)),
};
const dates = (
  v: { acquiredOn: string; inServiceOn: string | null; firstUsedOn: string | null },
  ctx: z.RefinementCtx,
): void => {
  if (v.inServiceOn !== null && v.inServiceOn < v.acquiredOn) {
    ctx.addIssue({ code: 'custom', path: ['inServiceOn'], message: 'O uso começa na data da compra ou depois' });
  }
  if (v.firstUsedOn !== null && v.firstUsedOn > v.acquiredOn) {
    ctx.addIssue({ code: 'custom', path: ['firstUsedOn'], message: 'O primeiro uso vem antes da compra' });
  }
};

/** `POST /accounting/fixed-assets` (`accounting.manage`; `Idempotency-Key`). */
export const FixedAssetCreateRequestSchema = z
  .object({
    source: FixedAssetSourceSchema,
    /** A conta a pagar da compra (qualquer parcela dela). */
    titleId: z.uuid({ error: 'Selecione a compra' }).nullable().default(null),
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    ...detailFields,
    firstUsedOn: detailFields.firstUsedOn.default(null),
    manufacturer: detailFields.manufacturer.default(null),
    model: detailFields.model.default(null),
    serialNumber: detailFields.serialNumber.default(null),
    equipmentId: detailFields.equipmentId.default(null),
    note: detailFields.note.default(null),
  })
  .superRefine((v, ctx) => {
    dates(v, ctx);
    if ((v.source === 'purchase') !== (v.titleId !== null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['titleId'],
        message: v.source === 'purchase' ? 'Selecione a compra' : 'O bem que já era da empresa não tem conta a pagar',
      });
    }
  })
  .meta({ id: 'FixedAssetCreateRequest' });
export type FixedAssetCreateRequest = z.input<typeof FixedAssetCreateRequestSchema>;

/** `PATCH /accounting/fixed-assets/:id` (`accounting.manage`): a ficha inteira. A compra e a unidade não mudam por aqui. */
export const FixedAssetUpdateRequestSchema = z
  .object({ ...detailFields, version: VersionSchema })
  .superRefine(dates)
  .meta({ id: 'FixedAssetUpdateRequest' });
export type FixedAssetUpdateRequest = z.input<typeof FixedAssetUpdateRequestSchema>;

/** `POST /accounting/fixed-assets/:id/moves` (`accounting.manage`; `Idempotency-Key`): mudança de unidade. */
export const FixedAssetMoveRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    movedOn: IsoDateSchema,
    reason: cleanText(3, 300),
    version: VersionSchema,
  })
  .meta({ id: 'FixedAssetMoveRequest' });
export type FixedAssetMoveRequest = z.input<typeof FixedAssetMoveRequestSchema>;

/** `POST /accounting/fixed-assets/:id/disposal` (`accounting.manage`; `Idempotency-Key`). */
export const FixedAssetDisposalRequestSchema = z
  .object({
    kind: FixedAssetDisposalKindSchema,
    disposedOn: IsoDateSchema,
    reason: cleanText(3, 300),
    version: VersionSchema,
  })
  .meta({ id: 'FixedAssetDisposalRequest' });
export type FixedAssetDisposalRequest = z.input<typeof FixedAssetDisposalRequestSchema>;

/** `POST /accounting/fixed-assets/:id/disposal/undo` e `/:id/cancel` (`accounting.manage`; `Idempotency-Key`). */
export const FixedAssetReasonRequestSchema = z
  .object({ reason: cleanText(3, 300), version: VersionSchema })
  .meta({ id: 'FixedAssetReasonRequest' });
export type FixedAssetReasonRequest = z.input<typeof FixedAssetReasonRequestSchema>;

// ---------------------------------------------------------------- arquivo

/** `GET /accounting/fixed-assets/export` (`fiscal.export`, de rede; CSRF na leitura): o mapa do mês, em CSV ou Excel. */
export const FixedAssetExportQuerySchema = z
  .object({
    ...accountingScopeFields,
    month: AccountingMonthSchema,
    format: z.enum(['csv', 'xlsx'], { error: 'Selecione o formato' }),
  })
  .superRefine(oneAccountingScope);
export type FixedAssetExportQuery = z.infer<typeof FixedAssetExportQuerySchema>;
export const FIXED_ASSET_EXPORT_COLUMNS = [
  'Número',
  'Bem',
  'Tipo',
  'Uso',
  'CNPJ',
  'Unidade',
  'Data da compra',
  'Início do uso',
  'Vida útil (meses)',
  'Custo',
  'Depreciação anterior',
  'Depreciação do mês',
  'Depreciação acumulada',
  'Valor contábil',
  'Data da baixa',
] as const;
/** Nome do arquivo, sem dado pessoal (o CNPJ ou a raiz é da empresa). */
export const fixedAssetExportFileName = (owner: string, month: string, format: 'csv' | 'xlsx'): string =>
  `imobilizado_${owner}_${month}.${format}`;
