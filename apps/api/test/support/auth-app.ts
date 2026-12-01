import type { DynamicModule, Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  type Problem,
  type ProblemCode,
  problemCodeInfo,
  ProblemSchema,
} from '@sl/contracts';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/bootstrap.js';
import { base32Decode, totp } from '../../src/core/auth/totp.js';
import { ClockService } from '../../src/core/clock/clock.service.js';
import { APP_ENV } from '../../src/core/config/config.module.js';
import { type Env, getEnv } from '../../src/core/config/env.js';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/**
 * Relógio controlado pelo teste; `sleep` não espera (registra o atraso pedido). O piso de tempo
 * das respostas (`sleepUntil`) também é só registrado — com o trabalho real já feito até ali —,
 * a não ser com `waitFloors: true` (o teste que confere a espera de verdade).
 */
export class FakeClock extends ClockService {
  private current: number;
  readonly sleeps: number[] = [];
  readonly floors: { elapsedMs: number; targetMs: number }[] = [];

  constructor(
    start: Date = new Date(),
    private readonly options: { waitFloors?: boolean } = {},
  ) {
    super();
    this.current = start.getTime();
  }

  override async sleepUntil(startedMs: number, targetMs: number): Promise<void> {
    this.floors.push({ elapsedMs: this.monotonicMs() - startedMs, targetMs });
    if (this.options.waitFloors) await super.sleepUntil(startedMs, targetMs);
  }

  override now(): Date {
    return new Date(this.current);
  }

  override sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    return Promise.resolve();
  }

  advance(ms: number): void {
    this.current += ms;
  }
}

export interface TestApp {
  readonly app: NestExpressApplication;
  readonly clock: FakeClock;
  readonly env: Env;
  close(): Promise<void>;
}

/**
 * Aplicação completa (AppModule + configureApp) contra o banco sl_test, com relógio falso e
 * `TRUST_PROXY=loopback` (o supertest conecta por 127.0.0.1, no papel do web) — cada "navegador"
 * dos testes usa um IP próprio em X-Forwarded-For, para os limites por IP não vazarem entre
 * testes. `options.env.TRUST_PROXY` troca a configuração (aplicada pelo próprio `configureApp`).
 */
export async function createTestApp(
  options: {
    env?: Partial<Env>;
    imports?: (Type | DynamicModule)[];
    clock?: FakeClock;
    /** Provedores trocados (ex.: a regra dos pacientes reais da importação, ADR-0033). */
    overrides?: readonly { readonly provide: unknown; readonly useValue: unknown }[];
  } = {},
): Promise<TestApp> {
  const env: Env = { ...getEnv(), TRUST_PROXY: ['loopback'], ...options.env };
  const clock = options.clock ?? new FakeClock();
  let builder = Test.createTestingModule({ imports: [AppModule, ...(options.imports ?? [])] })
    .overrideProvider(ClockService)
    .useValue(clock)
    .overrideProvider(APP_ENV)
    .useValue(env);
  for (const o of options.overrides ?? []) builder = builder.overrideProvider(o.provide).useValue(o.useValue);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
  configureApp(app, env);
  await app.init();
  return { app, clock, env, close: () => app.close() };
}

let ipCounter = 0;
/** IP único por navegador de teste (10.x.y.z). */
export const nextIp = (): string => {
  ipCounter += 1;
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
};

export interface SendOptions {
  /** Envia cabeçalho CSRF e Origin corretos (padrão: true em métodos que alteram estado). */
  readonly csrf?: boolean;
  readonly headers?: Record<string, string>;
  /**
   * Junta o corpo em bytes (`Buffer` em `res.body`) para downloads que o supertest não guarda, como o ZIP; a resposta
   * JSON (um problema) continua vindo como objeto.
   */
  readonly binary?: boolean;
}

/** Parser do supertest para `binary`: bytes, ou o objeto quando a resposta é JSON. */
const bytesOrJson = (
  res: NodeJS.ReadableStream & { headers: Record<string, string | undefined> },
  done: (err: Error | null, body: unknown) => void,
) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => {
    const body = Buffer.concat(chunks);
    const json = /json/.test(res.headers['content-type'] ?? '');
    try {
      done(null, json ? (JSON.parse(body.toString('utf8')) as unknown) : body);
    } catch (error) {
      done(error as Error, null);
    }
  });
};

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/**
 * Navegador simulado: guarda os cookies recebidos (Set-Cookie), envia-os de volta e manda os
 * cabeçalhos CSRF que o web envia. Permite copiar ou apagar cookies para simular outro
 * computador ou um navegador que só tem o cookie de dispositivo confiável.
 */
export class TestBrowser {
  readonly cookies = new Map<string, string>();
  /** Todas as respostas recebidas (para conferir que nenhuma vaza dado sensível). */
  readonly responses: { route: string; res: request.Response }[] = [];

  constructor(
    private readonly app: TestApp,
    readonly ip: string = nextIp(),
    readonly userAgent = 'Vitest/1.0 (navegador de teste)',
  ) {}

  get(path: string, options: SendOptions = {}): Promise<request.Response> {
    return this.send('get', path, undefined, options);
  }

  post(path: string, body?: object, options: SendOptions = {}): Promise<request.Response> {
    return this.send('post', path, body, options);
  }

  put(path: string, body?: object, options: SendOptions = {}): Promise<request.Response> {
    return this.send('put', path, body, options);
  }

  patch(path: string, body?: object, options: SendOptions = {}): Promise<request.Response> {
    return this.send('patch', path, body, options);
  }

  delete(path: string, options: SendOptions = {}): Promise<request.Response> {
    return this.send('delete', path, undefined, options);
  }

  async send(method: Method, path: string, body?: object, options: SendOptions = {}): Promise<request.Response> {
    let req = request(this.app.app.getHttpServer())
      [method](`/api/v1${path}`)
      .set('X-Forwarded-For', this.ip)
      .set('User-Agent', this.userAgent);
    if (this.cookies.size > 0) {
      req = req.set(
        'Cookie',
        [...this.cookies].map(([name, value]) => `${name}=${value}`),
      );
    }
    // Como o cliente do web: o cabeçalho anti-CSRF vai em toda requisição (as leituras de paciente
    // também o exigem, M02 3.5); o navegador só manda `Origin` nos métodos que alteram estado.
    if (options.csrf !== false) {
      req = req.set(CSRF_HEADER, CSRF_HEADER_VALUE);
      if (method !== 'get') req = req.set('Origin', new URL(this.app.env.APP_ORIGIN).origin);
    }
    for (const [name, value] of Object.entries(options.headers ?? {})) req = req.set(name, value);
    if (options.binary) req = req.buffer(true).parse(bytesOrJson as unknown as Parameters<typeof req.parse>[0]);
    const res = body === undefined ? await req : await req.send(body);
    this.absorb(res);
    this.responses.push({ route: `${method.toUpperCase()} ${path}`, res });
    return res;
  }

  /** Aplica os Set-Cookie da resposta (cookie apagado = valor vazio ou expirado em 1970). */
  absorb(res: request.Response): void {
    for (const raw of setCookies(res)) {
      const [pair = ''] = raw.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (value === '' || /expires=Thu, 01 Jan 1970/i.test(raw)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  /** Outro navegador com cópia dos cookies (ou só dos nomes indicados). */
  clone(only?: string[]): TestBrowser {
    const copy = new TestBrowser(this.app, nextIp(), this.userAgent);
    for (const [name, value] of this.cookies) if (!only || only.includes(name)) copy.cookies.set(name, value);
    return copy;
  }
}

export function setCookies(res: request.Response): string[] {
  const header = res.headers['set-cookie'] as string | string[] | undefined;
  if (header === undefined) return [];
  return Array.isArray(header) ? header : [header];
}

/** Código TOTP atual para o segredo base32 do cadastro. */
export const totpCode = (secret: string, clock: FakeClock): string => totp(base32Decode(secret), clock.now());

/** Confere uma resposta de erro no formato do contrato (application/problem+json + código). */
export function expectProblem(res: request.Response, status: number, code: ProblemCode): Problem {
  if (res.status !== status || (res.body as { code?: string }).code !== code) {
    throw new Error(`Esperado ${status} ${code}, recebido ${res.status} ${JSON.stringify(res.body)}`);
  }
  const contentType = String(res.headers['content-type']);
  if (!contentType.startsWith('application/problem+json')) throw new Error(`Content-Type ${contentType}`);
  const problem = ProblemSchema.parse(res.body);
  if (problem.title !== problemCodeInfo(code).message) throw new Error(`title fora do catálogo: ${problem.title}`);
  return problem;
}

export function expectStatus(res: request.Response, status: number): void {
  if (res.status !== status) throw new Error(`Esperado ${status}, recebido ${res.status} ${JSON.stringify(res.body)}`);
}

export interface SignInResult {
  /** Segredo TOTP (base32) do cadastro feito agora ou informado. */
  readonly secret?: string;
  readonly recoveryCodes?: string[];
  readonly steps: string[];
}

/**
 * Faz o login completo, cumprindo os passos pedidos: troca da senha provisória
 * (`newPassword`), cadastro do MFA e verificação (avança o relógio 31 s antes de cada código,
 * para o anti-replay não recusar o mesmo passo de tempo).
 */
export async function signIn(
  browser: TestBrowser,
  clock: FakeClock,
  credentials: { email: string; password: string; newPassword?: string; secret?: string; rememberDevice?: boolean },
): Promise<SignInResult> {
  const steps: string[] = [];
  let secret = credentials.secret;
  let recoveryCodes: string[] | undefined;
  let res = await browser.post('/auth/login', { email: credentials.email, password: credentials.password });
  for (let guard = 0; guard < 5; guard += 1) {
    expectStatus(res, 200);
    const status = (res.body as { status: string }).status;
    steps.push(status);
    if (status === 'authenticated') return { secret, recoveryCodes, steps };
    if (status === 'password_change_required') {
      res = await browser.post('/auth/password/change-required', { newPassword: credentials.newPassword });
    } else if (status === 'mfa_enrollment_required') {
      const enroll = await browser.post('/auth/mfa/enroll');
      expectStatus(enroll, 200);
      secret = (enroll.body as { secret: string }).secret;
      clock.advance(31_000);
      res = await browser.post('/auth/mfa/enroll/confirm', {
        code: totpCode(secret, clock),
        rememberDevice: credentials.rememberDevice ?? true,
      });
      recoveryCodes = (res.body as { recoveryCodes?: string[] }).recoveryCodes;
    } else if (status === 'mfa_required') {
      if (!secret) throw new Error('MFA pedido sem segredo conhecido');
      clock.advance(31_000);
      res = await browser.post('/auth/mfa/verify', {
        code: totpCode(secret, clock),
        rememberDevice: credentials.rememberDevice ?? true,
      });
    } else {
      throw new Error(`Passo inesperado: ${status}`);
    }
  }
  throw new Error(`Login não concluiu: ${steps.join(' → ')}`);
}
