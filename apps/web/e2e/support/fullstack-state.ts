// Conta do administrador do `bootstrap --demo` passada entre os specs de ponta a ponta
// (E2E_FULLSTACK=1): o fluxo-real.spec.ts faz o primeiro acesso (senha nova gerada na hora e MFA)
// e grava aqui a senha atual, o segredo TOTP e o último passo TOTP usado; o admin-real.spec.ts
// (projeto `fullstack-admin`, que depende do `fullstack` no playwright.config.ts) lê e continua.
//
// O arquivo fica ao lado do arquivo de credenciais do bootstrap (pasta temporária do
// e2e-fullstack.sh ou $RUNNER_TEMP na CI), com permissão 0600, e só tem dados FICTÍCIOS de teste.
// Caminho: E2E_STATE_FILE, ou `<E2E_CREDENTIALS_FILE>.estado.json`.
import { readFileSync, writeFileSync } from "node:fs";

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

export function writeAdminState(state: FullstackAdminState): void {
  writeFileSync(fullstackStateFile(), JSON.stringify(state), { encoding: "utf8", mode: 0o600 });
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
