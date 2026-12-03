import { Module } from '@nestjs/common';
import { AuthStateService } from './auth-state.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { CurrentPasswordService } from './current-password.service.js';
import { LoginAttemptsService } from './login-attempts.service.js';
import { MfaService } from './mfa.service.js';
import { PasswordResetService } from './password-reset.service.js';

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    MfaService,
    AuthStateService,
    LoginAttemptsService,
    CurrentPasswordService,
    PasswordResetService,
  ],
  exports: [AuthService, LoginAttemptsService, CurrentPasswordService],
})
export class AuthModule {}
