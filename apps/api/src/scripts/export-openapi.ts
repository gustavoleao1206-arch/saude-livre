import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../app.module.js';
import { buildOpenApiDocument, configureApp } from '../bootstrap.js';
import { getEnv } from '../core/config/env.js';

// Gera packages/contracts/openapi/openapi.json sem abrir porta nem consultar o banco.
process.env.DATABASE_URL ??= 'postgresql://openapi:openapi@127.0.0.1:1/openapi';
// Segredos descartáveis: a exportação não autentica ninguém, só lê os metadados das rotas.
process.env.SESSION_PEPPER ??= randomBytes(32).toString('base64');
process.env.DATA_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('base64');
process.env.LOG_LEVEL = 'silent';
process.env.NODE_ENV ??= 'test';

const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: false, bufferLogs: true });
configureApp(app, getEnv());
await app.init();
const document = buildOpenApiDocument(app);
const target = resolve(import.meta.dirname, '../../../../packages/contracts/openapi/openapi.json');
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, `${JSON.stringify(document, null, 2)}\n`);
await app.close();
console.warn(`OpenAPI exportado em ${target}`);
