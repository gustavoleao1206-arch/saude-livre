import { z } from 'zod';

/**
 * Variáveis de ambiente da API, validadas na inicialização.
 * A API recusa subir com configuração inválida (fail fast).
 */
const EnvSchema = z.object({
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
