// API FICTÍCIA para os E2E com mocks (somente testes). Fala HTTP como a API real (mesmas rotas,
// cookies HttpOnly, CSRF, Problem do catálogo), para o web rodar o caminho REAL de integração
// (proxy → layout com GET /me no servidor → cliente do navegador) sem banco nem API.
// O fluxo completo contra a API de verdade está em e2e/fluxo-real.spec.ts (E2E_FULLSTACK=1).
//
// Sessões:
// - login com as contas fictícias abaixo (mesmas do mock da T-0002: TOTP `123456`);
// - cookie `perfil-<perfil>[-<sufixo>]` = sessão completa já aberta no perfil de demonstração
//   (admin, gerente, auditor, recepcao, aplicador) — é como os testes escolhem o perfil;
// - cookie `falha-<forbidden|internal|limite|suspensa>-<sufixo>` = GET /me responde 403 `access.forbidden`
//   (usuário sem unidade ativa acessível), 500 `internal_error`, 429 `auth.rate_limited` ou (contratos 0.37.0)
//   403 `auth.tenant_suspended` (a rede suspensa);
// - rede suspensa com a tela aberta (contratos 0.37.0): POST /api/v1/e2e/suspend-tenant (rota só deste servidor)
//   suspende a rede da sessão atual; daí em diante, toda rota com sessão responde 403 `auth.tenant_suspended` e
//   apaga o cookie, como a API real (que encerra as sessões da rede suspensa).
// Estado só em memória, por sessão (testes em paralelo não interferem entre si).
//
// Pacientes (C-07): as rotas de e2e/support/fake-patients-api.ts, com o mock src/mocks/patients
// por trás do HTTP e uma massa por sessão; exigem também o cabeçalho anti-CSRF no GET.
//
// Suprimentos e estoque (C-11): as rotas de e2e/support/fake-supplies-api.ts, com a API fictícia
// em memória src/mocks/supplies por trás do HTTP e uma massa por MUNDO (contexto do navegador, que
// vem no token de `useProfile`), compartilhada pelos perfis do mesmo teste.
//
// Vendas, caixa e configuração do financeiro (C-15a): as rotas de e2e/support/fake-commerce-api.ts,
// com a API fictícia em memória src/mocks/commerce por trás do HTTP, por MUNDO e no mesmo tenant
// fictício de suprimentos (a venda lê as vacinas do catálogo).
//
// Agenda (M07a, T-0028): as rotas de e2e/support/fake-appointments-api.ts, com o mock src/mocks/appointments por
// trás do HTTP, por MUNDO e no mesmo tenant fictício de suprimentos.
//
// Central de Vacinação (T-0105): as rotas de e2e/support/fake-vaccination-center-api.ts, com o mock
// src/mocks/vaccination-center por trás do HTTP e uma massa própria por MUNDO.
//
// Administração (C-04b): as rotas de e2e/support/fake-admin-api.ts, com uma massa fictícia por
// sessão (o mock src/mocks/admin/data.ts por trás do HTTP). Exigem sessão completa, como a API real.
//
// Rota só deste servidor (inspeção dos cabeçalhos que chegam à API): GET /api/v1/e2e/echo devolve
// o que chegou nesta requisição (caminho do navegador, pelo /api/* do web) e no último GET /me da
// mesma sessão (caminho do servidor, serverApi).
//
// Redefinição de senha por e-mail (ADR-0035, contratos 0.36.0): POST /auth/password/forgot responde 202 com a mensagem
// de sempre e, para as contas fictícias ativas, "envia" o link para a caixa de saída da API fictícia, que os testes
// leem em GET /api/v1/e2e/outbox (`{ items: [{ to, subject, link }] }`, do mais antigo). POST /auth/password/reset
// confere o token (30 min, uma vez; o pedido novo invalida o anterior), troca a senha da conta (o login seguinte usa a
// nova) e derruba as sessões dela. Use a conta `esqueci@example.test` nos testes da redefinição: a senha das outras
// contas é compartilhada pelos testes em paralelo. A marca pública diz `passwordResetByEmail: true`, menos num
// endereço `sem-email.*` (ex.: http://sem-email.localhost:<porta>/login), que simula o e-mail desligado.
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  IntercompanySettlementRequestSchema,
  problemCodeInfo,
  SessionContextSchema,
  type AuthStatus,
  type Problem,
  type ProblemCode,
  type SessionContext,
  UNIT_HEADER,
  NOTIFICATION_ROUTINE_CATALOG,
  NOTIFICATION_ROUTINES,
  PASSWORD_RESET_PATH,
  PASSWORD_RESET_REQUESTED_MESSAGE,
  PASSWORD_RESET_TOKEN_MINUTES,
} from "@sl/contracts";
import { apiCookieNames } from "../../src/lib/api/cookies";
import { ProblemError, problemFromCode } from "../../src/lib/api/problem";
import { officialRecordsWorlds } from "../../src/mocks/official-records/data";
import {
  getMatrixSession,
  MATRIX_SCENARIOS,
  seedMatrix,
  type MatrixScenario,
} from "../../src/mocks/official-records/matrix";
import { getMockSession, type MockProfile } from "../../src/mocks/session";
import { FAILURE_TOKEN_PREFIX, PROFILE_TOKEN_PREFIX } from "./env";
import { createFakeAdminApi } from "./fake-admin-api";
import { createFakeAppointmentsApi } from "./fake-appointments-api";
import { createFakeCommerceApi } from "./fake-commerce-api";
import { createFakeReportsApi } from "./fake-reports-api";
import {
  intercompanyBalance,
  intercompanyClosing,
  intercompanyClosings,
  intercompanyEntries,
  intercompanyPosition,
  intercompanyReversedClosing,
  intercompanySettings,
  settledIntercompany,
} from "../../src/mocks/intercompany/fixtures";
import { createAddressesMock } from "../../src/mocks/addresses/data";
import { createDashboardManagementMock } from "../../src/mocks/dashboard-management/data";
import { createFakePatientsApi } from "./fake-patients-api";
import { createFakeSuppliesApi } from "./fake-supplies-api";
import { createFakeVaccinationCenterApi } from "./fake-vaccination-center-api";

/** Mundo do token `perfil-<perfil>-<mundo>-<sufixo>` (env.ts `useProfile`); sem mundo, o próprio token. */
function worldOf(token: string): string {
  const world = token.startsWith(PROFILE_TOKEN_PREFIX)
    ? token.slice(PROFILE_TOKEN_PREFIX.length).split("-")[1]
    : undefined;
  if (world === undefined || !/^[0-9a-f]{32}$/.test(world)) return token;
  // Cada cenário da matriz tem a própria massa, mesmo no mesmo teste.
  const matrix = matrixOf(token);
  return matrix ? `${world}-${matrix}` : world;
}

/** (ADR-0075) `perfil-<perfil>-<mundo>-<cenário>-…`: a rede fictícia com uma matriz e uma filial, no cenário pedido. */
const matrixOf = (token: string): MatrixScenario | null =>
  (token.startsWith(PROFILE_TOKEN_PREFIX) &&
    MATRIX_SCENARIOS.find((s) => token.slice(PROFILE_TOKEN_PREFIX.length).split("-")[2] === s)) ||
  null;

const PROFILES: readonly MockProfile[] = [
  "admin",
  "gerente",
  "auditor",
  "recepcao",
  "aplicador",
  "financeiro",
  "caixa",
];
const TOTP = "123456";
const HOUR = 3_600_000;

interface Account {
  email: string;
  password: string;
  profile: MockProfile;
  enrolled: boolean;
  required: boolean;
  temporary: boolean;
  disabled: boolean;
}

const ACCOUNTS: readonly Account[] = [
  { email: "mfa@example.test", password: "AcessoDemo123!", profile: "admin", enrolled: true, required: true },
  { email: "novo@example.test", password: "Provisoria123!", profile: "admin", required: true, temporary: true },
  { email: "opcional@example.test", password: "AcessoDemo123!", profile: "recepcao" },
  { email: "desativado@example.test", password: "AcessoDemo123!", profile: "recepcao", disabled: true },
  // (ADR-0035) Só para os testes da redefinição de senha por e-mail (a senha muda durante o teste).
  { email: "esqueci@example.test", password: "AcessoDemo123!", profile: "recepcao" },
].map((a) => ({ enrolled: false, required: false, temporary: false, disabled: false, ...a }) as Account);

interface FakeSession {
  id: string;
  createdAt: string;
  account: Account | null;
  profile: MockProfile;
  step: AuthStatus;
  activeUnitId: string | null;
  enrolling: boolean;
  trusted: boolean;
  /** Presente só na rede fictícia da tela da matriz. */
  matrix: MatrixScenario | null;
}

class Fail extends Error {
  constructor(
    readonly code: ProblemCode,
    readonly clearSession = false,
  ) {
    super(code);
  }
}

const STEP_PROBLEM: Record<Exclude<AuthStatus, "authenticated">, ProblemCode> = {
  mfa_required: "auth.mfa_required",
  password_change_required: "auth.password_change_required",
  mfa_enrollment_required: "auth.mfa_enrollment_required",
};
const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const FAILURES: Record<string, ProblemCode> = {
  forbidden: "access.forbidden",
  internal: "internal_error",
  limite: "auth.rate_limited",
  suspensa: "auth.tenant_suspended",
};

/** Cabeçalhos que interessam aos testes de encaminhamento (IP, navegador e cookies). */
export interface EchoedHeaders {
  forwardedFor: string | null;
  realIp: string | null;
  forwarded: string | null;
  userAgent: string | null;
  cookieNames: string[];
}

function echoHeaders(req: IncomingMessage): EchoedHeaders {
  const one = (name: string) => {
    const value = req.headers[name];
    return Array.isArray(value) ? value.join(", ") : (value ?? null);
  };
  return {
    forwardedFor: one("x-forwarded-for"),
    realIp: one("x-real-ip"),
    forwarded: one("forwarded"),
    userAgent: one("user-agent"),
    cookieNames: (req.headers.cookie ?? "")
      .split(";")
      .map((part) => part.trim().split("=")[0]!)
      .filter(Boolean),
  };
}

export interface FakeApiOptions {
  port: number;
  /** Origem do web (verificação de Origin, como a API real). */
  appOrigin: string;
  /** Web em build de produção: cookies `__Host-` com `Secure`, como a API real. */
  production: boolean;
}

export function startFakeApi({ port, appOrigin, production }: FakeApiOptions): Promise<Server> {
  const names = apiCookieNames(production);
  const sessions = new Map<string, FakeSession>();
  /** Cabeçalhos do último GET /me de cada token de sessão. */
  const lastMe = new Map<string, EchoedHeaders>();
  /** (0.37.0) Sessões cuja rede foi suspensa (POST /api/v1/e2e/suspend-tenant). */
  const suspended = new Set<string>();
  const iso = (time = Date.now()) => new Date(time).toISOString();
  const cookieAttributes = `Path=/; HttpOnly; SameSite=Lax${production ? "; Secure" : ""}`;
  const admin = createFakeAdminApi((code) => {
    throw new Fail(code);
  });
  const supplies = createFakeSuppliesApi();
  const patients = createFakePatientsApi(supplies.tenantOf);
  const commerce = createFakeCommerceApi(supplies.tenantOf);
  // Relatórios (M12, T-0040): as rotas de e2e/support/fake-reports-api.ts, com o mock src/mocks/reports por mundo.
  const reports = createFakeReportsApi(supplies.tenantOf);
  const appointments = createFakeAppointmentsApi(supplies.tenantOf);
  const vaccinationCenter = createFakeVaccinationCenterApi();
  /** (ADR-0035) Senhas trocadas pela redefinição por e-mail, por conta fictícia. */
  const passwords = new Map<string, string>();
  /** (ADR-0035) Links da redefinição: o token → a conta, o prazo e se já foi usado ou substituído. */
  const resetLinks = new Map<string, { email: string; expiresAt: number; closed: boolean }>();
  /** (ADR-0035) Caixa de saída simulada (GET /api/v1/e2e/outbox). */
  const outbox: { to: string; subject: string; link: string }[] = [];
  const passwordOf = (account: Account) => passwords.get(account.email) ?? account.password;

  function nextStep(account: Account, verified: boolean): AuthStatus {
    if (account.enrolled && !verified) return "mfa_required";
    if (account.temporary) return "password_change_required";
    if (account.required && !account.enrolled) return "mfa_enrollment_required";
    return "authenticated";
  }

  /** (T-0101) O acerto entre CNPJs de cada sessão: o pagamento muda o fechamento e a posição. */
  const intercompanyStates = new Map<string, ReturnType<typeof settledIntercompany>>();

  function newSession(token: string, profile: MockProfile, account: Account | null): FakeSession {
    const session: FakeSession = {
      id: randomUUID(),
      createdAt: iso(),
      account,
      profile,
      step: account ? nextStep(account, false) : "authenticated",
      activeUnitId: null,
      enrolling: false,
      trusted: false,
      matrix: matrixOf(token),
    };
    const { matrix } = session;
    if (matrix) officialRecordsWorlds.set(supplies.tenantOf(worldOf(token)), () => seedMatrix(matrix));
    sessions.set(token, session);
    return session;
  }

  function current(req: IncomingMessage): { token: string; session: FakeSession } | null {
    const token = readCookie(req, names.session);
    if (!token) return null;
    let session = sessions.get(token);
    if (!session && token.startsWith(PROFILE_TOKEN_PREFIX)) {
      const profile = token.slice(PROFILE_TOKEN_PREFIX.length).split("-")[0] as MockProfile;
      if (PROFILES.includes(profile)) session = newSession(token, profile, null);
    }
    return session ? { token, session } : null;
  }

  function requireStep(req: IncomingMessage, ...allowed: AuthStatus[]): { token: string; session: FakeSession } {
    const found = current(req);
    // Como a API real: o token desconhecido é recusado sem mandar apagar o cookie (pode ser o de antes de uma troca).
    if (!found) throw new Fail("auth.unauthenticated");
    if (suspended.has(found.token)) throw new Fail("auth.tenant_suspended", true);
    const { step } = found.session;
    if (!allowed.includes(step)) throw new Fail(step === "authenticated" ? "access.forbidden" : STEP_PROBLEM[step]);
    return found;
  }

  function context(session: FakeSession): SessionContext {
    const base = (session.matrix ? getMatrixSession : getMockSession)(session.profile);
    const account = session.account;
    return SessionContextSchema.parse({
      ...base,
      // (M15, T-0059) O aviso de demonstração vem da API: no build de produção, a API fictícia responde como uma rede
      // de dados reais; fora dele, como a de demonstração.
      demonstration: !production,
      activeUnitId: session.activeUnitId ?? base.activeUnitId,
      user: account
        ? {
            ...base.user,
            email: account.email,
            mfaEnrolled: account.enrolled,
            mfaRequired: account.required,
            mustChangePassword: false,
          }
        : base.user,
    });
  }

  function advance(session: FakeSession, verified: boolean) {
    session.step = nextStep(session.account!, verified);
    return { status: session.step };
  }

  async function route(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    path: string,
    search: URLSearchParams,
    body: unknown,
  ) {
    const input = (body ?? {}) as Record<string, unknown>;
    const json = (value: unknown, status = 200) => send(res, status, value);
    const noContent = () => send(res, 204);

    if (method === "GET" && path === "/api/v1/health")
      return json({ status: "ok", service: "sl-api", version: "e2e-fake", time: iso(), checks: { database: "up" } });

    if (method === "POST" && path === "/api/v1/auth/login") {
      const email = String(input.email ?? "")
        .trim()
        .toLowerCase();
      const fixture = ACCOUNTS.find((a) => a.email === email);
      if (!fixture || passwordOf(fixture) !== input.password) throw new Fail("auth.invalid_credentials");
      if (fixture.disabled) throw new Fail("auth.account_disabled");
      const token = randomBytes(24).toString("base64url");
      const session = newSession(token, fixture.profile, { ...fixture, password: passwordOf(fixture) });
      res.setHeader("set-cookie", `${names.session}=${token}; ${cookieAttributes}`);
      return json({ status: session.step });
    }
    if (method === "POST" && path === "/api/v1/auth/logout") {
      const found = current(req);
      if (found) sessions.delete(found.token);
      res.setHeader("set-cookie", `${names.session}=; ${cookieAttributes}; Max-Age=0`);
      return noContent();
    }
    if (method === "POST" && path === "/api/v1/auth/mfa/verify") {
      const { session } = requireStep(req, "mfa_required");
      const ok = input.code === TOTP || input.recoveryCode === "ABCDE-12345";
      if (!ok) throw new Fail("auth.mfa_invalid");
      session.trusted = input.rememberDevice !== false;
      return json(advance(session, true));
    }
    if (method === "POST" && path === "/api/v1/auth/password/change-required") {
      const { session } = requireStep(req, "password_change_required");
      const password = String(input.newPassword ?? "");
      if (password.toLowerCase() === "senha12345678") throw new Fail("auth.password_too_common");
      if (password === session.account!.password) throw new Fail("auth.password_reused");
      Object.assign(session.account!, { password, temporary: false });
      return json(advance(session, true));
    }
    if (method === "POST" && path === "/api/v1/auth/mfa/enroll") {
      const { session } = requireStep(req, "mfa_enrollment_required", "authenticated");
      if (session.account?.enrolled ?? true) throw new Fail("auth.mfa_already_enrolled");
      // Como a API real (contratos 0.2.2): numa sessão completa, o cadastro exige a senha atual.
      if (session.step === "authenticated") {
        if (input.currentPassword === undefined) throw new Fail("auth.password_confirmation_required");
        if (input.currentPassword !== session.account!.password) throw new Fail("auth.current_password_invalid");
      }
      session.enrolling = true;
      return json({
        secret: "JBSWY3DPEHPK3PXP",
        otpauthUri: "otpauth://totp/SaudeLivre:demo?secret=JBSWY3DPEHPK3PXP&issuer=SaudeLivre",
      });
    }
    if (method === "POST" && path === "/api/v1/auth/mfa/enroll/confirm") {
      const { session } = requireStep(req, "mfa_enrollment_required", "authenticated");
      if (session.account?.enrolled ?? true) throw new Fail("auth.mfa_already_enrolled");
      if (!session.enrolling || input.code !== TOTP) throw new Fail("auth.mfa_invalid");
      session.account!.enrolled = true;
      session.trusted = input.rememberDevice !== false;
      const recoveryCodes = Array.from({ length: 10 }, (_, i) => `DEMO${i}-12345`);
      return json({ ...advance(session, true), recoveryCodes });
    }

    // (ADR-0035) Redefinição de senha por e-mail: sempre 202 com a mesma mensagem; só as contas ativas "recebem".
    if (method === "POST" && path === "/api/v1/auth/password/forgot") {
      const email = String(input.email ?? "")
        .trim()
        .toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Fail("validation_failed");
      const fixture = ACCOUNTS.find((a) => a.email === email && !a.disabled);
      if (fixture) {
        for (const link of resetLinks.values()) if (link.email === email) link.closed = true;
        const token = randomBytes(32).toString("base64url");
        resetLinks.set(token, { email, expiresAt: Date.now() + PASSWORD_RESET_TOKEN_MINUTES * 60_000, closed: false });
        outbox.push({
          to: email,
          subject: "Redefinição de senha — Rede de Demonstração",
          link: `${appOrigin}${PASSWORD_RESET_PATH}#token=${token}`,
        });
      }
      return json({ message: PASSWORD_RESET_REQUESTED_MESSAGE }, 202);
    }
    if (method === "POST" && path === "/api/v1/auth/password/reset") {
      const token = String(input.token ?? "");
      const password = String(input.newPassword ?? "");
      if (token === "" || password.length < 12) throw new Fail("validation_failed");
      const link = resetLinks.get(token);
      const fixture = link && ACCOUNTS.find((a) => a.email === link.email && !a.disabled);
      if (!link || !fixture || link.closed || link.expiresAt <= Date.now())
        throw new Fail("auth.password_reset_invalid");
      if (password.toLowerCase() === "senha12345678") throw new Fail("auth.password_too_common");
      if (password === passwordOf(fixture)) throw new Fail("auth.password_reused");
      link.closed = true;
      passwords.set(fixture.email, password);
      // Como a API real: todas as sessões da conta caem; nenhuma sessão nova é aberta.
      for (const [key, session] of sessions) if (session.account?.email === fixture.email) sessions.delete(key);
      outbox.push({ to: fixture.email, subject: "Sua senha foi alterada — Rede de Demonstração", link: "" });
      return noContent();
    }
    if (method === "GET" && path === "/api/v1/e2e/outbox") return json({ items: outbox });

    if (method === "GET" && path === "/api/v1/e2e/echo") {
      const token = readCookie(req, names.session);
      return json({ request: echoHeaders(req), lastMe: (token && lastMe.get(token)) ?? null });
    }

    // M14 (ADR-0025): a central de avisos da API fictícia não tem alertas; as rotinas vêm com o padrão do catálogo.
    if (method === "GET" && path === "/api/v1/notifications") return json({ items: [], unseen: 0 });
    if (method === "POST" && path === "/api/v1/notifications/seen") return json({ marked: 0 });
    if (method === "GET" && path === "/api/v1/notification-settings")
      return json({
        items: NOTIFICATION_ROUTINES.map((routine) => ({
          routine,
          enabled: NOTIFICATION_ROUTINE_CATALOG[routine].enabledByDefault,
          days: NOTIFICATION_ROUTINE_CATALOG[routine].days?.default ?? null,
          updatedAt: null,
        })),
      });

    // A marca do endereço (login, Server Component): sem rede cadastrada para o domínio, a marca do produto. (ADR-0035)
    // A redefinição por e-mail ligada, menos num endereço `sem-email.*` (o e-mail desligado no servidor).
    if (method === "GET" && path === "/api/v1/public/brand")
      return json({
        tenant: null,
        demonstration: !production,
        passwordResetByEmail: !(search.get("host") ?? "").startsWith("sem-email."),
      });

    if (method === "POST" && path === "/api/v1/e2e/suspend-tenant") {
      suspended.add(requireStep(req, "authenticated").token);
      return noContent();
    }
    if (method === "GET" && path === "/api/v1/me") {
      const token = readCookie(req, names.session);
      if (token) lastMe.set(token, echoHeaders(req));
      if (token?.startsWith(FAILURE_TOKEN_PREFIX)) {
        const failure = FAILURES[token.slice(FAILURE_TOKEN_PREFIX.length).split("-")[0]!];
        if (failure) {
          if (failure === "auth.rate_limited") res.setHeader("retry-after", "30");
          throw new Fail(failure);
        }
      }
      return json(context(requireStep(req, "authenticated").session));
    }
    if (method === "PUT" && path === "/api/v1/me/active-unit") {
      const { session } = requireStep(req, "authenticated");
      const unitId = String(input.unitId ?? "");
      if (!context(session).units.some((u) => u.id === unitId)) throw new Fail("access.unit_not_allowed");
      session.activeUnitId = unitId;
      return json(context(session));
    }
    if (method === "PUT" && path === "/api/v1/me/password") {
      const { session } = requireStep(req, "authenticated");
      const currentPassword = session.account?.password ?? "AcessoDemo123!";
      if (input.currentPassword !== currentPassword) throw new Fail("auth.current_password_invalid");
      if (session.account) session.account.password = String(input.newPassword ?? "");
      return noContent();
    }
    if (method === "GET" && path === "/api/v1/me/sessions") {
      const { session } = requireStep(req, "authenticated");
      const item = { createdAt: session.createdAt, lastSeenAt: iso(), expiresAt: iso(Date.now() + 12 * HOUR) };
      return json({
        items: [
          {
            ...item,
            id: session.id,
            current: true,
            pendingStep: null,
            ipHint: "192.0.x.x",
            userAgent: "Chrome · computador atual",
          },
          {
            ...item,
            id: "50000000-0000-4000-8000-000000000002",
            current: false,
            pendingStep: null,
            ipHint: "198.51.x.x",
            userAgent: "Firefox · computador de demonstração",
          },
        ],
      });
    }
    if (method === "GET" && path === "/api/v1/me/trusted-devices") {
      const { session } = requireStep(req, "authenticated");
      const device = {
        id: session.id,
        current: true,
        createdAt: session.createdAt,
        lastUsedAt: iso(),
        expiresAt: iso(Date.now() + 4 * HOUR),
        userAgent: "Chrome · computador atual",
      };
      return json({ items: session.trusted ? [device] : [] });
    }
    const revoke = /^\/api\/v1\/me\/(sessions|trusted-devices)(?:\/([0-9a-f-]{36}))?$/.exec(path);
    if (method === "DELETE" && revoke) {
      const { token, session } = requireStep(req, "authenticated");
      if (revoke[1] === "sessions" && revoke[2] === session.id) {
        sessions.delete(token);
        res.setHeader("set-cookie", `${names.session}=; ${cookieAttributes}; Max-Age=0`);
      }
      if (revoke[1] === "trusted-devices" && (!revoke[2] || revoke[2] === session.id)) session.trusted = false;
      return noContent();
    }
    // (ADR-0039) A consulta do CEP dos cadastros de paciente e de unidade: a API fictícia `src/mocks/addresses/data`
    // (as regras do provedor simulado da API). Como a API real, o `X-Unit-Id` precisa ser uma unidade da sessão.
    if (method === "POST" && path === "/api/v1/addresses/cep-lookup") {
      const { session } = requireStep(req, "authenticated");
      const scoped = context(session);
      const unitHeader = header(req, UNIT_HEADER)?.toLowerCase();
      if (unitHeader && !scoped.units.some((u) => u.id === unitHeader))
        throw new ProblemError(problemFromCode("access.unit_not_allowed"));
      return json(await createAddressesMock(scoped).lookupCep(String(input.cep ?? "")));
    }
    if (vaccinationCenter.matches(path)) {
      const { token, session } = requireStep(req, "authenticated");
      const result = await vaccinationCenter.handle(worldOf(token), context(session), {
        method,
        path,
        search,
        body,
        unitHeader: header(req, UNIT_HEADER),
        idempotencyKey: header(req, "idempotency-key"),
        csrfHeader: header(req, CSRF_HEADER),
      });
      if (result) return send(res, result.status, result.body);
    }
    if (patients.matches(path)) {
      const { token, session } = requireStep(req, "authenticated");
      const result = await patients.handle(worldOf(token), context(session), {
        method,
        path,
        body,
        unitHeader: header(req, UNIT_HEADER),
        idempotencyKey: header(req, "idempotency-key"),
        csrfHeader: header(req, CSRF_HEADER),
        search,
      });
      if (result) return send(res, result.status, result.body);
    }
    if (supplies.matches(path)) {
      const { token, session } = requireStep(req, "authenticated");
      const result = await supplies.handle(worldOf(token), context(session), {
        method,
        path,
        search,
        body,
        unitHeader: header(req, UNIT_HEADER),
        idempotencyKey: header(req, "idempotency-key"),
        csrfHeader: header(req, CSRF_HEADER),
      });
      // (ADR-0045 etapa 4) O download do arquivo sanitário: os bytes, como anexo.
      if (result && "contentType" in result) {
        res.statusCode = result.status;
        res.setHeader("cache-control", "no-store");
        res.setHeader("content-type", result.contentType);
        for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
        return void res.end(result.body);
      }
      if (result) return send(res, result.status, result.body);
    }
    if (commerce.matches(path)) {
      const { token, session } = requireStep(req, "authenticated");
      const result = await commerce.handle(worldOf(token), context(session), {
        method,
        path,
        search,
        body,
        unitHeader: header(req, UNIT_HEADER),
        idempotencyKey: header(req, "idempotency-key"),
      });
      // (ADR-0067) O PDF do contrato: os bytes, como a API real.
      if (result?.body instanceof Blob) {
        res.statusCode = result.status;
        res.setHeader("cache-control", "no-store");
        res.setHeader("content-type", result.body.type);
        res.setHeader("x-content-type-options", "nosniff");
        return void res.end(new Uint8Array(await result.body.arrayBuffer()));
      }
      if (result) return send(res, result.status, result.body);
    }
    // (T-0053) O painel gerencial: o mock das telas (`src/mocks/dashboard-management`), o mesmo dos testes de componente.
    // Como a API real, o `X-Unit-Id` precisa ser uma unidade da sessão e vira a unidade da requisição.
    if (method === "GET" && /^\/api\/v1\/dashboard\/management(\/breakdown)?$/.test(path)) {
      const { session } = requireStep(req, "authenticated");
      let scoped = context(session);
      const unitHeader = header(req, UNIT_HEADER);
      if (unitHeader !== null) {
        const unit = unitHeader.toLowerCase();
        if (!scoped.units.some((u) => u.id === unit))
          throw new ProblemError(problemFromCode("access.unit_not_allowed"));
        scoped = { ...scoped, activeUnitId: unit };
      }
      const mock = createDashboardManagementMock(scoped);
      const query = Object.fromEntries(search) as never;
      return json(path.endsWith("/breakdown") ? await mock.breakdown(query) : await mock.management(query));
    }
    // (T-0056) O acerto entre CNPJs, só as leituras: as massas das telas (`src/mocks/intercompany/fixtures.ts`). As
    // configurações do Financeiro mostram o cartão da chave da rede e da taxa.
    if (method === "GET" && path.startsWith("/api/v1/finance/intercompany/")) {
      requireStep(req, "authenticated");
      const rest = path.slice("/api/v1/finance/intercompany/".length);
      const reads: Record<string, unknown> = {
        settings: intercompanySettings,
        entries: intercompanyEntries,
        balances: intercompanyBalance,
        closings: intercompanyClosings,
      };
      if (reads[rest]) return json(reads[rest]);
      const { token } = requireStep(req, "authenticated");
      const state = intercompanyStates.get(token) ?? { closing: intercompanyClosing, position: intercompanyPosition };
      if (rest === "position") return json(state.position);
      const closing = [state.closing, intercompanyReversedClosing].find((c) => rest === `closings/${c.id}`);
      if (closing) return json(closing);
    }
    // (T-0101) O pagamento do acerto: os dois lados juntos, na massa de cada sessão.
    if (method === "POST" && path === `/api/v1/finance/intercompany/closings/${intercompanyClosing.id}/settlements`) {
      const { token } = requireStep(req, "authenticated");
      const state = intercompanyStates.get(token) ?? { closing: intercompanyClosing, position: intercompanyPosition };
      const { amount } = IntercompanySettlementRequestSchema.parse(await readJson(req));
      const next = settledIntercompany(state.closing, state.position, amount);
      intercompanyStates.set(token, next);
      return json(next.closing);
    }
    // (T-0058) A agenda no calendário: o mês só com as contagens (sem agendamentos inventados) e os links .ics, vazios.
    // Antes das rotas da agenda, que leriam "calendar" como o id de um agendamento.
    if (method === "GET" && path === "/api/v1/appointments/calendar") {
      const { session } = requireStep(req, "authenticated");
      const scoped = context(session);
      const unit = scoped.units.find((u) => u.id === (search.get("unitId") ?? scoped.activeUnitId));
      if (!unit) throw new ProblemError(problemFromCode("access.unit_not_allowed"));
      return json({ unitId: unit.id, timezone: unit.timezone, days: [] });
    }
    if (method === "GET" && (path === "/api/v1/calendar-feeds" || path === "/api/v1/calendar-feeds/network")) {
      requireStep(req, "authenticated");
      return json({ items: [] });
    }
    if (reports.matches(path)) {
      const { token, session } = requireStep(req, "authenticated");
      const result = await reports.handle(worldOf(token), context(session), {
        method,
        path,
        search,
        unitHeader: header(req, UNIT_HEADER),
      });
      if (result?.contentType) {
        res.statusCode = result.status;
        res.setHeader("cache-control", "no-store");
        res.setHeader("content-type", result.contentType);
        for (const [name, value] of Object.entries(result.headers ?? {})) res.setHeader(name, value);
        return void res.end(String(result.body));
      }
      if (result) return send(res, result.status, result.body);
    }
    if (appointments.matches(path)) {
      const { token, session } = requireStep(req, "authenticated");
      const result = await appointments.handle(worldOf(token), context(session), {
        method,
        path,
        search,
        body,
        unitHeader: header(req, UNIT_HEADER),
        idempotencyKey: header(req, "idempotency-key"),
      });
      if (result) return send(res, result.status, result.body);
    }
    if (admin.matches(path)) {
      const { token, session } = requireStep(req, "authenticated");
      const result = await admin.handle(token, context(session), {
        method,
        path,
        search,
        body,
        unitHeader: header(req, UNIT_HEADER),
        idempotencyKey: header(req, "idempotency-key"),
      });
      if (result) return send(res, result.status, result.body);
    }
    throw new Fail("resource.not_found");
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const method = (req.method ?? "GET").toUpperCase();
    const url = new URL(req.url ?? "/", "http://fake-api");
    const path = url.pathname;
    try {
      if (UNSAFE.has(method)) {
        // Mesma regra da API real (CsrfGuard): cabeçalho obrigatório e Origin do app.
        const origin = req.headers.origin;
        if (req.headers[CSRF_HEADER] !== CSRF_HEADER_VALUE || (origin !== undefined && origin !== appOrigin))
          throw new Fail("auth.csrf_failed");
      }
      const body = !UNSAFE.has(method)
        ? undefined
        : RAW_BODY_PATHS.has(path) || CATALOG_IMAGE_PATH.test(path)
          ? await readRaw(req)
          : IBPT_IMPORT_PATH.test(path) || path === CONTRACT_FILE_PATH || BOLETO_FILE_PATH.test(path)
            ? await readNamedFile(req)
            : await readJson(req);
      await route(req, res, method, path, url.searchParams, body);
    } catch (error) {
      // Regras do mock da administração: o Problem completo (com errors[] por campo).
      if (error instanceof ProblemError) return problem(res, error.problem);
      const code = error instanceof Fail ? error.code : "internal_error";
      if (error instanceof Fail && error.clearSession)
        res.setHeader("set-cookie", `${names.session}=; ${cookieAttributes}; Max-Age=0`);
      const info = problemCodeInfo(code);
      problem(res, { type: "about:blank", title: info.message, status: info.status, code });
    }
  }

  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => void handle(req, res));
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

function problem(res: ServerResponse, body: Problem) {
  send(res, body.status, body, "application/problem+json");
}

function header(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

function readCookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=") || null;
  }
  return null;
}

/** (ADR-0037, etapa 2) Rotas cujo corpo é o próprio arquivo (como o `express.raw` da API real). */
const RAW_BODY_PATHS = new Set([
  "/api/v1/stock/receipts/read-document",
  // (ADR-0045 etapa 4) O arquivo do descarte, da avaliação técnica ou da ocorrência do equipamento.
  "/api/v1/stock/attachments",
  // (ADR-0054) O XML da NF-e.
  "/api/v1/fiscal/nfe-documents",
  // (ADR-0059) O extrato do banco em OFX.
  "/api/v1/finance/bank-reconciliation/statements",
]);

/** (ADR-0060) A foto da apresentação. */
const CATALOG_IMAGE_PATH = /\/catalog\/products\/[^/]+\/image$/;

/** (ADR-0049 etapa 2) A tabela CSV do IBPT: o corpo é o arquivo, e o nome dele vem no cabeçalho. */
const IBPT_IMPORT_PATH = /\/fiscal\/settings\/[^/]+\/ibpt\/import$/;

/** (ADR-0067) O contrato em PDF: o corpo é o arquivo, com o nome no cabeçalho. */
const CONTRACT_FILE_PATH = "/api/v1/company-contract-imports/files";
/** (ADR-0071) O boleto na conferência: o corpo é o arquivo, com o nome no cabeçalho. */
const BOLETO_FILE_PATH = /\/finance\/boleto-drafts\/[^/]+\/files$/;

async function readNamedFile(req: IncomingMessage): Promise<File> {
  const { bytes, type } = await readRaw(req);
  return new File([bytes], decodeURIComponent(header(req, "x-file-name") ?? ""), { type });
}

async function readRaw(req: IncomingMessage): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: string }> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const all = Buffer.concat(chunks);
  const bytes = new Uint8Array(new ArrayBuffer(all.length));
  bytes.set(all);
  return { bytes, type: (header(req, "content-type") ?? "").split(";", 1)[0]!.trim().toLowerCase() };
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new Fail("validation_failed");
  }
}

function send(res: ServerResponse, status: number, body?: unknown, contentType = "application/json") {
  res.statusCode = status;
  res.setHeader("cache-control", "no-store");
  if (body === undefined) return void res.end();
  res.setHeader("content-type", contentType);
  res.end(JSON.stringify(body));
}
