import { SetMetadata } from '@nestjs/common';
import type { PermissionCode } from '@sl/contracts';

export const REQUIRED_PERMISSION = 'sl:required-permission';

export interface RequiredPermission {
  /** Basta UMA destas permissões (ex.: `/lookups/users` aceita gestão de usuários ou auditoria). */
  readonly codes: readonly PermissionCode[];
  /**
   * `unit` (padrão): a permissão precisa estar entre as efetivas na unidade da requisição
   * (vínculos da unidade sem as `networkOnly` ∪ vínculos de rede).
   * `network`: a permissão precisa vir de um vínculo de REDE (M01 3.6.1/3.6.5).
   */
  readonly scope: 'unit' | 'network';
}

/**
 * Exige uma permissão do catálogo (PermissionGuard) — ou qualquer uma de uma lista. Recusa →
 * 403 `access.forbidden` + auditoria.
 */
export const RequirePermission = (
  code: PermissionCode | readonly PermissionCode[],
  options: { scope?: RequiredPermission['scope'] } = {},
): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_PERMISSION, {
    codes: typeof code === 'string' ? [code] : [...code],
    scope: options.scope ?? 'unit',
  } satisfies RequiredPermission);
