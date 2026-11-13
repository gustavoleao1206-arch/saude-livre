import { Global, Module } from '@nestjs/common';
import { UsageService } from './usage.service.js';

/** Limites de uso por usuário gravados no banco (M02 2.4.9). */
@Global()
@Module({ providers: [UsageService], exports: [UsageService] })
export class UsageModule {}
