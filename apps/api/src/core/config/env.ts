import { z } from 'zod';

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
    /** Habilite somente atrás de um proxy reverso confiável. */
    TRUST_PROXY: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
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
