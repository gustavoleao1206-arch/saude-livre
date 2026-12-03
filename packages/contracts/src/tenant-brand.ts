import { z } from 'zod';
import { cleanText, IsoDateTimeSchema } from './common.js';

/**
 * Marca por rede (M15d, decisão M15-4; ADR-0029; contratos 0.30.3, número provisório).
 *
 * - Na área logada, a barra e os impressos usam a marca da rede da sessão (`SessionContext.brand`).
 * - No login, a marca vem do ENDEREÇO: cada rede pode ter os próprios domínios apontados para o mesmo servidor,
 *   cadastrados pela equipe da plataforma. Num endereço sem rede, aparece a marca do produto (`tenant: null`).
 * - O aviso "Ambiente de demonstração" só aparece fora de produção (`demonstration`).
 * - O logotipo fica no banco (PNG, JPEG ou WebP, até 200 KB; SVG não, porque pode levar script) e é servido pela
 *   própria API, na mesma origem (dentro da CSP do web).
 */

export const BRAND_LOGO_MAX_BYTES = 200 * 1024;
/** Lados do logotipo, em pixels. */
export const BRAND_LOGO_MIN_SIDE = 16;
export const BRAND_LOGO_MAX_SIDE = 4096;
export const BRAND_LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const BrandLogoTypeSchema = z.enum(BRAND_LOGO_TYPES, { error: 'Use PNG, JPEG ou WebP' });
export type BrandLogoType = z.infer<typeof BrandLogoTypeSchema>;

/** Marca de uma rede: o nome de exibição (ou o da rede) e o endereço do logotipo, versionado (nulo sem logotipo). */
export const BrandSchema = z
  .object({
    name: z.string().min(1),
    logoUrl: z.string().nullable(),
  })
  .meta({ id: 'Brand' });
export type Brand = z.infer<typeof BrandSchema>;

/** `GET /public/brand?host=`: a marca do endereço para a tela de login, sem sessão. */
export const PublicBrandSchema = z
  .object({
    /** Nulo: endereço sem rede, vale a marca do produto. */
    tenant: BrandSchema.nullable(),
    /** Mostrar "Ambiente de demonstração · dados fictícios" (só fora de produção). */
    demonstration: z.boolean(),
    /**
     * (0.36.0, ADR-0035) A redefinição de senha por e-mail está ligada: o "Esqueci a senha" do login leva a
     * `/esqueci-a-senha`; desligada (ou ausente), mostra `PASSWORD_HELP_MESSAGE`. A API sempre envia; o campo é
     * opcional só para os dados fictícios do web.
     */
    passwordResetByEmail: z.boolean().optional(),
  })
  .meta({ id: 'PublicBrand' });
export type PublicBrand = z.infer<typeof PublicBrandSchema>;

/**
 * Endereço como a API compara: minúsculas, sem porta e sem ponto final; só nomes DNS válidos (sem IP, sem curinga).
 * Devolve nulo para o que não for um nome de domínio.
 */
export function normalizeHostname(raw: string): string | null {
  const value = raw
    .trim()
    .toLowerCase()
    .replace(/:\d{1,5}$/, '')
    .replace(/\.$/, '');
  if (value.length < 1 || value.length > 253) return null;
  const labels = value.split('.');
  const label = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
  if (!labels.every((l) => label.test(l))) return null;
  // Um IPv4 não é endereço de rede (a marca vem do nome).
  if (labels.length === 4 && labels.every((l) => /^\d+$/.test(l))) return null;
  return value;
}

export const PublicBrandQuerySchema = z.object({
  host: z
    .string({ error: 'Informe o endereço' })
    .max(260)
    // Normaliza (minúsculas, sem porta e sem ponto final) e confere que sobrou um nome DNS válido.
    .overwrite((value) => normalizeHostname(value) ?? value)
    .refine((value) => normalizeHostname(value) === value, 'Endereço inválido'),
});
export type PublicBrandQuery = z.input<typeof PublicBrandQuerySchema>;

export const BrandLogoInfoSchema = z.object({
  contentType: BrandLogoTypeSchema,
  size: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  url: z.string(),
});
export type BrandLogoInfo = z.infer<typeof BrandLogoInfoSchema>;

/** `GET /settings/brand` (`admin.settings.manage`, só de rede). */
export const BrandSettingsSchema = z
  .object({
    /** Nome da rede (cadastrado pela plataforma). */
    tenantName: z.string(),
    /** Nome de exibição na barra e nos impressos; nulo usa o nome da rede. */
    displayName: z.string().nullable(),
    logo: BrandLogoInfoSchema.nullable(),
    /** Endereços da rede (cadastrados pela equipe da plataforma; a tela só mostra). */
    domains: z.array(z.string()),
    updatedAt: IsoDateTimeSchema.nullable(),
  })
  .meta({ id: 'BrandSettings' });
export type BrandSettings = z.infer<typeof BrandSettingsSchema>;

/**
 * `DELETE /settings/brand/logo?sha256=`: tira o logotipo só se ainda for o mostrado na tela (o SHA-256 dele, como um
 * If-Match); outro valor responde `resource.not_found`, sem mexer em nada.
 */
export const RemoveBrandLogoQuerySchema = z.object({
  sha256: z.string({ error: 'Informe o SHA-256 do logotipo' }).regex(/^[0-9a-f]{64}$/, 'SHA-256 inválido'),
});
export type RemoveBrandLogoQuery = z.infer<typeof RemoveBrandLogoQuerySchema>;

/** `PATCH /settings/brand`: o nome de exibição (nulo volta ao nome da rede). */
export const UpdateBrandSettingsRequestSchema = z
  .strictObject({
    displayName: cleanText(2, 60).nullable(),
  })
  .meta({ id: 'UpdateBrandSettingsRequest' });
export type UpdateBrandSettingsRequest = z.input<typeof UpdateBrandSettingsRequestSchema>;
