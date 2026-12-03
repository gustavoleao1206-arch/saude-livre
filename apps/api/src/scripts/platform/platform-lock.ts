import pg from 'pg';
import { PlatformRefusedError } from './platform-ops.js';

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
 *   operações em curso terminarem, ou desiste sem tocar no banco (o container não sobe e a versão anterior fica no ar).
 *
 * A trava é da sessão: uma conexão própria, fora do pool do Prisma. Se o processo morre, a conexão cai e a trava solta.
 */
export const PLATFORM_LOCK_KEY = 7_340_034_000_034n;

export interface PlatformLock {
  release(): Promise<void>;
}

/** A trava compartilhada da operação longa da plataforma, ou a recusa se um deploy estiver aplicando migrações. */
export async function acquirePlatformLock(connectionString: string): Promise<PlatformLock> {
  const client = new pg.Client({ connectionString });
  await client.connect();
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
  const client = new pg.Client({ connectionString });
  await client.connect();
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
      if (waited - lastNotice >= 60_000) {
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
