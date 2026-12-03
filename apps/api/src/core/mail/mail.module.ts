import { Global, Module } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { MailDispatcher } from './mail-dispatcher.service.js';
import { MAIL_SENDER, mailSenderFor } from './mail-sender.js';

/** Envio de e-mail (ADR-0035): o emissor da configuração (`MAIL_PROVIDER`) e o despacho fora da requisição. */
@Global()
@Module({
  providers: [
    { provide: MAIL_SENDER, inject: [APP_ENV], useFactory: (env: Env) => mailSenderFor(env) },
    MailDispatcher,
  ],
  exports: [MAIL_SENDER, MailDispatcher],
})
export class MailModule {}
