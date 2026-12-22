import { Global, Module } from '@nestjs/common';
import { IdentifierRevealService } from './identifier-reveal.service.js';
import { UsageService } from './usage.service.js';

/** Limites de uso por usuário gravados no banco (M02 2.4.9). */
@Global()
@Module({ providers: [UsageService, IdentifierRevealService], exports: [UsageService, IdentifierRevealService] })
export class UsageModule {}
