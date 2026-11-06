import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { config } from 'dotenv';
import { AppModule } from './app.module.js';
import { configureApp, mountOpenApi } from './bootstrap.js';
import { getEnv } from './core/config/env.js';

// Em desenvolvimento, carrega o .env da raiz do monorepo. Em produção, as variáveis
// vêm do ambiente do servidor (o arquivo não existe).
config({ path: new URL('../../../.env', import.meta.url), quiet: true });

const env = getEnv();
const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
configureApp(app, env);
mountOpenApi(app, env);
await app.listen(env.API_PORT, env.API_HOST);
