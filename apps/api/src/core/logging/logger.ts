import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Params } from 'nestjs-pino';
import type { Env } from '../config/env.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Chaves sensíveis ocultadas no primeiro nível do objeto logado e um nível abaixo (`*.chave`). */
const SENSITIVE_LOG_KEYS = ['password', 'senha', 'token', 'cpf', 'documento', 'email', 'telefone', 'phone'];

/**
 * Caminhos que NUNCA podem aparecer em logs (credenciais, sessão e dados pessoais).
 * Ao criar campos sensíveis novos (ex.: CPF, dados clínicos), inclua-os aqui.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  ...SENSITIVE_LOG_KEYS,
  ...SENSITIVE_LOG_KEYS.map((key) => `*.${key}`),
];

/** Caminho da URL sem a query string nem o fragmento. */
export const pathOnly = (url: string | undefined): string => (url ?? '').split(/[?#]/, 1)[0] ?? '';

export function buildLoggerParams(env: Env): Params {
  return {
    pinoHttp: {
      level: env.LOG_LEVEL,
      redact: { paths: REDACT_PATHS, censor: '[oculto]' },
      // Aceita X-Request-Id do proxy apenas se for UUID (evita injeção em logs).
      genReqId: (req: IncomingMessage) => {
        const header = req.headers['x-request-id'];
        return typeof header === 'string' && UUID_RE.test(header) ? header : randomUUID();
      },
      autoLogging: { ignore: (req) => req.url?.startsWith('/api/v1/health') ?? false },
      // Não registra corpo nem query string (o pino-http entrega `req.url` = `originalUrl`, COM a
      // query): filtros de busca levam nome, e-mail ou CPF. Só o caminho vai para o log.
      serializers: {
        req: (req: { id: string; method: string; url?: string }) => ({
          id: req.id,
          method: req.method,
          url: pathOnly(req.url),
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      transport:
        env.NODE_ENV === 'development'
          ? { target: 'pino-pretty', options: { singleLine: true, translateTime: 'SYS:HH:MM:ss' } }
          : undefined,
    },
  };
}
