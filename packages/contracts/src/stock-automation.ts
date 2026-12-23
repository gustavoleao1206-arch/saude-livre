import { z } from 'zod';
import { CommercialUnitSchema, NfeAccessKeySchema } from './nfe.js';
import {
  CursorSchema,
  IsoDateTimeSchema,
  limitSchema,
  listOf,
  pageOf,
  PersonStampSchema,
  UuidSchema,
} from './common.js';
import { MoneyValueSchema, UnitPriceValueSchema } from './money.js';
import { RECEIPT_GTIN_STATUSES, RECEIPT_REVIEW_CODES } from './receipt-match.js';
import { IsoDateSchema } from './patients.js';
import {
  StockBlockOriginSchema,
  StockLossReasonSchema,
  StockLotRefSchema,
  SupplierProductCodeSchema,
  type StockMovementKind,
} from './stock.js';

/*
 * Central do estoque, etapa 2 (ADR-0045; contratos 0.51.0): automação operacional.
 * - Leitura do código do frasco ou da caixa (GS1) com a conferência no cadastro e nos lotes da unidade.
 * - Casamento dos itens da NF-e com as apresentações: código memorizado do fornecedor, GTIN e registro ANVISA; o nome
 *   só sugere.
 * - Central de reservas (só leitura; as ações ficam na agenda) e saídas num lugar só.
 * Nada aqui grava saldo: a leitura é sugestão e as listas leem o razão.
 */

// ---------------------------------------------------------------- leitura do código (GS1)

export const GS1_FORMATS = ['gs1', 'digital_link', 'gtin', 'unknown'] as const;

/** O que saiu do código (ver `parseGs1`). */
export const Gs1ReadingSchema = z
  .object({
    gtin: z.string().nullable(),
    lot: z.string().nullable(),
    expiresOn: IsoDateSchema.nullable(),
    producedOn: IsoDateSchema.nullable(),
    serial: z.string().nullable(),
    anvisaCode: z.string().nullable(),
    format: z.enum(GS1_FORMATS),
    problems: z.array(z.string()),
  })
  .meta({ id: 'Gs1Reading' });

/**
 * `POST /stock/scan` (`stock.read` na unidade). O código vai no corpo (pode trazer o separador GS, caractere 29). Sem
 * formato GS1 nem GTIN, o texto é procurado como número de lote (o lote digitado à mão).
 */
export const StockScanRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    code: z
      .string({ error: 'Leia ou digite o código' })
      .min(1, 'Leia ou digite o código')
      .max(500, 'Código longo demais'),
  })
  .meta({ id: 'StockScanRequest' });
export type StockScanRequest = z.input<typeof StockScanRequestSchema>;
export type StockScanRequestParsed = z.output<typeof StockScanRequestSchema>;

export const STOCK_SCAN_WARNINGS = [
  /** O GTIN lido não está em nenhuma apresentação do cadastro. */
  'gtin_unknown',
  /** Nenhum lote com esse número (da apresentação lida, quando houver GTIN). */
  'lot_not_found',
  /** O lote existe na rede, mas não tem dose física nesta unidade. */
  'lot_not_in_unit',
  /** O lote venceu (no dia da unidade): não é aplicado, reservado nem transferido. */
  'lot_expired',
  /** O lote tem doses bloqueadas nesta unidade (quarentena, recolhimento, perda pendente, vencido). */
  'lot_blocked',
  /** A validade do código é diferente da cadastrada no lote (erro de digitação no recebimento?). */
  'expiry_mismatch',
] as const;
export const StockScanWarningCodeSchema = z.enum(STOCK_SCAN_WARNINGS);
export type StockScanWarningCode = z.infer<typeof StockScanWarningCodeSchema>;

export const StockScanResultSchema = z
  .object({
    reading: Gs1ReadingSchema,
    /** Apresentações com o GTIN lido (normalmente uma). */
    products: z.array(
      z.object({
        id: UuidSchema,
        tradeName: z.string(),
        manufacturer: z.string(),
        vaccineId: UuidSchema,
        vaccineName: z.string(),
        gtin: z.string().nullable(),
        active: z.boolean(),
      }),
    ),
    /**
     * Lotes que conferem com a leitura, na ordem da validade. Com lote lido: os lotes com esse número (da apresentação,
     * se o GTIN foi lido). Só com GTIN: os lotes da apresentação com dose física na unidade. Números na unidade.
     */
    lots: z.array(
      z.object({
        lot: StockLotRefSchema,
        onHand: z.number().int(),
        available: z.number().int(),
        reserved: z.number().int(),
        blocked: z.number().int(),
        expired: z.boolean(),
        daysToExpiry: z.number().int(),
        blockOrigins: z.array(StockBlockOriginSchema),
        /** A validade lida é diferente da cadastrada. */
        expiryMismatch: z.boolean(),
      }),
    ),
    warnings: z.array(z.object({ code: StockScanWarningCodeSchema, message: z.string() })),
  })
  .meta({ id: 'StockScanResult' });
export type StockScanResult = z.infer<typeof StockScanResultSchema>;

// ---------------------------------------------------------------- casamento dos itens da nota

export const STOCK_MATCH_METHODS = ['supplier_code', 'gtin', 'anvisa'] as const;
export const StockMatchMethodSchema = z.enum(STOCK_MATCH_METHODS);
export type StockMatchMethod = z.infer<typeof StockMatchMethodSchema>;
export const STOCK_MATCH_METHOD_LABELS: Record<StockMatchMethod, string> = {
  supplier_code: 'Código do fornecedor (já usado antes)',
  gtin: 'GTIN da nota',
  anvisa: 'Registro ANVISA da nota',
};

/**
 * `POST /stock/receipts/match` (`stock.receive` na unidade). Para cada item da nota, a apresentação pelo código
 * memorizado do fornecedor, depois pelo GTIN, depois pelo registro ANVISA. Dois métodos que apontam apresentações
 * diferentes não escolhem: vêm como sugestões, com `conflict`. Sem nenhum, só sugestões pelo nome (nunca escolhidas).
 */
export const StockReceiptMatchRequestSchema = z
  .object({
    /** Somente no corpo da prévia. A chave jamais integra a URL. */
    invoiceKey: NfeAccessKeySchema.optional(),
    /** Consulta operacional em lote. O preço da nota é informado pela própria pessoa. */
    orderChecks: z
      .array(z.object({ orderItemId: UuidSchema, productId: UuidSchema, unitCostPerDose: UnitPriceValueSchema }))
      .min(1)
      .max(50)
      .optional(),
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    /**
     * (0.81.0, ADR-0061) Nulo enquanto o fornecedor da nota não está cadastrado: valem o GTIN, o registro ANVISA e o nome,
     * sem os códigos memorizados do fornecedor.
     */
    supplierId: z.uuid({ error: 'Selecione o fornecedor' }).nullable(),
    items: z
      .array(
        z.object({
          supplierCode: SupplierProductCodeSchema.nullable().default(null),
          gtin: z.string().max(20).nullable().default(null),
          anvisaCode: z.string().max(20).nullable().default(null),
          description: z.string().max(500).default(''),
          /** (0.93.0, ADR-0070) A unidade comercial como veio na nota ("CX"). */
          commercialUnitText: z.string().max(20).nullable().default(null),
          /** (0.93.0) O GTIN da unidade tributável, quando ela difere da comercial. Só sugere. */
          taxableGtin: z.string().max(20).nullable().default(null),
        }),
      )
      // (0.81.0) 100: vacinas e insumos da mesma nota são procurados juntos; cada um tem até 50 na entrada.
      .max(100),
  })
  .refine((v) => v.items.length > 0 || !!v.orderChecks?.length, {
    path: ['items'],
    message: 'Informe os itens da nota',
  })
  .refine((v) => v.supplierId !== null || !v.orderChecks?.length, {
    path: ['supplierId'],
    message: 'Selecione o fornecedor',
  })
  .meta({ id: 'StockReceiptMatchRequest' });
export type StockReceiptMatchRequest = z.input<typeof StockReceiptMatchRequestSchema>;
export type StockReceiptMatchRequestParsed = z.output<typeof StockReceiptMatchRequestSchema>;

const MatchProductSchema = z.object({
  id: UuidSchema,
  tradeName: z.string(),
  manufacturer: z.string(),
  vaccineName: z.string(),
});
/** (0.93.0) A sugestão com o motivo e com o que não combina, em pt-BR. */
const MatchSuggestionSchema = MatchProductSchema.extend({
  reasons: z.array(z.string()).optional(),
  cautions: z.array(z.string()).optional(),
});

export const StockReceiptMatchSchema = z
  .object({
    /** Só a entrada não estornada da unidade consultada, com stock.read. */
    existingReceiptId: UuidSchema.optional(),
    /** Na mesma ordem. Nulo quando o pedido não pode mais ser comparado. */
    aboveOrder: z.array(z.boolean().nullable()).optional(),
    items: z.array(
      z.object({
        /** A apresentação escolhida pelo método; nula quando nenhum método achou ou quando dois discordam. */
        productId: UuidSchema.nullable(),
        matchedBy: StockMatchMethodSchema.nullable(),
        /** Unidade comercial memorizada com o código (caixa, frasco, dose). */
        commercialUnit: CommercialUnitSchema.nullable(),
        /** O código memorizado aponta uma apresentação e o GTIN ou o registro, outra. */
        conflict: z.boolean(),
        /** Sugestões para a pessoa escolher (nome parecido ou os lados do conflito). Nunca escolhidas sozinhas. */
        suggestions: z.array(MatchSuggestionSchema),
        /** (0.93.0, ADR-0070) O GTIN da nota: válido, ausente ("SEM GTIN") ou inválido. */
        gtinStatus: z.enum(RECEIPT_GTIN_STATUSES).optional(),
        /** (0.93.0) O que mudou ou não combina: a tela pede confirmação antes de usar `productId`. */
        review: z.array(z.object({ code: z.enum(RECEIPT_REVIEW_CODES), message: z.string() })).optional(),
        /** (0.93.0) Apresentações desativadas com o mesmo código: citadas, nunca escolhidas. */
        inactive: z.array(MatchProductSchema.extend({ matchedBy: StockMatchMethodSchema })).optional(),
        /** (0.93.0) Quando o código do fornecedor foi confirmado pela última vez. */
        linkConfirmedAt: IsoDateTimeSchema.nullable().optional(),
        /** (0.70.0) O item é um insumo já conhecido, pelo código do fornecedor ou pelo GTIN; nulo se é vacina ou novo. */
        consumable: z
          .object({ id: UuidSchema, unitsPerPackage: z.number().int().min(1).nullable() })
          .nullable()
          .default(null),
      }),
    ),
  })
  .meta({ id: 'StockReceiptMatch' });
export type StockReceiptMatch = z.infer<typeof StockReceiptMatchSchema>;

// ---------------------------------------------------------------- códigos do produto no fornecedor

export const StockSupplierCodeSchema = z
  .object({
    id: UuidSchema,
    supplier: z.object({ id: UuidSchema, name: z.string() }),
    code: z.string(),
    product: MatchProductSchema,
    commercialUnit: CommercialUnitSchema,
    /** Quem vinculou (ou mudou o vínculo) e quando. */
    confirmed: PersonStampSchema,
    /** Último recebimento que usou o código. */
    lastReceiptId: UuidSchema.nullable(),
    lastUsedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'StockSupplierCode' });
export type StockSupplierCode = z.infer<typeof StockSupplierCodeSchema>;
export const StockSupplierCodeListSchema = listOf(StockSupplierCodeSchema).meta({ id: 'StockSupplierCodeList' });
export type StockSupplierCodeList = z.infer<typeof StockSupplierCodeListSchema>;

/** `GET /stock/supplier-codes` (`stock.catalog.manage`): até 500 vínculos, por fornecedor e código. */
export const StockSupplierCodeListQuerySchema = z.object({
  supplierId: UuidSchema.optional(),
  productId: UuidSchema.optional(),
});
export type StockSupplierCodeListQuery = z.input<typeof StockSupplierCodeListQuerySchema>;
export type StockSupplierCodeListQueryParsed = z.output<typeof StockSupplierCodeListQuerySchema>;
export const STOCK_SUPPLIER_CODE_LIST_LIMIT = 500;

// ---------------------------------------------------------------- central de reservas

export const STOCK_RESERVATION_ALERTS = [
  /** O horário do agendamento já passou e a dose continua reservada. */
  'past_appointment',
  /** O agendamento não está mais ativo (cancelado, remarcado, faltou, saiu) e a reserva continua. */
  'appointment_inactive',
  /** O lote reservado vence antes do dia do agendamento. */
  'expires_before_appointment',
  /** O lote reservado tem bloqueio na unidade (recolhimento, quarentena). */
  'lot_blocked',
] as const;
export const StockReservationAlertSchema = z.enum(STOCK_RESERVATION_ALERTS, { error: 'Selecione o aviso' });
export type StockReservationAlert = z.infer<typeof StockReservationAlertSchema>;
export const STOCK_RESERVATION_ALERT_LABELS: Record<StockReservationAlert, string> = {
  past_appointment: 'Horário já passou',
  appointment_inactive: 'Agendamento não está ativo',
  expires_before_appointment: 'Lote vence antes do agendamento',
  lot_blocked: 'Lote com bloqueio',
};
/** Linhas por consulta da central de reservas (as mais próximas primeiro). */
export const STOCK_RESERVATION_ROWS_LIMIT = 500;

/** `GET /stock/reservations` (`stock.read` em cada unidade; sem unidade, todas as que a pessoa lê). */
export const StockReservationsQuerySchema = z.object({
  unitId: UuidSchema.optional(),
  vaccineId: UuidSchema.optional(),
  alert: StockReservationAlertSchema.optional(),
});
export type StockReservationsQuery = z.input<typeof StockReservationsQuerySchema>;
export type StockReservationsQueryParsed = z.output<typeof StockReservationsQuerySchema>;

export const StockReservationRowSchema = z
  .object({
    reservationId: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    appointmentId: UuidSchema,
    startsAt: IsoDateTimeSchema,
    appointmentStatus: z.string(),
    /** Só para quem tem `patients.read` na unidade; para os outros, nulo. */
    patientName: z.string().nullable(),
    /** A dose vem de um pacote (direito à dose). */
    fromPackage: z.boolean(),
    lot: StockLotRefSchema,
    reservedAt: IsoDateTimeSchema,
    /** Dias desde a reserva. */
    ageDays: z.number().int(),
    alerts: z.array(StockReservationAlertSchema),
  })
  .meta({ id: 'StockReservationRow' });
export type StockReservationRow = z.infer<typeof StockReservationRowSchema>;

export const StockReservationListSchema = z
  .object({
    generatedAt: IsoDateTimeSchema,
    units: z.array(z.object({ id: UuidSchema, name: z.string() })),
    summary: z.object({
      /** Reservas ativas (doses), com os filtros de unidade e vacina, sem o filtro de aviso. */
      reservations: z.number().int(),
      withAlerts: z.number().int(),
      byAlert: z.record(StockReservationAlertSchema, z.number().int()),
    }),
    /** Por vacina: doses reservadas, disponíveis (lotes válidos) e reservadas para os próximos 7 dias. */
    byVaccine: z.array(
      z.object({
        vaccineId: UuidSchema,
        vaccineName: z.string(),
        reserved: z.number().int(),
        available: z.number().int(),
        next7Days: z.number().int(),
      }),
    ),
    /**
     * Reservado sem dono: lotes em que a soma das reservas ativas na unidade é diferente do reservado no saldo. Deve vir
     * vazio; qualquer linha é um erro a investigar.
     */
    mismatches: z.array(
      z.object({
        unitId: UuidSchema,
        unitName: z.string(),
        lot: StockLotRefSchema,
        balanceReserved: z.number().int(),
        activeReservations: z.number().int(),
      }),
    ),
    rows: z.array(StockReservationRowSchema),
    /** Havia mais linhas que o limite (`STOCK_RESERVATION_ROWS_LIMIT`). */
    truncated: z.boolean(),
  })
  .meta({ id: 'StockReservationList' });
export type StockReservationList = z.infer<typeof StockReservationListSchema>;

// ---------------------------------------------------------------- saídas

export const STOCK_OUTFLOW_CLASSES = [
  'application',
  'loss',
  'adjustment',
  'supplier_return',
  'receipt_reversal',
  'transfer',
] as const;
export const StockOutflowClassSchema = z.enum(STOCK_OUTFLOW_CLASSES, { error: 'Selecione o tipo de saída' });
export type StockOutflowClass = z.infer<typeof StockOutflowClassSchema>;
export const STOCK_OUTFLOW_CLASS_LABELS: Record<StockOutflowClass, string> = {
  application: 'Aplicação',
  loss: 'Perda',
  adjustment: 'Ajuste de inventário',
  supplier_return: 'Devolução ao fornecedor',
  receipt_reversal: 'Estorno de recebimento',
  transfer: 'Transferência enviada',
};
/** Tipo de lançamento de cada saída (todos tiram doses do físico). */
export const STOCK_OUTFLOW_KINDS: Record<StockOutflowClass, StockMovementKind> = {
  application: 'consume',
  loss: 'loss',
  adjustment: 'adjust_out',
  supplier_return: 'return_to_supplier',
  receipt_reversal: 'reversal',
  transfer: 'transfer_out',
};
/** Período máximo de uma consulta de saídas. */
export const STOCK_OUTFLOW_MAX_DAYS = 366;

/**
 * `GET /stock/outflows` (`stock.read` em cada unidade; sem unidade, todas as que a pessoa lê). Período padrão: os
 * últimos 30 dias da unidade; no máximo 366 dias.
 */
export const StockOutflowsQuerySchema = z
  .object({
    unitId: UuidSchema.optional(),
    from: IsoDateSchema.optional(),
    to: IsoDateSchema.optional(),
    class: StockOutflowClassSchema.optional(),
    vaccineId: UuidSchema.optional(),
    cursor: CursorSchema.optional(),
    limit: limitSchema(50, 200),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    path: ['to'],
    message: 'A data final deve ser igual ou posterior à inicial',
  });
export type StockOutflowsQuery = z.input<typeof StockOutflowsQuerySchema>;
export type StockOutflowsQueryParsed = z.output<typeof StockOutflowsQuerySchema>;

export const STOCK_OUTFLOW_SOURCES = ['application', 'inventory', 'request', 'transfer', 'receipt'] as const;

export const StockOutflowSchema = z
  .object({
    movementId: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    recordedAt: IsoDateTimeSchema,
    class: StockOutflowClassSchema,
    /** Motivo da perda (só nas perdas). */
    lossReason: StockLossReasonSchema.nullable(),
    lot: StockLotRefSchema,
    /** Doses que saíram (positivo). */
    doses: z.number().int().min(1),
    recordedBy: z.object({ id: UuidSchema, name: z.string() }).nullable(),
    /** O documento de origem (aplicação, inventário, pedido, transferência ou recebimento). */
    source: z.object({ type: z.enum(STOCK_OUTFLOW_SOURCES), id: UuidSchema }).nullable(),
    /**
     * (0.67.0) O custo gravado na saída: por dose e o total. Nulos sem `stock.costs.read`, na saída anterior ao custo
     * médio por CNPJ ou quando nenhuma dose tinha custo.
     */
    unitCost: UnitPriceValueSchema.nullable(),
    cost: MoneyValueSchema.nullable(),
    /** (0.67.0) Doses desta saída sem custo gravado (0 sem `stock.costs.read`). */
    dosesWithoutCost: z.number().int().nonnegative(),
  })
  .meta({ id: 'StockOutflow' });
export type StockOutflow = z.infer<typeof StockOutflowSchema>;

export const StockOutflowPageSchema = pageOf(StockOutflowSchema)
  .extend({
    from: IsoDateSchema,
    to: IsoDateSchema,
    /** Os valores em dinheiro vêm (a pessoa tem `stock.costs.read` em todas as unidades da consulta). */
    financial: z.boolean(),
    /** Totais do período inteiro (todas as páginas), por tipo de saída; com o filtro de vacina, sem o de tipo. */
    totals: z.array(
      z.object({
        class: StockOutflowClassSchema,
        movements: z.number().int(),
        doses: z.number().int(),
        /** A soma do custo gravado nas saídas; nulo sem `stock.costs.read`. */
        cost: MoneyValueSchema.nullable(),
        /** Doses sem custo gravado (não entram no custo). */
        dosesWithoutCost: z.number().int(),
      }),
    ),
    /** Estornos de aplicação no período (doses que voltaram): o uso líquido é aplicações − estornos. */
    applicationReversals: z.object({ movements: z.number().int(), doses: z.number().int() }),
  })
  .meta({ id: 'StockOutflowPage' });
export type StockOutflowPage = z.infer<typeof StockOutflowPageSchema>;
