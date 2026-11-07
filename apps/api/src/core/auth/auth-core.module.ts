import { Global, Module } from '@nestjs/common';
import { AccessDenial } from '../access/access-denial.js';
import { AccessService } from '../access/access.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AccessRevocationService } from './access-revocation.service.js';
import { SecretBox, TokenHasher } from './auth-crypto.service.js';
import { AuthCookies } from './cookies.js';
import { SessionService } from './session.service.js';
import { TrustedDeviceService } from './trusted-device.service.js';
import { UnknownEmailAttempts } from './unknown-email-attempts.service.js';

/**
 * Núcleo de autenticação, autorização e auditoria compartilhado pelos módulos (os guards e
 * interceptors globais são registrados no AppModule, na ordem certa).
 */
@Global()
@Module({
  providers: [
    TokenHasher,
    SecretBox,
    AuthCookies,
    SessionService,
    TrustedDeviceService,
    AccessService,
    AccessDenial,
    AuditService,
    AccessRevocationService,
    UnknownEmailAttempts,
  ],
  exports: [
    TokenHasher,
    SecretBox,
    AuthCookies,
    SessionService,
    TrustedDeviceService,
    AccessService,
    AccessDenial,
    AuditService,
    AccessRevocationService,
    UnknownEmailAttempts,
  ],
})
export class AuthCoreModule {}
