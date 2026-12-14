import { randomUUID } from 'node:crypto';
import type { Params } from 'nestjs-pino';
import type { Env } from '../config/env.js';

/** Chaves sensíveis ocultadas no primeiro nível do objeto logado e um nível abaixo (`*.chave`). */
const SENSITIVE_LOG_KEYS = [
  'password',
  // (ADR-0035) A senha nova e a atual dos formulários de credencial (o corpo nunca vai ao log; isto é a segunda barreira).
  'newPassword',
  'currentPassword',
  'senha',
  // O token do link da redefinição de senha (ADR-0035), da sessão e dos demais links.
  'token',
  'link',
  'cpf',
  'documento',
  'email',
  'telefone',
  'phone',
  // M02 (3.4): identificadores, nomes, nascimento, termo de busca e observações de pacientes.
  'cns',
  'foreignDocument',
  'fullName',
  'socialName',
  'motherName',
  'birthDate',
  'query',
  'notes',
  // C-06: contatos, endereço e as pessoas aninhadas do cadastro (responsável novo).
  'phones',
  'address',
  'newGuardian',
  'guardians',
  // M03: contato comercial do fornecedor (pessoa natural).
  'contactName',
  'contactEmail',
  'contactPhone',
  // M05 (2.4.16; revisão da 4a, S16): chave PIX da devolução e referências do pagamento.
  'pixKey',
  'paymentKey',
  'refundPlan',
  'pixE2eId',
  'nsu',
  'reversalNsu',
  'bankReference',
  // (ADR-0046) Segunda barreira da consulta de CPF na Assertiva (a integração não loga a resposta nem o token).
  'access_token',
  'clientSecret',
  'nome',
  'dataNascimento',
];

/**
 * Caminhos que NUNCA podem aparecer em logs (credenciais, sessão e dados pessoais).
 * Ao criar campos sensíveis novos (ex.: CPF, dados clínicos), inclua-os aqui.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  // (ADR-0019) Assinatura do webhook do WhatsApp.
  'req.headers["x-hub-signature-256"]',
  'res.headers["set-cookie"]',
  ...SENSITIVE_LOG_KEYS,
  ...SENSITIVE_LOG_KEYS.map((key) => `*.${key}`),
];

/** Caminho da URL sem a query string nem o fragmento. */
export const pathOnly = (url: string | undefined): string => (url ?? '').split(/[?#]/, 1)[0] ?? '';

/** (M07) O token do link de assinatura .ics é segredo: o caminho do feed vai ao log sem ele. */
export const logPath = (url: string | undefined): string =>
  pathOnly(url).replace(/^(\/api\/v1\/calendar-feeds\/)[^/]+\.ics$/, '$1[oculto].ics');

export function buildLoggerParams(env: Env): Params {
  return {
    pinoHttp: {
      level: env.LOG_LEVEL,
      redact: { paths: REDACT_PATHS, censor: '[oculto]' },
      // Sempre gerado aqui (revisão final do M01, S4): o id vai para os logs e para
      // `audit_events.request_id`, e o cliente não escolhe o que entra na trilha imutável. O web
      // não gera um próprio (e descarta o do navegador), então não há correlação a manter.
      genReqId: () => randomUUID(),
      autoLogging: { ignore: (req) => req.url?.startsWith('/api/v1/health') ?? false },
      // Não registra corpo nem query string (o pino-http entrega `req.url` = `originalUrl`, COM a
      // query): filtros de busca levam nome, e-mail ou CPF. Só o caminho vai para o log.
      serializers: {
        req: (req: { id: string; method: string; url?: string }) => ({
          id: req.id,
          method: req.method,
          url: logPath(req.url),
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
