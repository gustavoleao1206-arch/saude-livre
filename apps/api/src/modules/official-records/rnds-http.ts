import { request as httpRequest } from 'node:http';
import { Agent, request as httpsRequest } from 'node:https';
import { rootCertificates } from 'node:tls';
import { assertRndsUrl } from './rnds-endpoints.js';

/** O certificado do estabelecimento em PEM (o OpenSSL 3 recusa os .pfx antigos, como na Sefin). Só em memória. */
export interface RndsTls {
  readonly privateKeyPem: string;
  readonly certificatePem: string;
  readonly chainPem: readonly string[];
}

export interface RndsResponse {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

/** Falha de rede, TLS ou tempo esgotado. Sem o texto do erro: ele pode trazer o endereço com o identificador. */
export class RndsTransportError extends Error {
  override readonly name = 'RndsTransportError';
}

const TIMEOUT_MS = 20_000;
const MAX_BODY_BYTES = 1024 * 1024;

/** Um pedido à RNDS: o servidor é sempre conferido, redirecionamento nunca é seguido e a resposta tem tamanho máximo. */
export function rndsRequest(
  raw: string,
  options: {
    readonly method?: 'GET' | 'POST' | 'DELETE';
    readonly headers?: Record<string, string>;
    readonly body?: string;
    readonly tls?: RndsTls | null;
    readonly extraCaPem?: string | null;
  } = {},
): Promise<RndsResponse> {
  const url = assertRndsUrl(raw);
  const https = url.protocol === 'https:';
  const agent = https
    ? new Agent({
        ...(options.tls
          ? {
              key: options.tls.privateKeyPem,
              cert: [options.tls.certificatePem, ...options.tls.chainPem].join('\n'),
            }
          : {}),
        ...(options.extraCaPem ? { ca: [...rootCertificates, options.extraCaPem] } : {}),
        rejectUnauthorized: true,
        keepAlive: false,
        minVersion: 'TLSv1.2',
      })
    : undefined;
  const { body } = options;
  return new Promise<RndsResponse>((resolve, reject) => {
    const fail = () => reject(new RndsTransportError('Sem resposta da RNDS'));
    const req = (https ? httpsRequest : httpRequest)(
      url,
      {
        method: options.method ?? 'GET',
        ...(agent ? { agent } : {}),
        headers: {
          Accept: 'application/json',
          ...options.headers,
          ...(body === undefined ? {} : { 'Content-Length': String(Buffer.byteLength(body)) }),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('error', fail);
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) req.destroy(new Error('grande demais'));
          else chunks.push(chunk);
        });
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error('tempo esgotado')));
    req.on('error', fail);
    if (body !== undefined) req.write(body);
    req.end();
  }).finally(() => agent?.destroy());
}

const MAX_WAIT_S = 24 * 3600;
/** `Retry-After` em segundos ou em data; limitado a um dia. */
export function retryAfterMs(value: string | string[] | undefined, now: Date): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const seconds = /^\d+$/.test(value.trim()) ? Number(value) : (Date.parse(value) - now.getTime()) / 1000;
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, MAX_WAIT_S) * 1000 : null;
}
