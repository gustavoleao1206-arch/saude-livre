import { isIP } from 'node:net';
import { z } from 'zod';

/**
 * Valor de `app.set('trust proxy', ...)` do Express (ver README, "IP do cliente"):
 * - `false`: não confia em proxy nenhum — `req.ip` é o IP do socket (padrão);
 * - número N: confia nos N saltos mais próximos (o IP vem da N-ésima entrada do `X-Forwarded-For`
 *   contada da direita); só é seguro se NADA além do web alcança a API;
 * - lista de sub-redes: confia só em quem conecta a partir delas (`loopback`, `linklocal`,
 *   `uniquelocal`, IP ou CIDR) — o recomendado em produção;
 * - `true`: confia em toda a cadeia (`req.ip` = entrada mais à esquerda, que o cliente escreve).
 *   Mantido por compatibilidade; não use em produção.
 */
export type TrustProxy = boolean | number | readonly string[];

/** Nomes de faixas aceitos pelo Express (`proxy-addr`). */
const TRUST_PROXY_RANGES = new Set(['loopback', 'linklocal', 'uniquelocal']);
/** Teto de saltos: além disso é engano de configuração (a topologia é borda → web → API). */
export const TRUST_PROXY_MAX_HOPS = 10;
const TRUST_PROXY_MESSAGE =
  'TRUST_PROXY deve ser false, true, um número de saltos (0 a ' +
  `${TRUST_PROXY_MAX_HOPS}) ou uma lista separada por vírgulas de loopback, linklocal, uniquelocal, IPs ou CIDRs ` +
  '(ex.: loopback ou 10.0.1.0/24)';

/** Faixa nomeada, IP (v4/v6) ou CIDR com prefixo válido para a família do endereço. */
function isTrustedRange(entry: string): boolean {
  if (TRUST_PROXY_RANGES.has(entry)) return true;
  const [address = '', prefix, ...rest] = entry.split('/');
  const family = isIP(address);
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128);
}

/** Texto da variável → valor do Express; `null` = inválido. */
export function parseTrustProxy(raw: string): TrustProxy | null {
  const value = raw.trim().toLowerCase();
  if (value === 'false' || value === '') return false;
  if (value === 'true') return true;
  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    return hops <= TRUST_PROXY_MAX_HOPS ? hops : null;
  }
  const entries = value.split(',').map((entry) => entry.trim());
  return entries.every(isTrustedRange) ? entries : null;
}

const TrustProxySchema = z
  .string()
  .default('false')
  .transform((raw, ctx): TrustProxy => {
    const parsed = parseTrustProxy(raw);
    if (parsed === null) {
      // A mensagem não repete o valor recebido (como as demais variáveis).
      ctx.addIssue({ code: 'custom', message: TRUST_PROXY_MESSAGE });
      return z.NEVER;
    }
    return parsed;
  });

/** Chave de 32 bytes em base64 padrão (como sai de `openssl rand -base64 32`). */
const isBase64Key32 = (value: string): boolean =>
  /^[A-Za-z0-9+/]{43}=?$/.test(value) && Buffer.from(value, 'base64').length === 32;

const base64Key32 = (name: string) =>
  z
    .string()
    .refine(isBase64Key32, `${name} deve ser uma chave de 32 bytes em base64 (gere com: openssl rand -base64 32)`);

/**
 * Variáveis de ambiente da API, validadas na inicialização.
 * A API recusa subir com configuração inválida (fail fast).
 */
const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_HOST: z.string().default('127.0.0.1'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3333),
    /** Conexão com o papel de aplicação (sl_app): só DML, sujeito a RLS. */
    DATABASE_URL: z.url().refine((u) => u.startsWith('postgres'), 'DATABASE_URL deve ser uma URL postgres'),
    /** Origem pública do frontend; usada na verificação de Origin (CSRF). */
    APP_ORIGIN: z.url().default('http://localhost:3100'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    /**
     * Em quem a API confia para o `X-Forwarded-For` (`TrustProxy`). Padrão `false`. Em produção, só
     * o salto do web: `loopback` (web e API no mesmo host) ou o IP/CIDR do web; ver README.
     */
    TRUST_PROXY: TrustProxySchema,
    /** HMAC-SHA256 dos tokens de sessão, de dispositivo confiável e dos códigos de recuperação. */
    SESSION_PEPPER: base64Key32('SESSION_PEPPER'),
    /** Chave AES-256-GCM dos segredos TOTP (versão 1 do chaveiro). */
    DATA_ENCRYPTION_KEY: base64Key32('DATA_ENCRYPTION_KEY'),
  })
  .refine((env) => env.SESSION_PEPPER !== env.DATA_ENCRYPTION_KEY, {
    message: 'SESSION_PEPPER e DATA_ENCRYPTION_KEY devem ser chaves diferentes',
    path: ['DATA_ENCRYPTION_KEY'],
  });

export type Env = z.infer<typeof EnvSchema>;

let cached: Env | undefined;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    // Não imprime valores, apenas os nomes das variáveis inválidas.
    const fields = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Configuração de ambiente inválida — ${fields}`);
  }
  return parsed.data;
}

export function getEnv(): Env {
  cached ??= loadEnv();
  return cached;
}

/** Somente para testes. */
export function resetEnvCache(): void {
  cached = undefined;
}
