import { z } from 'zod';
import { CnpjValueSchema } from './br.js';
import { booleanQuery, CursorQuerySchema, IsoDateTimeSchema, listOf, pageOf, UuidSchema } from './common.js';
import { FinanceNotePayableSchema } from './finance-titles.js';
import { MoneyValueSchema } from './money.js';

/*
 * M13 — Notas emitidas e recebidas no Ambiente Nacional (0.62.0, ADR-0050): a API de distribuição do ADN devolve, com o
 * certificado A1 do CNPJ, as NFS-e em que ele é prestador, tomador ou intermediário, e os eventos delas. Só leitura:
 * nada é emitido. Ver e buscar: `fiscal.read` num vínculo de rede; ligar: `fiscal.settings.manage` (rede).
 */

/** De que lado da nota o CNPJ está. `other`: a nota veio na fila do CNPJ, mas ele não aparece como parte. */
export const FISCAL_DISTRIBUTION_ROLES = ['issued', 'received', 'intermediary', 'other'] as const;
export const FiscalDistributionRoleSchema = z.enum(FISCAL_DISTRIBUTION_ROLES, { error: 'Selecione o tipo da nota' });
export type FiscalDistributionRole = z.infer<typeof FiscalDistributionRoleSchema>;
export const FISCAL_DISTRIBUTION_ROLE_LABELS: Record<FiscalDistributionRole, string> = {
  issued: 'Emitida',
  received: 'Recebida',
  intermediary: 'Como intermediário',
  other: 'Outra',
};

export const FISCAL_DISTRIBUTION_NOTE_STATUSES = ['active', 'cancelled', 'substituted'] as const;
export const FiscalDistributionNoteStatusSchema = z.enum(FISCAL_DISTRIBUTION_NOTE_STATUSES, {
  error: 'Selecione a situação',
});
export type FiscalDistributionNoteStatus = z.infer<typeof FiscalDistributionNoteStatusSchema>;
export const FISCAL_DISTRIBUTION_NOTE_STATUS_LABELS: Record<FiscalDistributionNoteStatus, string> = {
  active: 'Válida',
  cancelled: 'Cancelada',
  substituted: 'Substituída',
};

/** Eventos dos leiautes nacionais v1.01 e v1.02 (`tiposEventos_v1.02.xsd`, com os mesmos códigos). */
export const FISCAL_DISTRIBUTION_EVENT_LABELS: Readonly<Record<string, string>> = {
  '101101': 'Cancelamento',
  '105102': 'Cancelamento por substituição',
  '101103': 'Pedido de cancelamento por análise fiscal',
  '105104': 'Cancelamento deferido por análise fiscal',
  '105105': 'Cancelamento indeferido por análise fiscal',
  '202201': 'Confirmação do prestador',
  '203202': 'Confirmação do tomador',
  '204203': 'Confirmação do intermediário',
  '205204': 'Confirmação tácita',
  '202205': 'Rejeição do prestador',
  '203206': 'Rejeição do tomador',
  '204207': 'Rejeição do intermediário',
  '205208': 'Anulação da rejeição',
  '305101': 'Cancelamento por ofício',
  '305102': 'Bloqueio por ofício',
  '305103': 'Desbloqueio por ofício',
};

/** Ambiente da busca: vem do ambiente de dados do servidor (dados reais = produção), nunca da tela. */
export const FiscalDistributionEnvironmentSchema = z.enum(['homologation', 'production']);
export type FiscalDistributionEnvironment = z.infer<typeof FiscalDistributionEnvironmentSchema>;

/**
 * `off`: desligada; `waiting`: ligada, esperando a primeira busca; `running`: buscando agora (ou com mais lotes a
 * trazer); `up_to_date`: a fila acabou; `retrying`: falha passageira, tenta de novo sozinha; `blocked`: precisa de
 * alguém (certificado ausente, vencido ou recusado).
 */
export const FISCAL_DISTRIBUTION_SYNC_STATUSES = [
  'off',
  'waiting',
  'running',
  'up_to_date',
  'retrying',
  'blocked',
] as const;
export const FiscalDistributionSyncStatusSchema = z.enum(FISCAL_DISTRIBUTION_SYNC_STATUSES);
export type FiscalDistributionSyncStatus = z.infer<typeof FiscalDistributionSyncStatusSchema>;
export const FISCAL_DISTRIBUTION_SYNC_STATUS_LABELS: Record<FiscalDistributionSyncStatus, string> = {
  off: 'Desligada',
  waiting: 'Aguardando a primeira busca',
  running: 'Buscando notas',
  up_to_date: 'Em dia',
  retrying: 'Nova tentativa em breve',
  blocked: 'Precisa de atenção',
};

/** A busca de um CNPJ. `version` 0: nunca foi ligada. */
export const FiscalDistributionSyncSchema = z
  .object({
    legalEntity: z.object({
      id: UuidSchema,
      cnpj: CnpjValueSchema,
      corporateName: z.string(),
      tradeName: z.string().nullable(),
      /** Unidades do CNPJ, por nome. */
      units: z.array(z.string()),
    }),
    environment: FiscalDistributionEnvironmentSchema,
    enabled: z.boolean(),
    status: FiscalDistributionSyncStatusSchema,
    /** Fim da validade do certificado A1 ativo; nulo sem certificado. */
    certificateExpiresAt: IsoDateTimeSchema.nullable(),
    lastRunAt: IsoDateTimeSchema.nullable(),
    /** A última vez que a fila chegou ao fim (a lista está completa até aqui). */
    upToDateAt: IsoDateTimeSchema.nullable(),
    nextRunAt: IsoDateTimeSchema.nullable(),
    /** A última falha, com o código e a orientação; nulo sem falha. */
    problem: z.object({ code: z.string(), message: z.string() }).nullable(),
    counts: z.object({
      issued: z.number().int().min(0),
      received: z.number().int().min(0),
      other: z.number().int().min(0),
      /** Documentos guardados que não puderam ser lidos. */
      unreadable: z.number().int().min(0),
    }),
    /**
     * (0.72.0, ADR-0054 §13) A nota recebida emitida a partir deste dia vira conta a pagar "a conferir" sozinha. A
     * anterior só vira pelo botão da nota. Nulo enquanto a busca nunca foi ligada.
     */
    payablesFrom: z.iso.date().nullable(),
    version: z.number().int().min(0),
  })
  .meta({ id: 'FiscalDistributionSync' });
export type FiscalDistributionSync = z.infer<typeof FiscalDistributionSyncSchema>;

/** `GET /fiscal/distribution` (`fiscal.read`, rede): a busca de cada CNPJ da rede. */
export const FiscalDistributionSyncListSchema = listOf(FiscalDistributionSyncSchema).meta({
  id: 'FiscalDistributionSyncList',
});
export type FiscalDistributionSyncList = z.infer<typeof FiscalDistributionSyncListSchema>;

/**
 * `PUT /fiscal/distribution/:legalEntityId` (`fiscal.settings.manage`, rede): liga ou desliga. `version` 0 cria. Ligar
 * exige certificado A1 ativo e válido (`fiscal.distribution_certificate_required`).
 */
export const FiscalDistributionUpdateRequestSchema = z
  .object({
    enabled: z.boolean({ error: 'Diga se a busca fica ligada' }),
    version: z.number({ error: 'Versão inválida' }).int().min(0),
  })
  .meta({ id: 'FiscalDistributionUpdateRequest' });
export type FiscalDistributionUpdateRequest = z.input<typeof FiscalDistributionUpdateRequestSchema>;

/** A nota buscada no Ambiente Nacional, na lista. Nunca traz o CPF inteiro. */
export const FiscalDistributionNoteSchema = z
  .object({
    id: UuidSchema,
    legalEntityId: UuidSchema,
    role: FiscalDistributionRoleSchema,
    status: FiscalDistributionNoteStatusSchema,
    number: z.string(),
    accessKey: z.string(),
    issuedAt: IsoDateTimeSchema,
    /** Competência (`AAAA-MM-DD`). */
    competence: z.iso.date(),
    /** A outra parte: o tomador da emitida; o prestador da recebida. */
    counterparty: z.object({
      kind: z.enum(['person', 'company', 'foreign', 'unidentified']),
      name: z.string().nullable(),
      /** CNPJ da empresa; CPF mascarado da pessoa (`•••.•••.•••-00`); nulo nos outros casos. */
      document: z.string().nullable(),
    }),
    serviceCode: z.string().nullable(),
    amount: MoneyValueSchema,
    issAmount: MoneyValueSchema.nullable(),
    issWithheld: z.boolean(),
    netAmount: MoneyValueSchema.nullable(),
    /** A nota do CRM com a mesma chave de acesso, se foi emitida por aqui. */
    fiscalDocumentId: UuidSchema.nullable(),
  })
  .meta({ id: 'FiscalDistributionNote' });
export type FiscalDistributionNote = z.infer<typeof FiscalDistributionNoteSchema>;

const period = {
  from: z.iso.date({ error: 'Data inicial inválida' }).optional(),
  to: z.iso.date({ error: 'Data final inválida' }).optional(),
};
const validPeriod = { message: 'A data final vem depois da inicial', path: ['to'] };

/**
 * `GET /fiscal/distribution/notes` (`fiscal.read`, rede), da mais recente para a mais antiga. O período é o da emissão.
 * Sem busca por nome: dado pessoal não vai na URL.
 */
export const FiscalDistributionNoteListQuerySchema = CursorQuerySchema.extend({
  legalEntityId: z.uuid({ error: 'Selecione o CNPJ' }),
  role: FiscalDistributionRoleSchema.optional(),
  status: FiscalDistributionNoteStatusSchema.optional(),
  number: z
    .string()
    .trim()
    .regex(/^\d{1,13}$/, 'Digite só os números da nota')
    .optional(),
  /** (0.72.0) Só as recebidas e válidas que ainda não têm conta a pagar. */
  withoutPayable: booleanQuery().optional(),
  ...period,
}).refine((q) => !q.from || !q.to || q.from <= q.to, validPeriod);
export type FiscalDistributionNoteListQuery = z.input<typeof FiscalDistributionNoteListQuerySchema>;
export type FiscalDistributionNoteListQueryParsed = z.output<typeof FiscalDistributionNoteListQuerySchema>;
export const FiscalDistributionNotePageSchema = pageOf(FiscalDistributionNoteSchema).meta({
  id: 'FiscalDistributionNotePage',
});
export type FiscalDistributionNotePage = z.infer<typeof FiscalDistributionNotePageSchema>;

/** `GET /fiscal/distribution/summary` (`fiscal.read`, rede): os totais do período, pela data de emissão. */
export const FiscalDistributionSummaryQuerySchema = z
  .object({ legalEntityId: z.uuid({ error: 'Selecione o CNPJ' }), ...period })
  .refine((q) => !q.from || !q.to || q.from <= q.to, validPeriod);
export type FiscalDistributionSummaryQuery = z.input<typeof FiscalDistributionSummaryQuerySchema>;
const summarySide = z.object({
  /** Só as notas válidas. */
  count: z.number().int().min(0),
  amount: MoneyValueSchema,
  issAmount: MoneyValueSchema,
  /** Canceladas e substituídas, fora da soma. */
  cancelled: z.number().int().min(0),
});
export const FiscalDistributionSummarySchema = z
  .object({ issued: summarySide, received: summarySide })
  .meta({ id: 'FiscalDistributionSummary' });
export type FiscalDistributionSummary = z.infer<typeof FiscalDistributionSummarySchema>;

/**
 * `GET /fiscal/distribution/notes/:id` (`fiscal.read`, rede). `POST /fiscal/distribution/notes/:id/payable`
 * (`finance.write`, rede; 0.72.0) lança a conta a pagar "a conferir" da nota recebida e devolve a nota.
 */
export const FiscalDistributionNoteDetailSchema = FiscalDistributionNoteSchema.extend({
  /** A descrição do serviço; nula quando a outra parte é pessoa física (pode trazer dado de saúde; está no XML). */
  serviceDescription: z.string().nullable(),
  /** A descrição foi omitida por ser de pessoa física. */
  serviceDescriptionHidden: z.boolean(),
  events: z.array(z.object({ code: z.string().nullable(), label: z.string(), at: IsoDateTimeSchema })),
  receivedAt: IsoDateTimeSchema,
  /** (0.72.0) As contas a pagar que nasceram desta nota recebida. Nulo para quem não tem `finance.read` numa unidade do CNPJ. */
  payables: z.array(FinanceNotePayableSchema).nullable(),
}).meta({ id: 'FiscalDistributionNoteDetail' });
export type FiscalDistributionNoteDetail = z.infer<typeof FiscalDistributionNoteDetailSchema>;
