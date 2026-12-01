import { Global, Module } from '@nestjs/common';
import { AccessDenial } from '../access/access-denial.js';
import { AccessService } from '../access/access.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AccessRevocationService } from './access-revocation.service.js';
import { TokenHasher } from './auth-crypto.service.js';
import { AuthCookies } from './cookies.js';
import { SessionService } from './session.service.js';
import { TrustedDeviceService } from './trusted-device.service.js';
import { LoginAttemptStore } from './login-attempt-store.service.js';
import { LoginChoiceSealer } from './login-choice.js';

/**
 * Núcleo de autenticação, autorização e auditoria compartilhado pelos módulos (os guards e
 * interceptors globais são registrados no AppModule, na ordem certa).
 */
@Global()
@Module({
  providers: [
    TokenHasher,
    AuthCookies,
    SessionService,
    TrustedDeviceService,
    AccessService,
    AccessDenial,
    AuditService,
    AccessRevocationService,
    LoginAttemptStore,
    LoginChoiceSealer,
  ],
  exports: [
    TokenHasher,
    AuthCookies,
    SessionService,
    TrustedDeviceService,
    AccessService,
    AccessDenial,
    AuditService,
    AccessRevocationService,
    LoginAttemptStore,
    LoginChoiceSealer,
  ],
})
export class AuthCoreModule {}
