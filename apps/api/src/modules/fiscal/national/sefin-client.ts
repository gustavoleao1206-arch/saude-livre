import { Agent, request } from 'node:https';
import { rootCertificates } from 'node:tls';

/*
 * Cliente HTTP da Sefin Nacional com TLS mútuo (ADR-0020, C-21c): o A1 do CNPJ autentica a conexão (a Sefin
 * identifica o contribuinte pelo certificado, E1200 a E1209). Usa a chave e o certificado em PEM, lidos pelo
 * node-forge: o OpenSSL 3 recusa os .pfx antigos (RC2), comuns nos A1. O servidor é sempre conferido; uma AC extra
 * (`NFSE_SEFIN_CA_FILE`) entra junto com as raízes do Node, para a cadeia ICP-Brasil ou o servidor falso dos testes.
 */

export interface SefinTls {
  readonly privateKeyPem: string;
  readonly certificatePem: string;
  readonly chainPem: readonly string[];
  /** AC extra para conferir o servidor (PEM), além das raízes do Node. */
  readonly extraCaPem?: string | null;
}

export interface SefinResponse {
  readonly status: number;
  /** Corpo em JSON (`null` se vazio ou não JSON). */
  readonly body: unknown;
  /** Cabeçalho `Retry-After`, como veio (o ADN pode pedir para esperar). */
  readonly retryAfter?: string | null;
}

/** Resposta binária (o PDF do DANFSe no ADN). */
export interface SefinBinaryResponse {
  readonly status: number;
  readonly contentType: string;
  readonly bytes: Buffer;
}

interface RawResponse {
  readonly status: number;
  readonly contentType: string;
  readonly retryAfter: string | null;
  readonly bytes: Buffer;
}

const json = (raw: RawResponse): SefinResponse => {
  const text = raw.bytes.toString('utf8');
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: raw.status, body, retryAfter: raw.retryAfter };
};

/** Falha de transporte (rede, TLS, tempo esgotado): a nota volta à fila, e o reenvio consulta a DPS antes. */
export class SefinTransportError extends Error {
  override readonly name = 'SefinTransportError';
}

const TIMEOUT_MS = 30_000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;

export class SefinClient {
  private readonly agent: Agent;

  constructor(
    private readonly baseUrl: string,
    tls: SefinTls,
  ) {
    this.agent = new Agent({
      key: tls.privateKeyPem,
      cert: [tls.certificatePem, ...tls.chainPem].join('\n'),
      ca: tls.extraCaPem ? [...rootCertificates, tls.extraCaPem] : undefined,
      rejectUnauthorized: true,
      keepAlive: false,
      minVersion: 'TLSv1.2',
    });
  }

  async get(path: string): Promise<SefinResponse> {
    return json(await this.send('GET', path, null, 'application/json'));
  }

  async post(path: string, body: Record<string, string>): Promise<SefinResponse> {
    return json(await this.send('POST', path, JSON.stringify(body), 'application/json'));
  }

  /** GET de um arquivo (PDF): o corpo como veio, até o limite de tamanho. */
  getBinary(path: string, accept: string): Promise<SefinBinaryResponse> {
    return this.send('GET', path, null, accept);
  }

  close(): void {
    this.agent.destroy();
  }

  private send(method: 'GET' | 'POST', path: string, payload: string | null, accept: string): Promise<RawResponse> {
    const url = new URL(this.baseUrl.replace(/\/+$/, '') + path);
    return new Promise((resolve, reject) => {
      const req = request(
        url,
        {
          method,
          agent: this.agent,
          headers: {
            Accept: accept,
            ...(payload === null
              ? {}
              : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) req.destroy(new SefinTransportError('resposta grande demais'));
            else chunks.push(chunk);
          });
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              contentType: String(res.headers['content-type'] ?? ''),
              retryAfter: res.headers['retry-after'] ?? null,
              bytes: Buffer.concat(chunks),
            }),
          );
          res.on('error', (error) => reject(new SefinTransportError(error.message)));
        },
      );
      req.setTimeout(TIMEOUT_MS, () => req.destroy(new SefinTransportError('tempo esgotado')));
      req.on('error', (error) =>
        reject(error instanceof SefinTransportError ? error : new SefinTransportError(error.message)),
      );
      if (payload !== null) req.write(payload);
      req.end();
    });
  }
}
