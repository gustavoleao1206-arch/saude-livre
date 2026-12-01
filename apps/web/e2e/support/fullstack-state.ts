// Conta do administrador do `bootstrap --demo` passada entre os specs de ponta a ponta
// (E2E_FULLSTACK=1): o fluxo-real.spec.ts faz o primeiro acesso (senha nova gerada na hora e MFA)
// e grava aqui a senha atual, o segredo TOTP e o último passo TOTP usado; o admin-real.spec.ts
// (projeto `fullstack-admin`, que depende do `fullstack` no playwright.config.ts) lê e continua.
//
// O arquivo fica ao lado do arquivo de credenciais do bootstrap (pasta temporária do
// e2e-fullstack.sh ou $RUNNER_TEMP na CI), com permissão 0600, e só tem dados FICTÍCIOS de teste.
// Caminho: E2E_STATE_FILE, ou `<E2E_CREDENTIALS_FILE>.estado.json`.
import { closeSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { totpStep } from "./totp";

export interface FullstackAdminState {
  /** Senha atual do administrador (gerada pelo teste). */
  password: string;
  /** Segredo TOTP (base32) cadastrado no primeiro acesso. */
  secret: string;
  /** Último passo TOTP aceito pela API (ela recusa repetir um passo já usado). */
  lastTotpStep: number;
}

export function fullstackStateFile(): string {
  const explicit = process.env.E2E_STATE_FILE;
  if (explicit) return explicit;
  const credentials = process.env.E2E_CREDENTIALS_FILE;
  if (!credentials) throw new Error("Defina E2E_CREDENTIALS_FILE (ou E2E_STATE_FILE) para os E2E de ponta a ponta.");
  return `${credentials}.estado.json`;
}

function writeStateFile(state: FullstackAdminState): void {
  writeFileSync(fullstackStateFile(), JSON.stringify(state), { encoding: "utf8", mode: 0o600 });
}

/**
 * Trava curta entre os processos do Playwright (arquivo criado com O_EXCL ao lado do estado). Os projetos
 * `fullstack-multiunit` e `fullstack-notifications` rodam ao mesmo tempo que a cadeia dos outros specs, e todos
 * entram como o administrador: sem a trava, dois deles reservavam o mesmo passo TOTP, e a API recusava o repetido
 * (CI 46338287058). Uma trava esquecida por um processo que caiu é descartada depois de 10 s.
 */
function withStateLock<T>(fn: () => T): T {
  const lock = `${fullstackStateFile()}.trava`;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx", 0o600));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10_000) rmSync(lock, { force: true });
      } catch {
        // A trava sumiu entre a tentativa e a conferência: tenta de novo.
      }
      if (Date.now() > deadline) throw new Error(`Trava do estado do administrador presa em ${lock}.`);
      Atomics.wait(pause, 0, 0, 25);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/** Grava o estado sem nunca voltar o último passo TOTP (outro projeto pode ter usado um passo depois desta cópia). */
export function writeAdminState(state: FullstackAdminState): void {
  withStateLock(() => {
    let last = state.lastTotpStep;
    try {
      last = Math.max(last, readAdminState().lastTotpStep);
    } catch {
      // Primeiro acesso: ainda não há estado gravado.
    }
    writeStateFile({ ...state, lastTotpStep: last });
  });
}

/**
 * Reserva, de forma atômica entre os projetos, o próximo passo TOTP do administrador: o seguinte ao último usado
 * por qualquer spec, ou o atual. Pode voltar o passo seguinte ao atual (a API aceita um passo de folga); quem chama
 * espera enquanto o passo estiver mais à frente.
 */
export function reserveAdminTotpStep(): number {
  return withStateLock(() => {
    const state = readAdminState();
    const step = Math.max(state.lastTotpStep + 1, totpStep());
    writeStateFile({ ...state, lastTotpStep: step });
    return step;
  });
}

export function readAdminState(): FullstackAdminState {
  const file = fullstackStateFile();
  let parsed: Partial<FullstackAdminState>;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<FullstackAdminState>;
  } catch {
    throw new Error(`Estado do administrador ausente em ${file}: o fluxo-real.spec.ts precisa rodar antes.`);
  }
  if (
    typeof parsed.password !== "string" ||
    typeof parsed.secret !== "string" ||
    !Number.isInteger(parsed.lastTotpStep)
  )
    throw new Error(`Estado do administrador inválido em ${file}.`);
  return parsed as FullstackAdminState;
}
