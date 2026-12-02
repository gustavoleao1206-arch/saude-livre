import { z } from 'zod';
import { BrTimezoneSchema, CnpjValueSchema } from './br.js';
import { PERMISSION_CODES } from './permissions.js';
import { BrandSchema } from './tenant-brand.js';

export const PermissionCodeSchema = z.enum(PERMISSION_CODES, { error: 'Permissão desconhecida' });
export type PermissionCode = z.infer<typeof PermissionCodeSchema>;

/** Unidade (clínica/filial) à qual o usuário tem acesso (só unidades ativas). */
export const SessionUnitSchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1),
    /** Código curto interno (ex.: "MCZ-01"). */
    code: z.string().min(1),
    city: z.string().min(1),
    uf: z.string().regex(/^[A-Z]{2}$/, 'UF deve ter duas letras maiúsculas'),
    /** Fuso IANA da unidade: datas e horários da unidade são exibidos nele. */
    timezone: BrTimezoneSchema,
    legalEntityId: z.uuid(),
    legalEntityName: z.string().min(1),
    /** (0.3.4) CNPJ da unidade (14 caracteres normalizados): os termos de consentimento o nomeiam (decisão 9 do M02). */
    legalEntityCnpj: CnpjValueSchema,
    /**
     * (0.35.0) Permissões efetivas NESTA unidade, como as de `permissions` para a unidade ativa: os vínculos da
     * unidade (sem as `networkOnly`) e os de rede. Servem para oferecer outra unidade num seletor (o painel
     * gerencial, o link do calendário) sem trocar a unidade ativa. É UX: a API confere de novo. A API sempre
     * envia; opcional só para os dados fictícios dos testes do web.
     */
    permissions: z.array(PermissionCodeSchema).optional(),
  })
  .meta({ id: 'SessionUnit' });
export type SessionUnit = z.infer<typeof SessionUnitSchema>;

/**
 * Contexto da sessão entregue ao frontend (`GET /me`, `PUT /me/active-unit`).
 * O tenant é determinado pela sessão no servidor e nunca pelo cliente.
 * Só existe com a sessão completa (`authenticated`); em sessão pré-autenticação `GET /me`
 * responde 401/403 com o código do passo pendente (ver PROBLEM_CODES).
 */
export const SessionContextSchema = z
  .object({
    user: z.object({
      id: z.uuid(),
      name: z.string().min(1),
      email: z.email(),
      avatarUrl: z.url().nullable(),
      roleLabel: z.string().min(1),
      /** O usuário já cadastrou o aplicativo autenticador. */
      mfaEnrolled: z.boolean(),
      /** Algum papel do usuário exige MFA (se falso, o MFA é opcional e pode ser ativado em Meu perfil). */
      mfaRequired: z.boolean(),
      /** Sempre falso numa sessão completa; presente para o shell não depender de outra rota. */
      mustChangePassword: z.boolean(),
    }),
    tenant: z.object({
      id: z.uuid(),
      name: z.string().min(1),
    }),
    units: z.array(SessionUnitSchema).min(1),
    activeUnitId: z.uuid(),
    /** Permissões efetivas na unidade ativa (vínculos da unidade + vínculos de rede). */
    permissions: z.array(PermissionCodeSchema),
    /**
     * (0.3.4) Permissões que vêm de vínculo de REDE (valem em qualquer unidade). Algumas ações exigem
     * a permissão de rede, como reativar um óbito ou um cadastro duplicado (M02 2.4.7). É UX: a API
     * confere de novo.
     */
    networkPermissions: z.array(PermissionCodeSchema),
    /**
     * Prazos da sessão no momento da resposta. `idleExpiresAt` desliza a cada requisição
     * autenticada; o shell pode avisar antes de expirar e renovar com `GET /me`.
     */
    session: z.object({
      expiresAt: z.iso.datetime(),
      idleExpiresAt: z.iso.datetime(),
    }),
    /**
     * (M15d, 0.30.3, ADR-0029) A marca da rede para a barra e os impressos: o nome de exibição (ou o da rede) e o
     * logotipo, com URL versionada. A API sempre envia; opcional só para os dados fictícios dos testes do web.
     */
    brand: BrandSchema.optional(),
    /** (M15d) Mostrar "Ambiente de demonstração" (só fora de produção). A API sempre envia. */
    demonstration: z.boolean().optional(),
  })
  .refine((s) => s.units.some((u) => u.id === s.activeUnitId), {
    message: 'activeUnitId deve pertencer a units',
    path: ['activeUnitId'],
  })
  .meta({ id: 'SessionContext' });
export type SessionContext = z.infer<typeof SessionContextSchema>;

export const NotificationKindSchema = z.enum(['stock_low', 'lot_expiring', 'appointment', 'finance', 'system']);
export type NotificationKind = z.infer<typeof NotificationKindSchema>;

/**
 * Rota interna relativa: começa com UMA barra, não tem barra invertida, espaços nem
 * caracteres de controle. Bloqueia `//host`, `/\host` e `/\t/host`, que o navegador
 * resolveria para outro site (open redirect).
 */
// eslint-disable-next-line no-control-regex -- intencional: rejeitar caracteres de controle
export const INTERNAL_HREF_PATTERN = /^\/(?![/\\])[^\\\s\u0000-\u001F\u007F]*$/;

export const NotificationItemSchema = z
  .object({
    id: z.uuid(),
    kind: NotificationKindSchema,
    title: z.string().min(1),
    description: z.string(),
    /** Data/hora ISO 8601 em UTC. */
    createdAt: z.iso.datetime(),
    readAt: z.iso.datetime().nullable(),
    /** Rota interna relativa (ex.: /estoque/lotes/123) ou null. */
    href: z.string().regex(INTERNAL_HREF_PATTERN, 'href deve ser uma rota interna relativa').nullable(),
  })
  .meta({ id: 'NotificationItem' });
export type NotificationItem = z.infer<typeof NotificationItemSchema>;
