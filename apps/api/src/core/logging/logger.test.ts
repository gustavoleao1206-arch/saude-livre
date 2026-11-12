import { Writable } from 'node:stream';
import express from 'express';
import { type Options, pinoHttp } from 'pino-http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { Env } from '../config/env.js';
import { buildLoggerParams } from './logger.js';

/** Middleware de log real (mesmos parâmetros da API) escrevendo num buffer. */
function appWithLogs(): { app: express.Express; lines: () => string[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk.toString());
      done();
    },
  });
  const params = buildLoggerParams({ LOG_LEVEL: 'info', NODE_ENV: 'production' } as Env);
  const options = params.pinoHttp as Options;
  const app = express();
  app.use(pinoHttp(options, stream));
  app.get('/api/v1/users', (req, res) => {
    req.log.warn({ email: 'paciente@exemplo.test' }, 'aviso durante a requisição');
    res.json({ ok: true });
  });
  return { app, lines: () => chunks.join('').split('\n').filter(Boolean) };
}

describe('logs sem dados pessoais', () => {
  it('a URL vai para o log sem a query string (pode ter nome, e-mail ou CPF)', async () => {
    const { app, lines } = appWithLogs();
    await request(app).get('/api/v1/users?q=Maria%20da%20Silva&cpf=12345678909&email=paciente%40exemplo.test');
    const logged = lines();
    expect(logged.length).toBeGreaterThanOrEqual(2);
    for (const line of logged) {
      const entry = JSON.parse(line) as { req?: { url?: string } };
      expect(entry.req?.url).toBe('/api/v1/users');
    }
    const all = logged.join('\n');
    expect(all).not.toMatch(/Maria|12345678909|paciente/);
    expect(all).toContain('[oculto]');
  });
});
