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
import { allocateLargestRemainder } from './money.js';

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

const ageRangeOk = (v: { ageFromMonths: number | null; ageToMonths: number | null }) =>
  v.ageFromMonths === null || v.ageToMonths === null || v.ageFromMonths <= v.ageToMonths;
const AGE_RANGE_ISSUE = { path: ['ageToMonths'], message: 'A idade final não pode ser menor que a inicial' };

const PackageFieldsSchema = z.object({
  name: cleanText(2, 120),
  description: cleanMultilineText(1, 500).nullable().default(null),
  ageFromMonths: MonthsSchema.nullable().default(null),
  ageToMonths: MonthsSchema.nullable().default(null),
});

export const VaccinePackageCreateRequestSchema = PackageFieldsSchema.extend({ items: ItemsSchema })
  .refine(ageRangeOk, AGE_RANGE_ISSUE)
  .meta({ id: 'VaccinePackageCreateRequest' });
export type VaccinePackageCreateRequest = z.input<typeof VaccinePackageCreateRequestSchema>;

/** Nome, descrição e faixa. A composição muda por versão nova; a situação, por desativar e reativar. */
export const VaccinePackageUpdateRequestSchema = PackageFieldsSchema.extend({ version: VersionSchema })
  .refine(ageRangeOk, AGE_RANGE_ISSUE)
  .meta({ id: 'VaccinePackageUpdateRequest' });
export type VaccinePackageUpdateRequest = z.input<typeof VaccinePackageUpdateRequestSchema>;

/** Composição nova (a próxima versão). As vendas já feitas continuam com a versão delas. */
export const VaccinePackageVersionCreateRequestSchema = z
  .object({ version: VersionSchema, items: ItemsSchema })
  .meta({ id: 'VaccinePackageVersionCreateRequest' });
export type VaccinePackageVersionCreateRequest = z.input<typeof VaccinePackageVersionCreateRequestSchema>;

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
  .meta({ id: 'PackageTermDraftRequest' });
export type PackageTermDraftRequest = z.input<typeof PackageTermDraftRequestSchema>;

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
