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
import type { MatrixScenario } from "../../src/mocks/official-records/matrix";
import type { MockProfile } from "../../src/mocks/session";

/** Prefixo dos tokens de sessão por perfil reconhecidos pela API fictícia. */
export const PROFILE_TOKEN_PREFIX = "perfil-";
/** Prefixo dos tokens cujo GET /me falha na API fictícia (`falha-<forbidden|internal|limite|suspensa>`). */
export const FAILURE_TOKEN_PREFIX = "falha-";
export type MeFailure = "forbidden" | "internal" | "limite" | "suspensa";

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
/**
 * Proxies confiáveis na frente do web (WEB_TRUSTED_PROXY_HOPS). No modo fullstack o teste faz o
 * papel do proxy de borda: cada navegador manda o X-Forwarded-For que a borda gravaria (o IP do
 * cliente no fim), e a API real roda com TRUST_PROXY=loopback (confia só no salto do web). Assim dá para
 * ver o IP de cada navegador chegar à API (ipHint em "Sessões ativas"). Com mocks: acesso direto.
 */
export const TRUSTED_PROXY_HOPS = FULLSTACK ? "1" : "0";

/** Cookie de sessão (nome do modo atual: `__Host-` no build de produção) com o valor informado. */
export function sessionCookie(value: string): Cookie {
  return {
    name: apiCookieNames(PRODUCTION_BUILD).session,
    value,
    domain: "localhost",
    path: "/",
    expires: -1,
    httpOnly: true,
    secure: PRODUCTION_BUILD,
    sameSite: "Lax",
  };
}

/** Cookie de sessão da API fictícia já aberta no perfil de demonstração (só no modo com mocks). */
export function profileCookie(profile: MockProfile, suffix = ""): Cookie {
  return sessionCookie(`${PROFILE_TOKEN_PREFIX}${profile}${suffix ? `-${suffix}` : ""}`);
}

/**
 * Põe `cookie` como a sessão do contexto NUMA SÓ operação e depois tira os outros cookies.
 *
 * Não use `clearCookies()` seguido de `addCookies()`: entre as duas chamadas o contexto fica sem cookie de sessão. A
 * página que continua aberta segue lendo (ex.: a leitura encadeada que sai logo depois do aviso de sucesso), e uma
 * leitura que sai nesse intervalo vai sem cookie e recebe 401 (CI 49592020402, 15/12/2026: o trace mostra o GET
 * /cash/options sem cookie entre o clearCookies e o addCookies). Desde 22/12/2026 essa recusa não apaga mais o cookie
 * nem leva direto ao login (o web refaz a leitura com o cookie atual), mas o intervalo sem sessão continua errado.
 *
 * `addCookies` com o mesmo nome, domínio e caminho SUBSTITUI o cookie anterior: a página aberta sempre manda uma sessão
 * válida (a antiga ou a nova; a API fictícia continua aceitando a antiga) e nunca recebe 401 por falta de cookie.
 */
async function replaceSession(context: BrowserContext, cookie: Cookie): Promise<void> {
  await context.addCookies([cookie]);
  for (const { name } of await context.cookies()) if (name !== cookie.name) await context.clearCookies({ name });
  // Confere a sessão nova antes de o teste navegar: um cookie com outra chave (domínio ou caminho diferente) não
  // substituiria o anterior, e o navegador mandaria os dois.
  const sessions = (await context.cookies()).filter(({ name }) => name === cookie.name);
  if (sessions.length !== 1 || sessions[0]?.value !== cookie.value)
    throw new Error(
      `A troca de sessão do E2E não substituiu o cookie ${cookie.name} (${sessions.length} no contexto).`,
    );
}

/** Sessão da API fictícia cujo GET /me falha (só no modo com mocks). */
export async function useFailingSession(context: BrowserContext, failure: MeFailure): Promise<void> {
  await replaceSession(context, sessionCookie(`${FAILURE_TOKEN_PREFIX}${failure}-${randomUUID()}`));
}

/**
 * Mundo de cada contexto do navegador: a API fictícia de suprimentos e estoque guarda UMA massa por
 * mundo, compartilhada pelos perfis do mesmo teste (o Aplicador registra, o Gerente aprova).
 * Contextos diferentes (testes em paralelo) não se misturam.
 */
const worlds = new WeakMap<BrowserContext, string>();
function worldOf(context: BrowserContext): string {
  let world = worlds.get(context);
  if (!world) worlds.set(context, (world = randomUUID().replaceAll("-", "")));
  return world;
}

/**
 * Troca a sessão do contexto por uma nova, só deste teste, no perfil de demonstração. Pode ser chamada com a página
 * aberta e leituras no ar (ver `replaceSession`); a tela aberta continua a do perfil anterior até a próxima navegação.
 */
export async function useProfile(context: BrowserContext, profile: MockProfile): Promise<void> {
  await replaceSession(context, profileCookie(profile, `${worldOf(context)}-${randomUUID()}`));
}

/** (ADR-0075) O mesmo, na rede fictícia com uma matriz e uma filial, no cenário pedido do Envio ao DATASUS. */
export async function signInMatrix(
  context: BrowserContext,
  profile: MockProfile,
  scenario: MatrixScenario,
): Promise<void> {
  await replaceSession(context, profileCookie(profile, `${worldOf(context)}-${scenario}-${randomUUID()}`));
}
