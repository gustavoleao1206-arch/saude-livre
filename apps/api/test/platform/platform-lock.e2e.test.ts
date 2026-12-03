import { afterAll, describe, expect, it } from 'vitest';
import { PlatformRefusedError } from '../../src/scripts/platform/platform-ops.js';
import {
  acquireDeployLock,
  acquirePlatformLock,
  acquireTenantLock,
  type PlatformLock,
} from '../../src/scripts/platform/platform-lock.js';

// ADR-0034 (achado 11 da terceira revisão): a vez entre o deploy e as operações longas da plataforma.
describe('a vez entre o deploy e a exportação, o encerramento e a eliminação (ADR-0034)', () => {
  const url = process.env.DATABASE_MIGRATION_URL!;
  const held: PlatformLock[] = [];
  afterAll(async () => {
    for (const lock of held) await lock.release();
  });

  it('as operações longas rodam juntas; o deploy espera todas, e nenhuma começa durante o deploy', async () => {
    const export1 = await acquirePlatformLock(url);
    const purge1 = await acquirePlatformLock(url);
    held.push(export1, purge1);
    // O deploy não pega a vez enquanto houver operação em curso (aqui, sem esperar).
    expect(await acquireDeployLock(url, { waitMs: 0 })).toBeNull();
    await export1.release();
    expect(await acquireDeployLock(url, { waitMs: 0 })).toBeNull();
    await purge1.release();

    const deploy = await acquireDeployLock(url, { waitMs: 0 });
    expect(deploy).not.toBeNull();
    held.push(deploy!);
    await expect(acquirePlatformLock(url)).rejects.toBeInstanceOf(PlatformRefusedError);
    await expect(acquirePlatformLock(url)).rejects.toThrow(/deploy está aplicando as migrações/);
    await deploy!.release();

    // Com o deploy terminado, a operação começa; o deploy que chega espera (e desiste no prazo, sem tocar no banco).
    const later = await acquirePlatformLock(url);
    held.push(later);
    expect(await acquireDeployLock(url, { waitMs: 200, pauseMs: 50 })).toBeNull();
    await later.release();
  });

  it('um comando de encerramento por rede: o segundo na mesma rede recusa na hora, outra rede segue (C7)', async () => {
    const redeA = '00000000-0000-4000-8000-0000000000aa';
    const redeB = '00000000-0000-4000-8000-0000000000bb';
    const first = await acquireTenantLock(url, redeA);
    held.push(first);
    await expect(acquireTenantLock(url, redeA)).rejects.toThrow(/Outro comando da plataforma está mexendo/);
    const other = await acquireTenantLock(url, redeB);
    held.push(other);
    // A trava da rede não segura o deploy: ela convive com a vez das operações longas, que é a outra trava.
    await first.release();
    const again = await acquireTenantLock(url, redeA);
    held.push(again);
    await again.release();
    await other.release();
  });

  it('o banco fora do ar não deixa o comando nem o deploy esperando sem fim (o prazo da conexão)', async () => {
    // Um endereço sem servidor (porta fechada): a recusa vem em segundos, com o erro da conexão.
    const closed = url.replace(/@([^/:]+)(:\d+)?\//, '@127.0.0.1:1/');
    const started = Date.now();
    await expect(acquireTenantLock(closed, '00000000-0000-4000-8000-0000000000cc')).rejects.toThrow();
    await expect(acquireDeployLock(closed, { waitMs: 0 })).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(15_000);
  });
});
