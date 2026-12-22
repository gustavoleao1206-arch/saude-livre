import { z } from 'zod';
import { VaccineCardGroupSchema } from './catalog.js';
import {
  ActiveStatusSchema,
  cleanMultilineText,
  cleanText,
  CursorQuerySchema,
  hasNoDuplicates,
  IsoDateTimeSchema,
  listOf,
  pageOf,
  PersonStampSchema,
  searchText,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { ApplicationDoseSchema } from './applications.js';
import { PercentValueSchema } from './finance.js';
import { allocateLargestRemainder, MoneyValueSchema } from './money.js';
import { DoseEntitlementStatusSchema } from './sales.js';
import { unknownTermFields } from './package-term-fields.js';

/*
 * M09 Pacotes de vacinação — C-18 (0.14.0; `.ai/architecture/M09-pacotes.md`, seção 3; ADR-0016).
 * O pacote é fixo no catálogo da rede (P1). A composição é versionada: editar cria a versão seguinte, e a
 * venda (C-19) guarda a versão vendida. O termo do pacote (P9) segue o modelo dos termos do M02.
 * Ler: `packages.read`. Gerir o catálogo e o termo: `packages.manage` (rede, sensível).
 * Os preços do pacote e a venda chegam na C-19.
 */

export const PACKAGE_ITEMS_MAX = 20;
export const PACKAGE_DOSES_MAX = 10;
export const PACKAGE_AGE_MAX_MONTHS = 1_200;
export const PACKAGE_INTERVAL_MAX_DAYS = 3_650;
export const PACKAGE_TERM_BODY_MAX = 20_000;
/** (0.14.2) Alertas da unidade (P3): dose com a previsão vencida há mais de 30 dias; pacote sem aplicação há 90. */
/** (0.19.0, Q2) Prazo de uso do pacote, em meses (vazio = sem prazo, como no P3). */
export const PACKAGE_USAGE_MAX_MONTHS = 120;
/** (0.19.0, Q1) Unidades autorizadas além da unidade da venda (do mesmo CNPJ dela). */
export const PACKAGE_UNITS_MAX = 50;
export const PACKAGE_DOSE_OVERDUE_DAYS = 30;
export const PACKAGE_STALLED_DAYS = 90;

// ---------------------------------------------------------------- composição (versões)

/** Uma vacina da composição: quantas doses e o intervalo sugerido entre elas (dias). */
export const VaccinePackageItemSchema = z
  .object({
    position: z.number().int().min(1),
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    /** Linha do cartão da vacina hoje (a troca da C-19 é pela mesma linha, P6). */
    cardGroup: VaccineCardGroupSchema.nullable(),
    doses: z.number().int().min(1).max(PACKAGE_DOSES_MAX),
    intervalDays: z.number().int().min(1).max(PACKAGE_INTERVAL_MAX_DAYS).nullable(),
  })
  .meta({ id: 'VaccinePackageItem' });
export type VaccinePackageItem = z.infer<typeof VaccinePackageItemSchema>;

/** Versão da composição. Só inclusão: a venda guarda a versão que vendeu. */
export const VaccinePackageVersionSchema = z
  .object({
    id: UuidSchema,
    number: z.number().int().min(1),
    items: z.array(VaccinePackageItemSchema).min(1),
    totalDoses: z.number().int().min(1),
    /**
     * (0.19.0) Condições comerciais da versão, gravadas com a composição: valem as da data da venda.
     * - `usageMonths`: prazo de uso a partir da confirmação (Q2); nulo = sem prazo. Vencido, a dose não é aplicada nem
     *   agendada, e o valor dela volta pelo cancelamento (P4), sem perda.
     * - `units`: unidades autorizadas a aplicar e agendar, além da unidade da venda (Q1). Só valem as do mesmo CNPJ da
     *   unidade da venda; entre CNPJs, só depois do acerto da Etapa 7. Vazio = só a unidade da venda.
     */
    usageMonths: z.number().int().min(1).max(PACKAGE_USAGE_MAX_MONTHS).nullable(),
    units: z.array(z.object({ id: UuidSchema, name: z.string() })),
    created: PersonStampSchema,
  })
  .meta({ id: 'VaccinePackageVersion' });
export type VaccinePackageVersion = z.infer<typeof VaccinePackageVersionSchema>;

export const VaccinePackageSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    description: z.string().nullable(),
    /** Faixa etária indicada (meses). Fora dela, a venda só avisa (C-19). */
    ageFromMonths: z.number().int().min(0).nullable(),
    ageToMonths: z.number().int().min(0).nullable(),
    status: ActiveStatusSchema,
    /** Trava otimista do cadastro (nome, faixa, situação e composição). */
    version: z.number().int().min(1),
    current: VaccinePackageVersionSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'VaccinePackage' });
export type VaccinePackage = z.infer<typeof VaccinePackageSchema>;

/** Detalhe: o pacote com todas as versões da composição, da mais nova para a mais antiga. */
export const VaccinePackageDetailSchema = VaccinePackageSchema.extend({
  versions: z.array(VaccinePackageVersionSchema).min(1),
}).meta({ id: 'VaccinePackageDetail' });
export type VaccinePackageDetail = z.infer<typeof VaccinePackageDetailSchema>;

export const VaccinePackageListQuerySchema = CursorQuerySchema.extend({
  q: searchText(80).optional(),
  status: ActiveStatusSchema.optional(),
});
export type VaccinePackageListQuery = z.input<typeof VaccinePackageListQuerySchema>;
export const VaccinePackagePageSchema = pageOf(VaccinePackageSchema).meta({ id: 'VaccinePackagePage' });
export type VaccinePackagePage = z.infer<typeof VaccinePackagePageSchema>;

const MonthsSchema = z
  .number({ error: 'Informe a idade em meses' })
  .int('Informe a idade em meses inteiros')
  .min(0, 'A idade não pode ser negativa')
  .max(PACKAGE_AGE_MAX_MONTHS, `No máximo ${PACKAGE_AGE_MAX_MONTHS} meses`);

export const VaccinePackageItemRequestSchema = z
  .object({
    vaccineId: z.uuid({ error: 'Selecione a vacina' }),
    doses: z
      .number({ error: 'Informe o número de doses' })
      .int('Informe um número inteiro de doses')
      .min(1, 'Ao menos uma dose')
      .max(PACKAGE_DOSES_MAX, `No máximo ${PACKAGE_DOSES_MAX} doses`),
    intervalDays: z
      .number({ error: 'Informe o intervalo em dias' })
      .int('Informe o intervalo em dias inteiros')
      .min(1, 'O intervalo é de ao menos 1 dia')
      .max(PACKAGE_INTERVAL_MAX_DAYS, `No máximo ${PACKAGE_INTERVAL_MAX_DAYS} dias`)
      .nullable()
      .default(null),
  })
  .refine((v) => v.doses > 1 || v.intervalDays === null, {
    path: ['intervalDays'],
    message: 'O intervalo só vale para mais de uma dose',
  })
  .meta({ id: 'VaccinePackageItemRequest' });
export type VaccinePackageItemRequest = z.input<typeof VaccinePackageItemRequestSchema>;

/** Composição: uma linha por vacina, na ordem de aplicação; a vacina precisa estar ativa e ter linha do cartão. */
const ItemsSchema = z
  .array(VaccinePackageItemRequestSchema)
  .min(1, 'Inclua ao menos uma vacina')
  .max(PACKAGE_ITEMS_MAX, `No máximo ${PACKAGE_ITEMS_MAX} vacinas`)
  .refine((items) => hasNoDuplicates(items.map((i) => i.vaccineId)), 'Cada vacina entra uma vez só (use as doses)');

/** (0.19.0) Condições comerciais da versão (Q1 e Q2). */
const ConditionsFields = {
  usageMonths: z
    .number({ error: 'Informe o prazo em meses' })
    .int('Informe o prazo em meses inteiros')
    .min(1, 'O prazo é de ao menos 1 mês')
    .max(PACKAGE_USAGE_MAX_MONTHS, `No máximo ${PACKAGE_USAGE_MAX_MONTHS} meses`)
    .nullable()
    .default(null),
  unitIds: z
    .array(z.uuid({ error: 'Selecione a unidade' }))
    .max(PACKAGE_UNITS_MAX, `No máximo ${PACKAGE_UNITS_MAX} unidades`)
    .refine(hasNoDuplicates, 'Unidade repetida')
    .default([]),
};

const ageRangeOk = (v: { ageFromMonths: number | null; ageToMonths: number | null }) =>
  v.ageFromMonths === null || v.ageToMonths === null || v.ageFromMonths <= v.ageToMonths;
const AGE_RANGE_ISSUE = { path: ['ageToMonths'], message: 'A idade final não pode ser menor que a inicial' };

const PackageFieldsSchema = z.object({
  name: cleanText(2, 120),
  description: cleanMultilineText(1, 500).nullable().default(null),
  ageFromMonths: MonthsSchema.nullable().default(null),
  ageToMonths: MonthsSchema.nullable().default(null),
});

export const VaccinePackageCreateRequestSchema = PackageFieldsSchema.extend({ items: ItemsSchema, ...ConditionsFields })
  .refine(ageRangeOk, AGE_RANGE_ISSUE)
  .meta({ id: 'VaccinePackageCreateRequest' });
export type VaccinePackageCreateRequest = z.input<typeof VaccinePackageCreateRequestSchema>;

/** Nome, descrição e faixa. A composição muda por versão nova; a situação, por desativar e reativar. */
export const VaccinePackageUpdateRequestSchema = PackageFieldsSchema.extend({ version: VersionSchema })
  .refine(ageRangeOk, AGE_RANGE_ISSUE)
  .meta({ id: 'VaccinePackageUpdateRequest' });
export type VaccinePackageUpdateRequest = z.input<typeof VaccinePackageUpdateRequestSchema>;

/**
 * Composição ou condições novas (a próxima versão). As vendas já feitas continuam com a versão delas (composição, prazo
 * e unidades da data da venda).
 */
export const VaccinePackageVersionCreateRequestSchema = z
  .object({ version: VersionSchema, items: ItemsSchema, ...ConditionsFields })
  .meta({ id: 'VaccinePackageVersionCreateRequest' });
export type VaccinePackageVersionCreateRequest = z.input<typeof VaccinePackageVersionCreateRequestSchema>;

/** (0.19.0) `POST /vaccine-packages/:id/duplicate` (`packages.manage`): pacote novo com a versão atual (composição e condições). */
export const VaccinePackageDuplicateRequestSchema = z
  .object({ name: cleanText(2, 120) })
  .meta({ id: 'VaccinePackageDuplicateRequest' });
export type VaccinePackageDuplicateRequest = z.input<typeof VaccinePackageDuplicateRequestSchema>;

/**
 * (0.19.0) `GET /vaccine-packages/:id/pricing?unitId` (`packages.read`): o resumo comercial na unidade, pela composição
 * atual. Cada vacina com o preço avulso vigente × doses; a soma do avulso, o preço do pacote e o desconto em reais e em %.
 * Sem algum preço avulso, a soma, o desconto e o percentual ficam nulos.
 */
export const VaccinePackagePricingQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });
export type VaccinePackagePricingQuery = z.input<typeof VaccinePackagePricingQuerySchema>;
export const VaccinePackagePricingSchema = z
  .object({
    packageId: UuidSchema,
    unitId: UuidSchema,
    versionNumber: z.number().int().min(1),
    items: z.array(
      z.object({
        position: z.number().int().min(1),
        vaccineId: UuidSchema,
        vaccineName: z.string(),
        doses: z.number().int().min(1),
        unitPrice: MoneyValueSchema.nullable(),
        subtotal: MoneyValueSchema.nullable(),
      }),
    ),
    listTotal: MoneyValueSchema.nullable(),
    packagePrice: MoneyValueSchema.nullable(),
    discount: MoneyValueSchema.nullable(),
    discountPercent: PercentValueSchema.nullable(),
  })
  .meta({ id: 'VaccinePackagePricing' });
export type VaccinePackagePricing = z.infer<typeof VaccinePackagePricingSchema>;

/**
 * (0.19.0, Q2) Último dia de uso da dose: a data da confirmação (no fuso da unidade) mais o prazo em meses. No mês sem o
 * dia, vale o último dia do mês (31/01 + 1 mês = 28 ou 29/02). Sem prazo, nulo.
 */
export const packageUsableUntil = (confirmedOn: string, usageMonths: number | null): string | null => {
  if (usageMonths === null) return null;
  const [y, m, d] = confirmedOn.split('-').map(Number) as [number, number, number];
  const total = m - 1 + usageMonths;
  const year = y + Math.floor(total / 12);
  const month = total % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(d, last);
  return `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

export const VaccinePackageStatusRequestSchema = z
  .object({ version: VersionSchema })
  .meta({ id: 'VaccinePackageStatusRequest' });
export type VaccinePackageStatusRequest = z.input<typeof VaccinePackageStatusRequestSchema>;

// ---------------------------------------------------------------- termo do pacote (P9)

export const PackageTermStatusSchema = z.enum(['draft', 'published'], { error: 'Selecione a situação' });
export type PackageTermStatus = z.infer<typeof PackageTermStatusSchema>;
export const PACKAGE_TERM_STATUS_LABELS: Record<PackageTermStatus, string> = {
  draft: 'Rascunho',
  published: 'Publicado',
};

export const PackageTermSchema = z
  .object({
    id: UuidSchema,
    version: z.number().int().min(1),
    status: PackageTermStatusSchema,
    body: z.string(),
    /** A versão publicada mais nova: é a que a venda grava (C-19). */
    current: z.boolean(),
    created: PersonStampSchema,
    published: PersonStampSchema.nullable(),
  })
  .meta({ id: 'PackageTerm' });
export type PackageTerm = z.infer<typeof PackageTermSchema>;

/**
 * `GET /package-terms` (`packages.read`) → publicados; rascunhos só para quem tem `packages.manage` (rede).
 * Ordem: versão decrescente.
 */
export const PackageTermListSchema = listOf(PackageTermSchema).meta({ id: 'PackageTermList' });
export type PackageTermList = z.infer<typeof PackageTermListSchema>;

/**
 * `POST /package-terms` (`packages.manage`) → rascunho com a próxima versão (201).
 * `POST /package-terms/:id/publish` publica (rascunho → publicado; o texto nunca muda). O texto passa pelo
 * jurídico antes da publicação (`.ai/legal/termo-pacote-vacinas-minuta.md`).
 */
export const PackageTermDraftRequestSchema = z
  .object({ body: cleanMultilineText(20, PACKAGE_TERM_BODY_MAX) })
  .superRefine((v, ctx) => {
    // (0.87.0, ADR-0065) Um campo que o sistema não preenche sairia impresso com as chaves.
    const unknown = unknownTermFields(v.body);
    if (unknown.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['body'],
        message: `Campo desconhecido no texto: ${unknown.map((f) => `{{${f}}}`).join(', ')}`,
      });
    }
  })
  .meta({ id: 'PackageTermDraftRequest' });
export type PackageTermDraftRequest = z.input<typeof PackageTermDraftRequestSchema>;

// ---------------------------------------------------------------- troca de vacina (P6)

/**
 * (0.14.3) `GET /dose-entitlements/:id/package-swap-options` (`sales.write` na unidade da venda): as vacinas ativas da
 * mesma linha do cartão da dose do pacote, menos a atual. É a lista do diálogo de troca: quem vende não precisa ler o
 * catálogo do estoque (`stock.read`). Dose sem linha do cartão: lista vazia.
 */
export const PackageSwapOptionsSchema = z
  .object({
    entitlementId: UuidSchema,
    cardGroup: VaccineCardGroupSchema.nullable(),
    items: z.array(z.object({ vaccineId: UuidSchema, vaccineName: z.string() })),
  })
  .meta({ id: 'PackageSwapOptions' });
export type PackageSwapOptions = z.infer<typeof PackageSwapOptionsSchema>;

// ---------------------------------------------------------------- dinheiro do pacote (P4, ADR-0016)

/**
 * Rateio do total do item de pacote pelas doses (C-19), na proporção do preço avulso de cada dose, em
 * centavos, pelo maior resto: a soma fecha com o total. Cada preço avulso precisa ser maior que zero.
 */
export const packageAllocationCents = (itemTotalCents: bigint, listPricesCents: readonly bigint[]): bigint[] => {
  if (listPricesCents.length === 0) throw new RangeError('pacote sem doses');
  if (listPricesCents.some((p) => p <= 0n)) throw new RangeError('dose sem preço avulso');
  return allocateLargestRemainder(itemTotalCents, listPricesCents);
};

/** Situação de cada dose do item depois do cancelamento em análise. */
export const PACKAGE_REFUND_DOSE_STATES = ['applied', 'kept', 'cancelled'] as const;
export type PackageRefundDoseState = (typeof PACKAGE_REFUND_DOSE_STATES)[number];

export interface PackageRefundInput {
  /** Total do item (já com os descontos): o que o cliente paga pelo pacote. */
  readonly itemTotalCents: bigint;
  /** Todas as doses do item, com o preço avulso da data da venda e a situação depois deste cancelamento. */
  readonly doses: readonly { readonly listPriceCents: bigint; readonly state: PackageRefundDoseState }[];
  /** Devoluções anteriores do mesmo item. */
  readonly alreadyRefundedCents: bigint;
}

/**
 * Quanto devolver ao cancelar doses de um pacote (P4 e P7; M09 3.4). A mesma função na API e na tela:
 * - cobrado pelo avulso (C) = soma do preço avulso das doses aplicadas e das que continuam;
 * - devolução acumulada permitida = máx(0, total do item − C);
 * - devolução agora = máx(0, permitida − já devolvido).
 * Sem dose aplicada e cancelando todas, devolve tudo. Nunca devolve mais que o pago nem cobra a diferença.
 */
export const packageRefundCents = (input: PackageRefundInput): bigint => {
  if (input.itemTotalCents < 0n || input.alreadyRefundedCents < 0n) throw new RangeError('valores negativos');
  const charged = input.doses
    .filter((d) => d.state !== 'cancelled')
    .reduce((sum, d) => {
      if (d.listPriceCents < 0n) throw new RangeError('valores negativos');
      return sum + d.listPriceCents;
    }, 0n);
  const allowed = input.itemTotalCents > charged ? input.itemTotalCents - charged : 0n;
  return allowed > input.alreadyRefundedCents ? allowed - input.alreadyRefundedCents : 0n;
};

// ---------------------------------------------------------------- previsão das doses (P3)

export interface PackageDoseTiming {
  /** Posição da vacina na composição e a dose dela. */
  readonly position: number;
  readonly doseIndex: number;
  /** Intervalo sugerido entre as doses da vacina (dias). */
  readonly intervalDays: number | null;
  /** Aplicação não estornada da dose (ISO), se houver. */
  readonly appliedAt: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Previsão de cada dose do pacote (P3; M09 3.5): a 1ª dose de cada vacina vale a partir da venda; as seguintes, a partir
 * da dose anterior da mesma vacina (a aplicação, se houve; senão, a previsão dela) mais o intervalo sugerido. As doses
 * não vencem: a previsão serve aos alertas e à tela. O cartão de vacinas continua sendo a referência clínica.
 */
export const packageDueDates = (soldAt: string, doses: readonly PackageDoseTiming[]): string[] => {
  const byKey = new Map(doses.map((d) => [`${String(d.position)}:${String(d.doseIndex)}`, d]));
  const memo = new Map<string, number>();
  const due = (d: PackageDoseTiming): number => {
    const key = `${String(d.position)}:${String(d.doseIndex)}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    const prev = d.doseIndex > 1 ? byKey.get(`${String(d.position)}:${String(d.doseIndex - 1)}`) : undefined;
    const base = prev ? (prev.appliedAt ? Date.parse(prev.appliedAt) : due(prev)) : Date.parse(soldAt);
    const at = prev ? base + (d.intervalDays ?? 0) * DAY_MS : base;
    memo.set(key, at);
    return at;
  };
  return doses.map((d) => new Date(due(d)).toISOString());
};

// ---------------------------------------------------------------- (0.19.1, C-26) "Meus pacotes"

/**
 * `GET /patients/:id/packages?unitId=` (`sales.read` ou `applications.write` na unidade): os pacotes da pessoa que a
 * unidade atende, os vendidos nela e os que valem nela (Q1, mesmo CNPJ). Leitura auditada (`package.statement_viewed`).
 */
export const PatientPackagesQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });
export type PatientPackagesQuery = z.input<typeof PatientPackagesQuerySchema>;

const UnitRefSchema = z.object({ id: UuidSchema, name: z.string() });

/** Uma linha por dose contratada: a situação, a previsão, o agendamento em aberto e, aplicada, onde, lote e quem. */
export const PatientPackageDoseSchema = z
  .object({
    entitlementId: UuidSchema,
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    /** Posição da vacina na composição; `doseIndex` de `vaccineDoses` ("2ª de 2"). */
    position: z.number().int().min(1),
    doseIndex: z.number().int().min(1),
    vaccineDoses: z.number().int().min(1),
    status: DoseEntitlementStatusSchema,
    /** Data prevista (`packageDueDates`). */
    dueAt: IsoDateTimeSchema,
    /** Prazo vencido com a dose a aplicar (Q2): o valor volta pelo cancelamento. */
    expired: z.boolean(),
    /** Só o estado é visível sem acesso na unidade do evento. Não confundir com vínculo ausente. */
    scheduledRestricted: z.boolean().optional(),
    applicationRestricted: z.boolean().optional(),
    scheduled: z.object({ appointmentId: UuidSchema, startsAt: IsoDateTimeSchema, unit: UnitRefSchema }).nullable(),
    application: z
      .object({
        applicationId: UuidSchema,
        appliedAt: IsoDateTimeSchema,
        dose: ApplicationDoseSchema,
        unit: UnitRefSchema,
        lot: z.object({ id: UuidSchema, number: z.string() }),
        professional: z.object({ userId: UuidSchema, name: z.string() }),
      })
      .nullable(),
    cancelledAt: IsoDateTimeSchema.nullable(),
  })
  .meta({ id: 'PatientPackageDose' });
export type PatientPackageDose = z.infer<typeof PatientPackageDoseSchema>;

export const PatientPackageSchema = z
  .object({
    saleId: UuidSchema,
    saleNumber: z.number().int().min(1),
    saleItemId: UuidSchema,
    /** Unidade da venda (a venda fica nela, Q1). */
    soldUnit: UnitRefSchema,
    /** Data da compra (confirmação) e quem confirmou a venda. */
    sold: PersonStampSchema,
    payer: z.object({ personId: UuidSchema, name: z.string() }).nullable(),
    packageId: UuidSchema,
    packageName: z.string(),
    versionNumber: z.number().int().min(1),
    usableUntil: z.iso.date().nullable(),
    /** Contratadas = aplicadas + disponíveis + canceladas. Disponível = a aplicar (inclui as agendadas). */
    contracted: z.number().int().min(0),
    applied: z.number().int().min(0),
    available: z.number().int().min(0),
    cancelled: z.number().int().min(0),
    /** Próximo retorno: o agendamento mais próximo; sem agendamento, a menor data prevista das disponíveis. */
    nextReturn: z
      .object({ kind: z.enum(['scheduled', 'due']), at: IsoDateTimeSchema, unit: UnitRefSchema.nullable() })
      .nullable(),
    /**
     * Valores do item do pacote: o total, o pago (a parte do pago líquido da venda, pelo rateio dos totais dos itens)
     * e o que falta receber da pessoa. As parcelas do cartão são do financeiro (recebíveis da credenciadora).
     */
    // Sem leitura da venda na unidade de origem os valores são restritos. Nulo não representa uma venda gratuita.
    total: MoneyValueSchema.nullable(),
    paid: MoneyValueSchema.nullable(),
    toReceive: MoneyValueSchema.nullable(),
    doses: z.array(PatientPackageDoseSchema),
  })
  .meta({ id: 'PatientPackage' });
export type PatientPackage = z.infer<typeof PatientPackageSchema>;

export const PatientPackageListSchema = z
  .object({ personId: UuidSchema, unitId: UuidSchema, items: z.array(PatientPackageSchema) })
  .meta({ id: 'PatientPackageList' });
export type PatientPackageList = z.infer<typeof PatientPackageListSchema>;

// ---------------------------------------------------------------- (0.19.2, C-27) relatórios e demanda para as compras

/** Período máximo dos relatórios dos pacotes (dias). */
export const PACKAGE_REPORT_MAX_DAYS = 366;

/**
 * `GET /package-reports/summary` (`sales.read` ou `reports.read` na unidade): o resumo dos pacotes da unidade no período
 * (datas no fuso dela), com os filtros de pacote e de vacina. Só contagens e valores, sem nomes: as pessoas a chamar
 * estão na lista "doses compradas" do CRM, que confere o consentimento.
 */
export const PackageReportQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  from: z.iso.date({ error: 'Informe o início do período' }),
  to: z.iso.date({ error: 'Informe o fim do período' }),
  packageId: z.uuid({ error: 'Selecione o pacote' }).optional(),
  vaccineId: z.uuid({ error: 'Selecione a vacina' }).optional(),
});
export type PackageReportQuery = z.input<typeof PackageReportQuerySchema>;

const DoseCountsSchema = z.object({
  /** Aplicadas no período, na unidade (sem as estornadas). */
  applied: z.number().int().min(0),
  /** Hoje: a aplicar sem agendamento, agendadas (inclui as reservadas) e vencidas (Q2), das vendidas na unidade. */
  pending: z.number().int().min(0),
  scheduled: z.number().int().min(0),
  expired: z.number().int().min(0),
});

export const PackageReportSchema = z
  .object({
    unitId: UuidSchema,
    from: z.iso.date(),
    to: z.iso.date(),
    packageId: UuidSchema.nullable(),
    vaccineId: UuidSchema.nullable(),
    /** Pacotes vendidos (confirmados) na unidade no período, com o total, o recebido e o que falta receber. */
    sold: z.object({
      packages: z.number().int().min(0),
      total: MoneyValueSchema,
      received: MoneyValueSchema,
      toReceive: MoneyValueSchema,
    }),
    doses: DoseCountsSchema,
    /** Pessoas a chamar: dose a aplicar, sem agendamento e com a previsão até o fim do período. */
    toCall: z.object({ people: z.number().int().min(0), doses: z.number().int().min(0) }),
    byPackage: z.array(
      z.object({
        packageId: UuidSchema,
        packageName: z.string(),
        sold: z.number().int().min(0),
        total: MoneyValueSchema,
        received: MoneyValueSchema,
        toReceive: MoneyValueSchema,
        doses: DoseCountsSchema,
      }),
    ),
    byVaccine: z.array(z.object({ vaccineId: UuidSchema, vaccineName: z.string(), doses: DoseCountsSchema })),
  })
  .meta({ id: 'PackageReport' });
export type PackageReport = z.infer<typeof PackageReportSchema>;

/**
 * `GET /package-reports/demand` (`stock.read`, `sales.read` ou `reports.read`): para orientar as compras, por vacina, nas
 * unidades de quem lê (ou na escolhida): as doses que a clínica ainda precisa entregar (pacote e avulsa), as agendadas
 * no período e o estoque disponível de cada unidade.
 */
export const PackageDemandQuerySchema = z.object({
  from: z.iso.date({ error: 'Informe o início do período' }),
  to: z.iso.date({ error: 'Informe o fim do período' }),
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  vaccineId: z.uuid({ error: 'Selecione a vacina' }).optional(),
});
export type PackageDemandQuery = z.input<typeof PackageDemandQuerySchema>;

const demandCount = z.number().int().nonnegative();
const demandCoverage = {
  scheduled: demandCount,
  reserved: demandCount,
  fromFreeStock: demandCount,
  missing: demandCount,
  fromOrders: demandCount,
  projectedMissing: demandCount,
};
/** Cobertura da agenda, sem expor pacientes, horários, contratos ou dados comerciais do fornecedor. */
const PackageCoverageSchema = z.object({
  ...demandCoverage,
  withoutDate: demandCount,
  firstShortage: z.iso.date().nullable(),
  firstProjectedShortage: z.iso.date().nullable(),
  units: z.array(
    z.object({
      ...demandCoverage,
      unitId: UuidSchema,
      unitName: z.string(),
      withoutDate: demandCount,
      firstShortage: z.iso.date().nullable(),
      firstProjectedShortage: z.iso.date().nullable(),
      days: z.array(z.object({ date: z.iso.date(), ...demandCoverage })),
    }),
  ),
});
export type PackageCoverage = z.infer<typeof PackageCoverageSchema>;

export const PackageDemandSchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    unitIds: z.array(UuidSchema),
    items: z.array(
      z.object({
        vaccineId: UuidSchema,
        vaccineName: z.string(),
        /** Doses vendidas ainda a aplicar (sem as de pacote vencidas): de pacote e avulsas. */
        toDeliver: z.object({ packages: z.number().int().min(0), single: z.number().int().min(0) }),
        /** Doses em agendamentos ativos no período (vendidas ou a vender na chegada). */
        scheduled: z.number().int().min(0),
        /** Disponível hoje por unidade: em mãos, menos reservado e bloqueado, nos lotes não vencidos. */
        stock: z.array(z.object({ unitId: UuidSchema, unitName: z.string(), available: z.number().int() })),
        /** Soma da falta por unidade e dia. Sem compensar com outro local ou contar uma reserva duas vezes. */
        missingForScheduled: z.number().int().min(0),
        /** Opcional por compatibilidade com respostas anteriores. A API atual sempre envia a memória. */
        coverage: PackageCoverageSchema.optional(),
      }),
    ),
  })
  .meta({ id: 'PackageDemand' });
export type PackageDemand = z.infer<typeof PackageDemandSchema>;
