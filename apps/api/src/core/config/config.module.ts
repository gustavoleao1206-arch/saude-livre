import { Global, Module } from '@nestjs/common';
import { getEnv } from './env.js';

export const APP_ENV = Symbol('APP_ENV');

@Global()
@Module({
  providers: [{ provide: APP_ENV, useFactory: getEnv }],
  exports: [APP_ENV],
})
export class AppConfigModule {}
