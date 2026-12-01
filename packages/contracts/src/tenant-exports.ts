import { z } from 'zod';
import { IsoDateTimeSchema, PersonStampSchema, UuidSchema } from './common.js';

/**
 * Exportação completa da rede (M15a e M15c, ADR-0027; contratos 0.30.1, número provisório).
 *
 * O administrador da rede pede no sistema; a equipe da plataforma gera no servidor (comando `tenant-export`), sem tela;
 * o administrador baixa o ZIP cifrado (AES-256) aqui e recebe a senha por outro canal (telefone ou pessoalmente). O
 * arquivo some do servidor quando o administrador confirma o recebimento, cancela ou o prazo vence.
 * Permissão `admin.data.export` (só de rede, sensível: MFA).
 */

export const TENANT_EXPORT_STATUSES = ['requested', 'ready', 'delivered', 'expired', 'canceled'] as const;
export const TenantExportStatusSchema = z.enum(TENANT_EXPORT_STATUSES);
export type TenantExportStatus = z.infer<typeof TenantExportStatusSchema>;

export const TENANT_EXPORT_STATUS_LABELS: Record<TenantExportStatus, string> = {
  requested: 'Pedida — esperando a equipe da plataforma',
  ready: 'Pronta para baixar',
  delivered: 'Recebida',
  expired: 'Vencida',
  canceled: 'Cancelada',
};

/** Prazo para a plataforma gerar a exportação pedida. */
export const TENANT_EXPORT_REQUEST_DAYS = 30;
/** Prazo para baixar e confirmar o recebimento, depois de pronta (o arquivo some do servidor no fim). */
export const TENANT_EXPORT_DOWNLOAD_HOURS = 72;
/** Downloads por exportação (cada um fica na auditoria). */
export const TENANT_EXPORT_MAX_DOWNLOADS = 5;

export const TenantExportFileSchema = z.object({
  name: z.string(),
  /** Tamanho em bytes. */
  size: z.number().int().positive(),
  /** SHA-256 do ZIP, em hexadecimal: confira depois de baixar. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  tables: z.number().int().nonnegative(),
  rows: z.number().int().nonnegative(),
});
export type TenantExportFile = z.infer<typeof TenantExportFileSchema>;

export const TenantExportSchema = z.object({
  id: UuidSchema,
  status: TenantExportStatusSchema,
  requested: PersonStampSchema,
  /** Prazo do passo atual: gerar (pedida) ou baixar e confirmar (pronta). */
  expiresAt: IsoDateTimeSchema,
  readyAt: IsoDateTimeSchema.nullable(),
  /** O arquivo, só enquanto pronta (depois some do servidor). */
  file: TenantExportFileSchema.nullable(),
  downloads: z.number().int().nonnegative(),
  maxDownloads: z.number().int().positive(),
  lastDownloadAt: IsoDateTimeSchema.nullable(),
  delivered: PersonStampSchema.nullable(),
  canceled: PersonStampSchema.nullable(),
  expiredAt: IsoDateTimeSchema.nullable(),
});
export type TenantExport = z.infer<typeof TenantExportSchema>;

export const TenantExportListSchema = z.object({ items: z.array(TenantExportSchema) });
export type TenantExportList = z.infer<typeof TenantExportListSchema>;

/**
 * `POST /tenant-exports`: o pedido não leva dados (a exportação é sempre completa). A confirmação é exigida para o
 * pedido não sair de um clique sem querer.
 */
export const CreateTenantExportRequestSchema = z.strictObject({
  confirm: z.literal(true, { error: 'Confirme o pedido da exportação completa' }),
});
export type CreateTenantExportRequest = z.infer<typeof CreateTenantExportRequestSchema>;
