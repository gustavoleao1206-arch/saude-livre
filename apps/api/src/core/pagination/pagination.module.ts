import { Global, Module } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { CursorCodec } from './cursor.js';

/** Cursores cifrados das listas ordenadas por nome (chave derivada do `DATA_ENCRYPTION_KEY`). */
@Global()
@Module({
  providers: [{ provide: CursorCodec, inject: [APP_ENV], useFactory: (env: Env) => CursorCodec.fromEnv(env) }],
  exports: [CursorCodec],
})
export class PaginationModule {}
