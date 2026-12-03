import pg from 'pg';
import { PlatformRefusedError } from './platform-errors.js';

/**
 * (ADR-0034) A vez entre o deploy e as operações longas da plataforma, por uma trava consultiva do banco.
 *
 * A exportação, o encerramento e a eliminação seguram tabelas de todas as redes por minutos (o retrato de leitura da
 * exportação e do lacre, as exclusões da eliminação). Uma migração que precise de uma dessas tabelas esperaria a trava,
 * pararia as leituras das outras redes atrás dela e, depois dos 15 s do `lock_timeout` do papel dono, falharia e
 * ficaria marcada como falha (P3009), travando os deploys seguintes até alguém resolver à mão.
 *
 * Por isso:
 * - cada operação longa segura a trava COMPARTILHADA durante todo o comando (várias podem rodar juntas) e recusa
 *   começar enquanto um deploy aplica migrações;
 * - o deploy (`deploy-gate.ts`, no `start.sh`) pega a trava EXCLUSIVA antes de `prisma migrate deploy`: espera as
 *   operações em curso terminarem (1 minuto por padrão, dentro da espera do health check do Coolify), ou desiste sem
 *   tocar no banco (o container não sobe e a versão anterior fica no ar).
 *
 * A trava é da sessão: uma conexão própria, fora do pool do Prisma. Se o processo morre, a conexão cai e a trava solta.
 */
export const PLATFORM_LOCK_KEY = 7_340_034_000_034n;
/** Prazo para conectar: o banco fora do ar não pendura o comando nem o deploy. */
const CONNECT_TIMEOUT_MS = 10_000;

const connect = async (connectionString: string): Promise<pg.Client> => {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });
  await client.connect();
  return client;
};

export interface PlatformLock {
  release(): Promise<void>;
}

/** A trava compartilhada da operação longa da plataforma, ou a recusa se um deploy estiver aplicando migrações. */
export async function acquirePlatformLock(connectionString: string): Promise<PlatformLock> {
  const client = await connect(connectionString);
  try {
    const { rows } = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock_shared($1::bigint) AS ok', [
      PLATFORM_LOCK_KEY.toString(),
    ]);
    if (rows[0]?.ok !== true) {
      throw new PlatformRefusedError(
        'Um deploy está aplicando as migrações do banco agora. Rode o comando de novo em alguns minutos. Nada foi ' +
          'gravado.',
      );
    }
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
  return {
    release: async () => {
      await client.end().catch(() => undefined);
    },
  };
}

/** A trava exclusiva do deploy: tenta até `waitMs`, avisando a cada minuto. `null` quando não conseguiu. */
export async function acquireDeployLock(
  connectionString: string,
  options: { waitMs: number; pauseMs?: number; onWait?: (waitedMs: number) => void },
): Promise<PlatformLock | null> {
  const client = await connect(connectionString);
  const started = Date.now();
  const pause = options.pauseMs ?? 5_000;
  let lastNotice = 0;
  try {
    for (;;) {
      const { rows } = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1::bigint) AS ok', [
        PLATFORM_LOCK_KEY.toString(),
      ]);
      if (rows[0]?.ok === true) {
        return {
          release: async () => {
            await client.end().catch(() => undefined);
          },
        };
      }
      const waited = Date.now() - started;
      if (waited >= options.waitMs) {
        await client.end().catch(() => undefined);
        return null;
      }
      if (waited - lastNotice >= 15_000) {
        lastNotice = waited;
        options.onWait?.(waited);
      }
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
}

/**
 * (C7 da quarta revisão) A trava de UMA rede para os comandos que mudam o encerramento dela (o começo, o lacre, a
 * eliminação, a reativação, o adendo): dois operadores não rodam dois deles ao mesmo tempo na mesma rede. Sem esperar:
 * se outro comando está nela, a recusa vem na hora.
 */
export async function acquireTenantLock(connectionString: string, tenantId: string): Promise<PlatformLock> {
  const client = await connect(connectionString);
  try {
    const { rows } = await client.query<{ ok: boolean }>(
      `SELECT pg_try_advisory_lock(hashtextextended('sl:tenant-closing:' || $1::text, 0)) AS ok`,
      [tenantId],
    );
    if (rows[0]?.ok !== true) {
      throw new PlatformRefusedError(
        'Outro comando da plataforma está mexendo no encerramento desta rede agora. Espere ele terminar. Nada foi ' +
          'gravado.',
      );
    }
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
  return {
    release: async () => {
      await client.end().catch(() => undefined);
    },
  };
}
