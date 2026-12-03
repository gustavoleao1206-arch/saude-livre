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
 *   operações em curso terminarem (`DEPLOY_GATE_WAIT_MINUTES`, sem espera por padrão), ou desiste sem
 *   tocar no banco (o container não sobe e a versão anterior fica no ar).
 *
 * A trava é da sessão: uma conexão própria, fora do pool do Prisma. Se o processo morre, a conexão cai e a trava solta.
 * Se a CONEXÃO cai com o processo vivo (a rede, o banco reiniciado, um `pg_terminate_backend`), a trava também solta: a
 * conexão tem keepalive do TCP, o erro dela é tratado (o processo não cai com um erro solto), e o comando longo confere
 * a trava antes de cada etapa (`assertHeld`) e para se ela sumiu (D6 e E7 da quinta revisão).
 */
export const PLATFORM_LOCK_KEY = 7_340_034_000_034n;
/** Prazo para conectar: o banco fora do ar não pendura o comando nem o deploy. */
const CONNECT_TIMEOUT_MS = 10_000;

/** A trava da plataforma sumiu: a conexão dela caiu (o comando para, e o mesmo comando continua depois). */
export class PlatformLockLostError extends PlatformRefusedError {
  override readonly name = 'PlatformLockLostError';
  constructor() {
    super(
      'A conexão que segurava a trava da plataforma caiu: o comando parou antes da próxima etapa (outro comando ou um ' +
        'deploy poderia começar). Rode o mesmo comando de novo.',
    );
  }
}

const connect = async (connectionString: string): Promise<pg.Client> => {
  const client = new pg.Client({
    connectionString,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  });
  // A queda da conexão chega como evento: sem ouvinte, o processo cairia com um erro solto.
  client.on('error', () => undefined);
  await client.connect();
  return client;
};

export interface PlatformLock {
  /** O processo do banco que segura a trava (para os testes derrubarem a conexão). */
  readonly pid: number;
  /** Lança `PlatformLockLostError` se a conexão da trava caiu (a trava da sessão foi junto). */
  assertHeld(): Promise<void>;
  release(): Promise<void>;
}

/** A trava de uma conexão: acompanha a queda dela (sem erro solto) e confere com uma consulta. */
async function held(client: pg.Client): Promise<PlatformLock> {
  let lost = false;
  client.on('error', () => {
    lost = true;
  });
  client.on('end', () => {
    lost = true;
  });
  const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  let released = false;
  return {
    pid: rows[0]!.pid,
    assertHeld: async () => {
      if (released || lost) throw new PlatformLockLostError();
      try {
        await client.query('SELECT 1');
      } catch {
        lost = true;
        throw new PlatformLockLostError();
      }
    },
    release: async () => {
      released = true;
      await client.end().catch(() => undefined);
    },
  };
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
    return await held(client);
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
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
      if (rows[0]?.ok === true) return await held(client);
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
    return await held(client);
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
}
