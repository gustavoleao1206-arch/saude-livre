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
  app.post('/api/v1/auth/password/reset', (req, res) => {
    // (ADR-0035) Um erro que carregue o corpo da redefinição: o token, a senha nova e o link.
    req.log.error(
      {
        token: 'TokenSinteticoDaRedefinicao_0123456789abcdef',
        newPassword: 'Senha nova sintética 2026',
        input: { token: 'TokenSinteticoDaRedefinicao_0123456789abcdef', newPassword: 'Senha nova sintética 2026' },
        link: 'http://localhost:3100/redefinir-senha#token=TokenSinteticoDaRedefinicao_0123456789abcdef',
      },
      'falha sintética',
    );
    res.status(204).end();
  });
  app.get('/api/v1/calendar-feeds/:file', (_req, res) => {
    res.type('text/calendar').send('BEGIN:VCALENDAR');
  });
  app.post('/api/v1/sales/x/requests', (req, res) => {
    // Um erro que carregue o corpo do pedido de cancelamento (chave PIX) e do pagamento (E2E, NSU).
    req.log.error(
      {
        input: { pixKey: 'chave-pix-sintetica@exemplo.test', refundPlan: [{ amount: '10.00' }] },
        pixE2eId: 'E123SINTETICO',
        nsu: '987654',
      },
      'falha sintética',
    );
    res.json({ ok: true });
  });
  return { app, lines: () => chunks.join('').split('\n').filter(Boolean) };
}

describe('logs sem dados pessoais', () => {
  it('(ADR-0035) o token, a senha nova e o link da redefinição de senha não vão para o log', async () => {
    const { app, lines } = appWithLogs();
    await request(app).post('/api/v1/auth/password/reset').send({ token: 'x' });
    const all = lines().join('\n');
    expect(all).toContain('falha sintética');
    expect(all).not.toContain('TokenSinteticoDaRedefinicao');
    expect(all).not.toContain('Senha nova sintética');
  });

  it('(M07) o token do link de assinatura .ics não vai para o log', async () => {
    const { app, lines } = appWithLogs();
    const token = 'TokenSinteticoDoFeed_0123456789abcdefghijkl';
    await request(app).get(`/api/v1/calendar-feeds/${token}.ics`);
    const all = lines().join('\n');
    expect(all).not.toContain(token);
    expect(all).toContain('/api/v1/calendar-feeds/[oculto].ics');
  });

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

  it('chave PIX, plano de devolução, E2E e NSU nunca vão para o log (revisão da 4a, S16)', async () => {
    const { app, lines } = appWithLogs();
    await request(app).post('/api/v1/sales/x/requests').send({});
    const all = lines().join('\n');
    expect(all).not.toMatch(/chave-pix-sintetica|E123SINTETICO|987654|"amount"/);
    expect(all).toContain('[oculto]');
  });
});
