import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { HealthResponseSchema } from '@sl/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { getEnv } from '../src/core/config/env.js';
import { PrismaService } from '../src/core/prisma/prisma.service.js';

describe('GET /api/v1/health (banco real: sl_test)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app, getEnv());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('responde 200 com contrato válido quando o banco está disponível', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    const body = HealthResponseSchema.parse(res.body);
    expect(body.status).toBe('ok');
    expect(body.checks.database).toBe('up');
  });

  it('envia cabeçalhos de segurança e não expõe a tecnologia', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['content-security-policy']).not.toContain('unsafe-inline');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  it('conecta com o papel de aplicação, que não pode ignorar RLS nem é superusuário', async () => {
    const prisma = app.get(PrismaService);
    const [role] = await prisma.$queryRaw<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }[]>`
      SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    expect(role).toEqual({ rolname: 'sl_app', rolsuper: false, rolbypassrls: false });
  });

  it('rota inexistente responde 404 sem detalhes internos', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/nao-existe').expect(404);
    expect(JSON.stringify(res.body)).not.toMatch(/stack|node_modules/i);
  });
});
