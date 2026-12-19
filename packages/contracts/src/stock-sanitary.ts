import { z } from 'zod';
import { CnpjSchema } from './br.js';
import {
  cleanMultilineText,
  cleanText,
  CursorQuerySchema,
  IsoDateTimeSchema,
  listOf,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  UuidSchema,
} from './common.js';
import { MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';
import {
  StockBlockSchema,
  StockLossReasonSchema,
  StockLossResultSchema,
  StockLotRefSchema,
  StockQuarantineReasonSchema,
} from './stock.js';

/*
 * Central do estoque, etapa 4 (ADR-0045; contratos 0.54.0): gestão sanitária.
 * Bloquear é fácil e liberar é difícil: quem está no estoque bloqueia na hora; só quem tem `stock.quality.release`
 * libera, pela avaliação técnica registrada. O sistema nunca decide sozinho que uma dose continua boa (seção 38) e nunca
 * descarta sozinho (seção 10): a rotina do vencido só bloqueia.
 * - Avaliação técnica e impacto do bloqueio na agenda.
 * - Rede de frio: ocorrências do equipamento e lote no equipamento.
 * - Descartes com destino e arquivos; central de perdas.
 * - Rastreabilidade do lote e relatório do recolhimento.
 */

const Doses = z.number().int().min(0);
/** Texto da justificativa técnica (sempre com o porquê). */
const JustificationSchema = cleanMultilineText(10, 2000);
/** Referência do documento que sustenta a decisão (laudo, parecer do fabricante, estudo de estabilidade). */
const EvidenceSchema = cleanText(3, 300);

// ---------------------------------------------------------------- arquivos (seção 36)

/** Registro a que o arquivo pertence; quem envia precisa da permissão de criar esse registro. */
export const STOCK_ATTACHMENT_OWNERS = ['disposal', 'block_evaluation', 'equipment_event'] as const;
export const StockAttachmentOwnerSchema = z.enum(STOCK_ATTACHMENT_OWNERS, { error: 'Registro inválido' });
export type StockAttachmentOwner = z.infer<typeof StockAttachmentOwnerSchema>;
/** Tipos aceitos, conferidos pelo conteúdo (assinatura do arquivo), não pelo nome. */
export const STOCK_ATTACHMENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const;
export type StockAttachmentType = (typeof STOCK_ATTACHMENT_TYPES)[number];
export const STOCK_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
export const STOCK_ATTACHMENTS_PER_OWNER = 5;
/**
 * (0.75.0) Os arquivos que contam no limite. No descarte, os de antes do tipo do documento ficam de fora: cinco arquivos
 * antigos não impedem o laudo e a prova da inutilização.
 */
export const stockAttachmentsCounted = <T extends Pick<StockAttachment, 'ownerType' | 'document'>>(
  files: readonly T[],
): T[] => files.filter((f) => f.ownerType !== 'disposal' || f.document !== null);

/**
 * (0.75.0, ADR-0056) O que o arquivo do descarte comprova. O laudo e a prova da inutilização são os dois documentos que
 * tornam a perda de vacina dedutível no IRPJ (RIR/2018, art. 303, II, "a").
 */
export const STOCK_ATTACHMENT_DOCUMENTS = ['sanitary_report', 'destruction_proof', 'other'] as const;
export const StockAttachmentDocumentSchema = z.enum(STOCK_ATTACHMENT_DOCUMENTS, { error: 'Selecione o documento' });
export type StockAttachmentDocument = z.infer<typeof StockAttachmentDocumentSchema>;
export const STOCK_ATTACHMENT_DOCUMENT_LABELS: Record<StockAttachmentDocument, string> = {
  sanitary_report: 'Laudo da autoridade sanitária',
  destruction_proof: 'Prova da inutilização',
  other: 'Outro documento',
};

export const StockAttachmentSchema = z
  .object({
    id: UuidSchema,
    ownerType: StockAttachmentOwnerSchema,
    ownerId: UuidSchema,
    fileName: z.string(),
    contentType: z.enum(STOCK_ATTACHMENT_TYPES),
    sizeBytes: z.number().int().min(1),
    /** (0.75.0) Só no descarte; nulo nos arquivos de antes e nos outros registros. */
    document: StockAttachmentDocumentSchema.nullable(),
    created: PersonStampSchema,
  })
  .meta({ id: 'StockAttachment' });
export type StockAttachment = z.infer<typeof StockAttachmentSchema>;

/**
 * `POST /stock/attachments?ownerType&ownerId&fileName` com o arquivo no corpo (`Content-Type` do arquivo, até 5 MB).
 * O nome vai na consulta (sem caminho, até 120 caracteres); o conteúdo nunca vai na URL.
 */
export const StockAttachmentUploadQuerySchema = z
  .object({
    ownerType: StockAttachmentOwnerSchema,
    ownerId: z.uuid({ error: 'Registro inválido' }),
    fileName: cleanText(1, 120).refine((v) => !/[\\/]/.test(v), 'Nome de arquivo inválido'),
    /** (0.75.0) Só no descarte: o que o arquivo comprova. */
    document: StockAttachmentDocumentSchema.optional(),
  })
  .refine((q) => q.document === undefined || q.ownerType === 'disposal', {
    path: ['document'],
    message: 'O tipo do documento é só do descarte',
  });
export type StockAttachmentUploadQuery = z.input<typeof StockAttachmentUploadQuerySchema>;
export const StockAttachmentListQuerySchema = z.object({
  ownerType: StockAttachmentOwnerSchema,
  ownerId: z.uuid({ error: 'Registro inválido' }),
});
export type StockAttachmentListQuery = z.input<typeof StockAttachmentListQuerySchema>;
export const StockAttachmentListSchema = listOf(StockAttachmentSchema).meta({ id: 'StockAttachmentList' });
export type StockAttachmentList = z.infer<typeof StockAttachmentListSchema>;

// ---------------------------------------------------------------- avaliação técnica e impacto (seção 38)

export const STOCK_EVALUATION_DECISIONS = ['release', 'discard'] as const;
export const StockEvaluationDecisionSchema = z.enum(STOCK_EVALUATION_DECISIONS, { error: 'Selecione a decisão' });
export type StockEvaluationDecision = z.infer<typeof StockEvaluationDecisionSchema>;
export const STOCK_EVALUATION_DECISION_LABELS: Record<StockEvaluationDecision, string> = {
  release: 'Liberar para uso',
  discard: 'Descartar',
};

export const StockBlockEvaluationSchema = z
  .object({
    id: UuidSchema,
    blockId: UuidSchema,
    decision: StockEvaluationDecisionSchema,
    doses: z.number().int().min(1),
    justification: z.string(),
    evidence: z.string(),
    /** Descarte: o motivo da perda registrada. */
    lossReason: StockLossReasonSchema.nullable(),
    /** Descarte acima do limite: o pedido de perda que espera aprovação. */
    lossRequestId: UuidSchema.nullable(),
    evaluated: PersonStampSchema,
    attachments: z.array(StockAttachmentSchema),
  })
  .meta({ id: 'StockBlockEvaluation' });
export type StockBlockEvaluation = z.infer<typeof StockBlockEvaluationSchema>;

/**
 * `POST /stock/blocks/:id/evaluations` (`stock.quality.release` na unidade; idempotente): a avaliação técnica de um
 * bloqueio de qualidade. Liberar devolve as doses ao disponível (nunca de lote vencido ou em recolhimento); descartar
 * registra a perda com o bloqueio (a regra de 10 doses continua).
 */
export const StockBlockEvaluationRequestSchema = z
  .object({
    decision: StockEvaluationDecisionSchema,
    doses: z.number({ error: 'Informe as doses' }).int().min(1).max(1_000_000),
    justification: JustificationSchema,
    evidence: EvidenceSchema,
    lossReason: StockLossReasonSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.decision === 'discard' && !v.lossReason) {
      ctx.addIssue({ code: 'custom', path: ['lossReason'], message: 'Selecione o motivo da perda' });
    }
    if (v.decision === 'release' && v.lossReason) {
      ctx.addIssue({ code: 'custom', path: ['lossReason'], message: 'O motivo é só do descarte' });
    }
  })
  .meta({ id: 'StockBlockEvaluationRequest' });
export type StockBlockEvaluationRequest = z.input<typeof StockBlockEvaluationRequestSchema>;

export const StockBlockEvaluationResultSchema = z
  .object({
    evaluation: StockBlockEvaluationSchema,
    block: StockBlockSchema,
    /** Descarte: a perda lançada ou o pedido de perda. */
    loss: StockLossResultSchema.nullable(),
  })
  .meta({ id: 'StockBlockEvaluationResult' });
export type StockBlockEvaluationResult = z.infer<typeof StockBlockEvaluationResultSchema>;

/** Agendamento cujas reservas o bloqueio liberou e o que aconteceu depois. */
export const StockBlockAppointmentSchema = z
  .object({
    appointmentId: UuidSchema,
    itemId: UuidSchema,
    startsAt: IsoDateTimeSchema,
    appointmentStatus: z.string(),
    vaccineName: z.string(),
    /** Só para quem tem `patients.read` na unidade. */
    patientName: z.string().nullable(),
    /** A reserva que o item tem agora (outro lote pelo FEFO) ou vazio ("sem dose"). */
    nowReserved: z.object({ lotId: UuidSchema, lotNumber: z.string() }).nullable(),
  })
  .meta({ id: 'StockBlockAppointment' });
export type StockBlockAppointment = z.infer<typeof StockBlockAppointmentSchema>;

/** `GET /stock/blocks/:id` (`stock.read` na unidade): o bloqueio, as avaliações e os agendamentos afetados. */
export const StockBlockDetailSchema = z
  .object({
    block: StockBlockSchema,
    evaluations: z.array(StockBlockEvaluationSchema),
    appointments: z.array(StockBlockAppointmentSchema),
    /** Equipamento que motivou o bloqueio (nome), quando houver. */
    equipmentName: z.string().nullable(),
    /** O usuário atual pode registrar a avaliação técnica. */
    canEvaluate: z.boolean(),
  })
  .meta({ id: 'StockBlockDetail' });
export type StockBlockDetail = z.infer<typeof StockBlockDetailSchema>;

// ---------------------------------------------------------------- rede de frio (seção 37)

export const COLD_EQUIPMENT_EVENT_KINDS = [
  'maintenance',
  'calibration',
  'power_failure',
  'door_opening',
  'emergency_transfer',
  'battery_check',
  'occurrence',
] as const;
export const ColdEquipmentEventKindSchema = z.enum(COLD_EQUIPMENT_EVENT_KINDS, { error: 'Selecione o tipo' });
export type ColdEquipmentEventKind = z.infer<typeof ColdEquipmentEventKindSchema>;
export const COLD_EQUIPMENT_EVENT_KIND_LABELS: Record<ColdEquipmentEventKind, string> = {
  maintenance: 'Manutenção',
  calibration: 'Calibração',
  power_failure: 'Falha de energia',
  door_opening: 'Porta aberta',
  emergency_transfer: 'Transferência emergencial',
  battery_check: 'Verificação da bateria',
  occurrence: 'Outra ocorrência',
};
/** Tipos com próxima data (manutenção e calibração vencidas geram alerta). */
export const COLD_EQUIPMENT_EVENT_KINDS_WITH_DUE: readonly ColdEquipmentEventKind[] = ['maintenance', 'calibration'];

export const ColdEquipmentEventSchema = z
  .object({
    id: UuidSchema,
    equipmentId: UuidSchema,
    kind: ColdEquipmentEventKindSchema,
    startedAt: IsoDateTimeSchema,
    endedAt: IsoDateTimeSchema.nullable(),
    description: z.string(),
    /** Manutenção e calibração: a próxima data. */
    nextDueOn: IsoDateSchema.nullable(),
    /** Número do certificado ou da ordem de serviço. */
    reference: z.string().nullable(),
    recorded: PersonStampSchema,
    attachments: z.array(StockAttachmentSchema),
  })
  .meta({ id: 'ColdEquipmentEvent' });
export type ColdEquipmentEvent = z.infer<typeof ColdEquipmentEventSchema>;

/**
 * `POST /cold-equipments/:id/events` (`stock.temperature.record` na unidade): só inclusão (o registro errado fica, e a
 * correção é outra ocorrência). Início até 30 dias antes e nunca no futuro; o fim, depois do início.
 */
export const ColdEquipmentEventCreateRequestSchema = z
  .object({
    kind: ColdEquipmentEventKindSchema,
    startedAt: IsoDateTimeSchema,
    endedAt: IsoDateTimeSchema.nullable().default(null),
    description: cleanMultilineText(3, 1000),
    nextDueOn: IsoDateSchema.nullable().default(null),
    reference: nullableFormField(cleanText(1, 120)).default(null),
  })
  .superRefine((v, ctx) => {
    if (v.endedAt && v.endedAt < v.startedAt) {
      ctx.addIssue({ code: 'custom', path: ['endedAt'], message: 'O fim deve ser depois do início' });
    }
    if (v.nextDueOn && !COLD_EQUIPMENT_EVENT_KINDS_WITH_DUE.includes(v.kind)) {
      ctx.addIssue({ code: 'custom', path: ['nextDueOn'], message: 'A próxima data é da manutenção ou da calibração' });
    }
  })
  .meta({ id: 'ColdEquipmentEventCreateRequest' });
export type ColdEquipmentEventCreateRequest = z.input<typeof ColdEquipmentEventCreateRequestSchema>;
/** Até 30 dias para trás. */
export const COLD_EQUIPMENT_EVENT_MAX_DELAY_DAYS = 30;

export const ColdEquipmentEventListQuerySchema = CursorQuerySchema.extend({
  kind: ColdEquipmentEventKindSchema.optional(),
});
export type ColdEquipmentEventListQuery = z.input<typeof ColdEquipmentEventListQuerySchema>;
export type ColdEquipmentEventListQueryParsed = z.output<typeof ColdEquipmentEventListQuerySchema>;
export const ColdEquipmentEventPageSchema = pageOf(ColdEquipmentEventSchema).meta({ id: 'ColdEquipmentEventPage' });
export type ColdEquipmentEventPage = z.infer<typeof ColdEquipmentEventPageSchema>;

/** Lote guardado num equipamento, com as doses da unidade. */
export const ColdEquipmentLotSchema = z
  .object({
    lot: StockLotRefSchema,
    vaccineName: z.string(),
    onHand: Doses,
    available: Doses,
    blocked: Doses,
    expired: z.boolean(),
    /** De onde vem o vínculo: marcado por uma pessoa ou o equipamento do recebimento. */
    source: z.enum(['set', 'receipt']),
  })
  .meta({ id: 'ColdEquipmentLot' });
export type ColdEquipmentLot = z.infer<typeof ColdEquipmentLotSchema>;
/** `GET /cold-equipments/:id/lots` (`stock.read`): os lotes com doses em mãos guardados no equipamento. */
export const ColdEquipmentLotListSchema = listOf(ColdEquipmentLotSchema).meta({ id: 'ColdEquipmentLotList' });
export type ColdEquipmentLotList = z.infer<typeof ColdEquipmentLotListSchema>;

/** `PUT /stock/lot-locations` (`stock.temperature.record` na unidade): onde o lote fica guardado na unidade. */
export const StockLotLocationRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    lotId: z.uuid({ error: 'Selecione o lote' }),
    equipmentId: z.uuid({ error: 'Selecione o equipamento' }),
  })
  .meta({ id: 'StockLotLocationRequest' });
export type StockLotLocationRequest = z.input<typeof StockLotLocationRequestSchema>;
export const StockLotLocationSchema = z
  .object({
    unitId: UuidSchema,
    lotId: UuidSchema,
    equipmentId: UuidSchema,
    equipmentName: z.string(),
    updated: PersonStampSchema,
  })
  .meta({ id: 'StockLotLocation' });
export type StockLotLocation = z.infer<typeof StockLotLocationSchema>;

// ---------------------------------------------------------------- descartes (seção 36)

export const STOCK_DISPOSAL_DESTINATIONS = [
  'healthcare_waste_collection',
  'return_to_manufacturer',
  'health_authority',
  'other',
] as const;
export const StockDisposalDestinationSchema = z.enum(STOCK_DISPOSAL_DESTINATIONS, { error: 'Selecione o destino' });
export type StockDisposalDestination = z.infer<typeof StockDisposalDestinationSchema>;
export const STOCK_DISPOSAL_DESTINATION_LABELS: Record<StockDisposalDestination, string> = {
  healthcare_waste_collection: 'Coleta de resíduos de serviço de saúde (empresa licenciada)',
  return_to_manufacturer: 'Devolução ao fabricante ou fornecedor',
  health_authority: 'Entrega à vigilância sanitária',
  other: 'Outro destino',
};

/** Perda física ainda sem destinação. */
export const StockPendingDisposalSchema = z
  .object({
    movementId: UuidSchema,
    recordedAt: IsoDateTimeSchema,
    lot: StockLotRefSchema,
    vaccineName: z.string(),
    doses: z.number().int().min(1),
    reason: StockLossReasonSchema,
    recorded: PersonStampSchema,
  })
  .meta({ id: 'StockPendingDisposal' });
export type StockPendingDisposal = z.infer<typeof StockPendingDisposalSchema>;
/** `GET /stock/disposals/pending?unitId&days` (`stock.read`): perdas físicas sem descarte (padrão 180 dias). */
export const StockPendingDisposalQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  days: z.coerce.number().int().min(1).max(730).default(180),
});
export type StockPendingDisposalQuery = z.input<typeof StockPendingDisposalQuerySchema>;
export const StockPendingDisposalListSchema = listOf(StockPendingDisposalSchema).meta({
  id: 'StockPendingDisposalList',
});
export type StockPendingDisposalList = z.infer<typeof StockPendingDisposalListSchema>;

export const StockDisposalSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    destination: StockDisposalDestinationSchema,
    companyName: z.string().nullable(),
    companyDocument: z.string().nullable(),
    manifestNumber: z.string().nullable(),
    disposedOn: IsoDateSchema,
    note: z.string().nullable(),
    doses: z.number().int().min(1),
    items: z.array(StockPendingDisposalSchema),
    created: PersonStampSchema,
    cancelled: ReasonStampSchema.nullable(),
    attachments: z.array(StockAttachmentSchema),
  })
  .meta({ id: 'StockDisposal' });
export type StockDisposal = z.infer<typeof StockDisposalSchema>;

/** `POST /stock/disposals` (`stock.loss` na unidade; idempotente): as perdas físicas da unidade e o destino. */
export const StockDisposalCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    destination: StockDisposalDestinationSchema,
    companyName: nullableFormField(cleanText(2, 120)).default(null),
    companyDocument: nullableFormField(CnpjSchema).default(null),
    manifestNumber: nullableFormField(cleanText(1, 60)).default(null),
    disposedOn: IsoDateSchema,
    note: nullableFormField(cleanMultilineText(3, 1000)).default(null),
    movementIds: z
      .array(z.uuid({ error: 'Perda inválida' }))
      .min(1, 'Escolha ao menos uma perda')
      .max(500, 'Até 500 perdas por descarte')
      .refine((ids) => new Set(ids).size === ids.length, 'Cada perda aparece uma vez'),
  })
  .superRefine((v, ctx) => {
    if (v.destination === 'healthcare_waste_collection' && !v.companyName) {
      ctx.addIssue({ code: 'custom', path: ['companyName'], message: 'Informe a empresa da coleta' });
    }
    if (v.destination === 'other' && !v.note) {
      ctx.addIssue({ code: 'custom', path: ['note'], message: 'Descreva o destino' });
    }
  })
  .meta({ id: 'StockDisposalCreateRequest' });
export type StockDisposalCreateRequest = z.input<typeof StockDisposalCreateRequestSchema>;

/** `POST /stock/disposals/:id/cancel` (`stock.adjust`): as perdas voltam a aguardar destinação. */
export const StockDisposalCancelRequestSchema = z
  .object({ reason: cleanMultilineText(3, 500) })
  .meta({ id: 'StockDisposalCancelRequest' });
export type StockDisposalCancelRequest = z.input<typeof StockDisposalCancelRequestSchema>;

export const StockDisposalListQuerySchema = CursorQuerySchema.extend({
  unitId: UuidSchema.optional(),
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
});
export type StockDisposalListQuery = z.input<typeof StockDisposalListQuerySchema>;
export type StockDisposalListQueryParsed = z.output<typeof StockDisposalListQuerySchema>;
export const StockDisposalPageSchema = pageOf(StockDisposalSchema).meta({ id: 'StockDisposalPage' });
export type StockDisposalPage = z.infer<typeof StockDisposalPageSchema>;

// ---------------------------------------------------------------- central de perdas (seção 36)

/** Na central, além dos motivos da perda: os ajustes negativos do inventário aprovado. */
export const STOCK_LOSS_SUMMARY_INVENTORY = 'inventory_divergence';
export const STOCK_LOSS_SUMMARY_INVENTORY_LABEL = 'Divergência de inventário';

export const StockLossSummaryQuerySchema = z
  .object({
    unitId: UuidSchema.optional(),
    from: IsoDateSchema,
    to: IsoDateSchema,
  })
  .refine((v) => v.from <= v.to, { path: ['to'], message: 'O fim vem depois do início' });
export type StockLossSummaryQuery = z.input<typeof StockLossSummaryQuerySchema>;

export const StockLossSummaryRowSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    doses: Doses,
    /** (ADR-0053) O custo gravado na baixa; vazio sem `stock.costs.read`. */
    cost: MoneyValueSchema.nullable(),
    /** Doses sem custo conhecido (fora do custo, nunca como zero). */
    noCostDoses: Doses,
    /** Participação nas perdas do período (%, 1 casa). */
    share: z.number(),
  })
  .meta({ id: 'StockLossSummaryRow' });
export type StockLossSummaryRow = z.infer<typeof StockLossSummaryRowSchema>;

/** `GET /stock/losses/summary` (`stock.read` nas unidades): a central de perdas do período. */
export const StockLossSummarySchema = z
  .object({
    from: IsoDateSchema,
    to: IsoDateSchema,
    unitIds: z.array(UuidSchema),
    /** O custo aparece (o usuário tem `stock.costs.read` em todas as unidades). */
    financial: z.boolean(),
    totals: z.object({
      doses: Doses,
      applied: Doses,
      /** Perdas ÷ (aplicações + perdas), %, 1 casa; vazio sem aplicação nem perda. */
      lossRate: z.number().nullable(),
      cost: MoneyValueSchema.nullable(),
      noCostDoses: Doses,
      /** Perdas físicas aguardando destinação (todas, não só do período). */
      awaitingDisposal: Doses,
    }),
    byMonth: z.array(StockLossSummaryRowSchema),
    byYear: z.array(StockLossSummaryRowSchema),
    byVaccine: z.array(StockLossSummaryRowSchema),
    byUnit: z.array(StockLossSummaryRowSchema),
    byReason: z.array(StockLossSummaryRowSchema),
    /** Pelo fornecedor do recebimento do lote; sem recebimento, "Não atribuível". */
    bySupplier: z.array(StockLossSummaryRowSchema),
  })
  .meta({ id: 'StockLossSummary' });
export type StockLossSummary = z.infer<typeof StockLossSummarySchema>;

/** Sugestão de compra: a perda por vencimento acima disto (% do uso, 90 dias) é avisada. */
export const STOCK_EXPIRY_LOSS_WARNING_PERCENT = 10;

// ---------------------------------------------------------------- rastreabilidade e recolhimento (seção 39)

const TraceUnitSchema = z.object({
  unitId: UuidSchema,
  unitName: z.string(),
  onHand: Doses,
  available: Doses,
  reserved: Doses,
  blocked: Doses,
  expired: Doses,
  received: Doses,
  transferredIn: Doses,
  transferredOut: Doses,
  applied: Doses,
  /** Perdas por motivo (a soma é `lost`). */
  lost: Doses,
  lostByReason: z.array(z.object({ reason: StockLossReasonSchema, doses: z.number().int().min(1) })),
  /** Das perdas, as que já têm descarte registrado. */
  disposed: Doses,
  adjusted: z.number().int(),
  equipmentName: z.string().nullable(),
});

export const StockLotTraceSchema = z
  .object({
    lot: StockLotRefSchema,
    vaccineName: z.string(),
    presentationName: z.string(),
    manufacturer: z.string().nullable(),
    receipts: z.array(
      z.object({
        receiptId: UuidSchema,
        unitId: UuidSchema,
        unitName: z.string(),
        supplierName: z.string().nullable(),
        invoiceNumber: z.string().nullable(),
        invoiceKey: z.string().nullable(),
        receivedAt: IsoDateTimeSchema,
        doses: z.number().int().min(1),
        bonus: z.boolean(),
      }),
    ),
    units: z.array(TraceUnitSchema),
    transfers: z.array(
      z.object({
        transferId: UuidSchema,
        fromUnitName: z.string(),
        toUnitName: z.string(),
        doses: z.number().int().min(1),
        status: z.string(),
        sentAt: IsoDateTimeSchema.nullable(),
        receivedAt: IsoDateTimeSchema.nullable(),
      }),
    ),
    blocks: z.array(
      z.object({
        id: UuidSchema,
        unitName: z.string(),
        origin: z.string(),
        quarantineReason: StockQuarantineReasonSchema.nullable(),
        reason: z.string(),
        dosesInitial: z.number().int().min(1),
        dosesRemaining: Doses,
        createdAt: IsoDateTimeSchema,
        endedAt: IsoDateTimeSchema.nullable(),
        evaluations: z.array(
          z.object({ decision: StockEvaluationDecisionSchema, doses: z.number().int().min(1), at: IsoDateTimeSchema }),
        ),
      }),
    ),
    recalls: z.array(
      z.object({ id: UuidSchema, reason: z.string(), active: z.boolean(), createdAt: IsoDateTimeSchema }),
    ),
    disposals: z.array(
      z.object({
        disposalId: UuidSchema,
        unitName: z.string(),
        destination: StockDisposalDestinationSchema,
        disposedOn: IsoDateSchema,
        doses: z.number().int().min(1),
      }),
    ),
    /** Aplicações por unidade (contagem), para todos que leem o estoque. */
    applicationsByUnit: z.array(z.object({ unitId: UuidSchema, unitName: z.string(), doses: Doses })),
    /**
     * As pessoas vacinadas com o lote, só nas unidades em que o usuário tem `applications.read` (com auditoria);
     * vazio sem a permissão. Até 2.000.
     */
    people: z.array(
      z.object({
        applicationId: UuidSchema,
        patientId: UuidSchema,
        patientName: z.string(),
        appliedAt: IsoDateTimeSchema,
        unitName: z.string(),
        professionalName: z.string().nullable(),
      }),
    ),
    /** As pessoas não aparecem por falta de permissão em alguma unidade com aplicação. */
    peopleRestricted: z.boolean(),
    peopleTruncated: z.boolean(),
  })
  .meta({ id: 'StockLotTrace' });
export type StockLotTrace = z.infer<typeof StockLotTraceSchema>;
/** Limite de pessoas na rastreabilidade e no relatório do recolhimento. */
export const STOCK_TRACE_MAX_PEOPLE = 2000;

/** `GET /stock/recalls/:id/report` (`stock.read` nas unidades): o relatório do recolhimento para o responsável técnico. */
export const StockRecallReportSchema = z
  .object({
    recall: z.object({
      id: UuidSchema,
      lotNumber: z.string(),
      vaccineName: z.string().nullable(),
      manufacturer: z.string().nullable(),
      reason: z.string(),
      active: z.boolean(),
      created: PersonStampSchema,
      ended: ReasonStampSchema.nullable(),
    }),
    generatedAt: IsoDateTimeSchema,
    units: z.array(
      z.object({
        unitId: UuidSchema,
        unitName: z.string(),
        lotIds: z.array(UuidSchema),
        onHand: Doses,
        blocked: Doses,
        /** Agendamentos que perderam a reserva no recolhimento e quantos ficaram sem dose. */
        appointmentsAffected: Doses,
        appointmentsWithoutDose: Doses,
        /** Aplicações do lote na unidade antes do recolhimento. */
        appliedBefore: Doses,
      }),
    ),
    /**
     * Pessoas vacinadas antes do recolhimento (nome, telefone, data, profissional), só nas unidades em que o usuário tem
     * `applications.read` e `patients.read` (com auditoria). O aviso é feito pela equipe: sem canal automático
     * (decisão 2 do proprietário).
     */
    people: z.array(
      z.object({
        patientId: UuidSchema,
        patientName: z.string(),
        phone: z.string().nullable(),
        appliedAt: IsoDateTimeSchema,
        unitName: z.string(),
        professionalName: z.string().nullable(),
      }),
    ),
    peopleRestricted: z.boolean(),
    peopleTruncated: z.boolean(),
  })
  .meta({ id: 'StockRecallReport' });
export type StockRecallReport = z.infer<typeof StockRecallReportSchema>;
