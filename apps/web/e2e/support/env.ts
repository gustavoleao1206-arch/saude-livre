// Configuração dos E2E compartilhada pelo playwright.config.ts, pelo setup e pelos testes.
//
// Dois modos (ver README, seção "Testes E2E"):
// - padrão (com mocks): o web fala com a API FICTÍCIA de e2e/support/fake-api.ts, iniciada pelo
//   globalSetup; roda todos os specs, menos o fluxo-real;
// - E2E_FULLSTACK=1: o web fala com a API REAL (API_INTERNAL_URL, já no ar e semeada com o
//   `admin:bootstrap --demo`); roda só o e2e/fluxo-real.spec.ts.
import { randomUUID } from "node:crypto";
import type { BrowserContext, Cookie } from "@playwright/test";
import { apiCookieNames } from "../../src/lib/api/cookies";
import type { MockProfile } from "../../src/mocks/session";

/** Prefixo dos tokens de sessão por perfil reconhecidos pela API fictícia. */
export const PROFILE_TOKEN_PREFIX = "perfil-";

/** Porta do web (WEB_PORT permite rodar várias worktrees sem colisão). */
export const WEB_PORT = Number(process.env.WEB_PORT ?? 3100);
export const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;
/** No CI os E2E testam o build de produção (CSP real, cookies `__Host-`). */
export const PRODUCTION_BUILD = Boolean(process.env.CI);
export const FULLSTACK = process.env.E2E_FULLSTACK === "1";
/** Porta da API fictícia (modo com mocks). */
export const FAKE_API_PORT = Number(process.env.E2E_FAKE_API_PORT ?? WEB_PORT + 1000);
/** API que o web usa: a real (fullstack) ou a fictícia. */
export const API_URL = FULLSTACK
  ? (process.env.API_INTERNAL_URL ?? "http://127.0.0.1:3333")
  : `http://127.0.0.1:${FAKE_API_PORT}`;

/** Cookie de sessão da API fictícia já aberta no perfil de demonstração (só no modo com mocks). */
export function profileCookie(profile: MockProfile, suffix = ""): Cookie {
  return {
    name: apiCookieNames(PRODUCTION_BUILD).session,
    value: `${PROFILE_TOKEN_PREFIX}${profile}${suffix ? `-${suffix}` : ""}`,
    domain: "localhost",
    path: "/",
    expires: -1,
    httpOnly: true,
    secure: PRODUCTION_BUILD,
    sameSite: "Lax",
  };
}

/** Troca a sessão do contexto por uma nova, só deste teste, no perfil de demonstração. */
export async function useProfile(context: BrowserContext, profile: MockProfile): Promise<void> {
  await context.clearCookies();
  await context.addCookies([profileCookie(profile, randomUUID())]);
}
