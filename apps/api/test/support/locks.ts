import type { PrismaClient } from '../../src/generated/prisma/client.js';

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Conexões paradas na trava consultiva do tenant (mesma chave de `lockNetworkAdmins`, em
 * `src/core/access/last-admin.ts`: `pg_advisory_xact_lock(hashtext('sl:network-admins'),
 * hashtext(tenantId))`). Na trava de duas chaves int4, `classid` = 1ª chave, `objid` = 2ª e
 * `objsubid` = 2.
 */
export async function waitingOnNetworkAdminLock(owner: PrismaClient, tenantId: string): Promise<number> {
  const [row] = await owner.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n
    FROM pg_locks
    WHERE locktype = 'advisory' AND NOT granted AND objsubid = 2
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND classid = hashtext('sl:network-admins')::oid
      AND objid = hashtext(${tenantId})::oid`;
  return row?.n ?? 0;
}

/**
 * Sobreposição GARANTIDA de requisições que disputam o conjunto de administradores da rede
 * (2.4.3): uma transação do teste segura a trava do tenant, `fire` dispara as requisições e a
 * trava só é solta quando `waiters` delas estiverem paradas nela (`pg_locks`) — ou quando todas
 * terminarem sem esperar, ou no prazo. Devolve o resultado e quantas esperaram: se o código não
 * pegar a trava, `waited` fica abaixo do esperado e o teste falha, qualquer que seja a ordem em
 * que as requisições chegaram.
 */
export async function withNetworkAdminLockHeld<T>(
  owner: PrismaClient,
  tenantId: string,
  fire: () => Promise<T>,
  options: { waiters: number; timeoutMs?: number },
): Promise<{ result: T; waited: number }> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let signalHeld!: () => void;
  const held = new Promise<void>((resolve) => (signalHeld = resolve));
  const holder = owner.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sl:network-admins'), hashtext(${tenantId}))`;
      signalHeld();
      await released;
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
  // Falha antes de pegar a trava: não deixa o teste esperando para sempre.
  holder.catch(() => signalHeld());
  await held;

  let settled = false;
  const pending = fire().finally(() => {
    settled = true;
  });
  // Evita "unhandled rejection" enquanto o laço espera; o erro aparece no `await pending`.
  pending.catch(() => undefined);
  let waited = 0;
  try {
    const deadline = Date.now() + (options.timeoutMs ?? 5_000);
    while (!settled && Date.now() < deadline) {
      waited = await waitingOnNetworkAdminLock(owner, tenantId);
      if (waited >= options.waiters) break;
      await pause(20);
    }
  } finally {
    release();
    await holder;
  }
  return { result: await pending, waited };
}
