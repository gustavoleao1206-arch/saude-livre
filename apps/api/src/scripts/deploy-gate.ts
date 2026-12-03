import { spawn } from 'node:child_process';
import { config } from 'dotenv';
import { acquireDeployLock } from './platform/platform-lock.js';

// (ADR-0034) A vez do deploy: `tsx src/scripts/deploy-gate.ts <comando> [argumentos]` pega a trava exclusiva da
// plataforma (espera a exportação, o encerramento ou a eliminação em curso terminar, até DEPLOY_GATE_WAIT_MINUTES,
// 1 por padrão: o health check do Coolify espera cerca de 165 s), roda o comando (no start.sh, `prisma migrate
// deploy`) segurando a trava e devolve o código dele. Sem a trava no prazo, sai com 75 sem tocar no banco: o container
// não sobe e a versão anterior continua no ar. Ver infra/production/README.md.
config({ path: new URL('../../../../.env', import.meta.url), quiet: true });

const [command, ...args] = process.argv.slice(2);
const url = process.env.DATABASE_MIGRATION_URL;
if (!command || !url) {
  console.error('Uso: deploy-gate.ts <comando> [argumentos], com DATABASE_MIGRATION_URL no ambiente.');
  process.exit(64);
}
const minutes = Number(process.env.DEPLOY_GATE_WAIT_MINUTES ?? '1');
const lock = await acquireDeployLock(url, {
  waitMs: (Number.isFinite(minutes) && minutes >= 0 ? minutes : 1) * 60_000,
  onWait: (waited) =>
    console.warn(
      `[deploy-gate] esperando a operação da plataforma em curso (exportação, encerramento ou eliminação) terminar ` +
        `(${Math.round(waited / 1_000)} s)`,
    ),
});
if (!lock) {
  console.error('[deploy-gate] a operação da plataforma não terminou no prazo: as migrações não rodaram.');
  process.exit(75);
}
const child = spawn(command, args, { stdio: 'inherit' });
const forward = (signal: NodeJS.Signals) => child.kill(signal);
process.on('SIGTERM', forward);
process.on('SIGINT', forward);
const code = await new Promise<number>((resolve) => {
  child.on('exit', (status, signal) => resolve(status ?? (signal ? 143 : 1)));
  child.on('error', () => resolve(127));
});
await lock.release();
process.exit(code);
