import {
  AuthStatusResponseSchema,
  LoginRequestSchema,
  MfaVerifyRequestSchema,
  MfaEnrollRequestSchema,
  MfaEnrollResponseSchema,
  MfaEnrollConfirmRequestSchema,
  MfaEnrollConfirmResponseSchema,
  RequiredPasswordChangeRequestSchema,
  ChangePasswordRequestSchema,
  SessionListSchema,
  TrustedDeviceListSchema,
  SessionContextSchema,
  type AuthStatus,
  type LoginRequest,
  type MfaVerifyRequest,
  type MfaEnrollConfirmRequest,
  type MfaEnrollRequest,
  type RequiredPasswordChangeRequest,
  type ChangePasswordRequest,
  type SessionList,
  type TrustedDeviceList,
  type ProblemCode,
} from "@sl/contracts";
import { ZodError } from "zod";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { getMockSession } from "@/mocks/session";

type Account = {
  name: string;
  roleLabel: string;
  email: string;
  password: string;
  enrolled: boolean;
  required: boolean;
  temporary: boolean;
  disabled?: boolean;
  recovery: Set<string>;
  sessions: SessionList;
  devices: TrustedDeviceList;
};
const currentId = "50000000-0000-4000-8000-000000000001";
const otherId = "50000000-0000-4000-8000-000000000002";
const hour = 3_600_000;
const iso = (time = Date.now()) => new Date(time).toISOString();
function fixtures() {
  const sessions = SessionListSchema.parse({
    items: [true, false].map((current) => ({
      id: current ? currentId : otherId,
      current,
      createdAt: iso(),
      lastSeenAt: iso(),
      expiresAt: iso(Date.now() + 12 * hour),
      pendingStep: null,
      ipHint: current ? "192.0.x.x" : "198.51.x.x",
      userAgent: current ? "Chrome · computador atual" : "Firefox · computador de demonstração",
    })),
  });
  const devices = TrustedDeviceListSchema.parse({
    items: [
      {
        id: otherId,
        current: false,
        createdAt: iso(),
        lastUsedAt: iso(),
        expiresAt: iso(Date.now() + 4 * hour),
        userAgent: "Firefox · computador de demonstração",
      },
    ],
  });
  return { sessions, devices };
}
function accounts() {
  return new Map<string, Account>(
    [
      ["mfa@example.test", true, true, false, false],
      ["novo@example.test", false, true, true, false],
      ["opcional@example.test", false, false, false, false],
      ["desativado@example.test", false, false, false, true],
    ].map(([email, enrolled, required, temporary, disabled]) => [
      String(email),
      {
        email: String(email),
        name: "Marina Exemplo",
        roleLabel: required ? "Administradora" : "Recepção",
        password: temporary ? "Provisoria123!" : "AcessoDemo123!",
        enrolled: Boolean(enrolled),
        required: Boolean(required),
        temporary: Boolean(temporary),
        disabled: Boolean(disabled),
        recovery: new Set(["ABCDE-12345"]),
        ...fixtures(),
      },
    ]),
  );
}
let users = accounts();
let active: Account | null = null;
let step: AuthStatus | null = null;
let enrollmentStarted = false;
let failures = new Map<string, { count: number; until: number }>();
export function resetAuthMock() {
  users = accounts();
  active = null;
  step = null;
  enrollmentStarted = false;
  failures = new Map();
}
export const mockLatency = () => new Promise<void>((resolve) => setTimeout(resolve, 250));
function fail(code: ProblemCode, retryAfterSeconds?: number): never {
  throw new ProblemError(problemFromCode(code, retryAfterSeconds === undefined ? {} : { retryAfterSeconds }));
}
function account() {
  if (!active) fail("auth.unauthenticated");
  return active;
}
function requireStep(expected: AuthStatus) {
  const user = account();
  if (step !== expected) fail("auth.unauthenticated");
  return user;
}
function status(user: Account, verified = false) {
  step =
    user.enrolled && !verified
      ? "mfa_required"
      : user.temporary
        ? "password_change_required"
        : user.required && !user.enrolled
          ? "mfa_enrollment_required"
          : "authenticated";
  return AuthStatusResponseSchema.parse({ status: step });
}
function trust(user: Account, remember: boolean) {
  user.devices.items = user.devices.items.filter((item) => !item.current);
  if (remember)
    user.devices.items.push({
      id: currentId,
      current: true,
      createdAt: iso(),
      lastUsedAt: iso(),
      expiresAt: iso(Date.now() + 4 * hour),
      userAgent: "Chrome · computador atual",
    });
}
function touch(user: Account) {
  const device = user.devices.items.find((item) => item.current);
  if (!device) return false;
  const now = Date.now();
  if (now - Date.parse(device.lastUsedAt) > 4 * hour || now >= Date.parse(device.createdAt) + 7 * 24 * hour) {
    user.devices.items = user.devices.items.filter((item) => item !== device);
    return false;
  }
  device.lastUsedAt = iso(now);
  device.expiresAt = iso(Math.min(now + 4 * hour, Date.parse(device.createdAt) + 7 * 24 * hour));
  return true;
}
function authenticated() {
  const user = requireStep("authenticated");
  touch(user);
  return user;
}
function newPassword(user: Account, password: string) {
  if (password.toLowerCase() === "senha12345678") fail("auth.password_too_common");
  if (password === user.password) fail("auth.password_reused");
  user.password = password;
  user.temporary = false;
  user.sessions.items = user.sessions.items.filter((item) => item.current);
  user.devices.items = [];
}
export const authMock = {
  login(input: LoginRequest) {
    const { email, password } = LoginRequestSchema.parse(input);
    active = null;
    step = null;
    enrollmentStarted = false;
    const attempt = failures.get(email) ?? { count: 0, until: 0 };
    if (attempt.until > Date.now()) fail("auth.account_locked", Math.ceil((attempt.until - Date.now()) / 1000));
    if (attempt.until) {
      attempt.count = 0;
      attempt.until = 0;
    }
    const user = users.get(email);
    if (!user || user.password !== password) {
      attempt.count++;
      failures.set(email, attempt);
      if (attempt.count >= 5) {
        attempt.until = Date.now() + 30_000;
        fail("auth.account_locked", 30);
      }
      fail("auth.invalid_credentials");
    }
    if (user.disabled) fail("auth.account_disabled");
    failures.delete(email);
    active = user;
    if (!user.sessions.items.some((item) => item.current)) user.sessions.items.push(fixtures().sessions.items[0]!);
    return status(user, touch(user));
  },
  verify(input: MfaVerifyRequest) {
    const user = requireStep("mfa_required");
    const parsed = MfaVerifyRequestSchema.parse(input);
    if (parsed.recoveryCode) {
      if (!user.recovery.delete(parsed.recoveryCode)) fail("auth.mfa_invalid");
    } else if (parsed.code !== "123456") fail("auth.mfa_invalid");
    trust(user, parsed.rememberDevice);
    return status(user, true);
  },
  startEnrollment(input: MfaEnrollRequest = {}) {
    const user = account();
    if (user.enrolled) fail("auth.mfa_already_enrolled");
    if (step !== "mfa_enrollment_required" && step !== "authenticated") fail("auth.unauthenticated");
    // Como a API (contratos 0.2.2): numa sessão completa, o cadastro exige a senha atual.
    const { currentPassword } = MfaEnrollRequestSchema.parse(input);
    if (step === "authenticated" && currentPassword === undefined) fail("auth.password_confirmation_required");
    if (currentPassword !== undefined && currentPassword !== user.password) fail("auth.current_password_invalid");
    enrollmentStarted = true;
    return MfaEnrollResponseSchema.parse({
      secret: "JBSWY3DPEHPK3PXP",
      otpauthUri: `otpauth://totp/SaudeLivre:demo?secret=JBSWY3DPEHPK3PXP&issuer=SaudeLivre`,
    });
  },
  confirmEnrollment(input: MfaEnrollConfirmRequest) {
    const user = account();
    if (user.enrolled) fail("auth.mfa_already_enrolled");
    if (!enrollmentStarted || (step !== "mfa_enrollment_required" && step !== "authenticated"))
      fail("auth.unauthenticated");
    const parsed = MfaEnrollConfirmRequestSchema.parse(input);
    if (parsed.code !== "123456") fail("auth.mfa_invalid");
    user.enrolled = true;
    enrollmentStarted = false;
    trust(user, parsed.rememberDevice);
    const recoveryCodes = Array.from({ length: 10 }, (_, i) => `DEMO${i}-12345`);
    user.recovery = new Set(recoveryCodes);
    return MfaEnrollConfirmResponseSchema.parse({ ...status(user, true), recoveryCodes });
  },
  requiredPassword(input: RequiredPasswordChangeRequest) {
    const user = requireStep("password_change_required");
    newPassword(user, RequiredPasswordChangeRequestSchema.parse(input).newPassword);
    return status(user, true);
  },
  logout() {
    if (active) active.sessions.items = active.sessions.items.filter((item) => !item.current);
    active = null;
    step = null;
    enrollmentStarted = false;
  },
  profile() {
    // Contexto da sessão simulada (GET /me): perfil de demonstração conforme a exigência de MFA.
    const user = authenticated();
    const base = getMockSession(user.required ? "admin" : "recepcao");
    return SessionContextSchema.parse({
      ...base,
      user: {
        ...base.user,
        email: user.email,
        name: user.name,
        roleLabel: user.roleLabel,
        mfaEnrolled: user.enrolled,
        mfaRequired: user.required,
        mustChangePassword: false,
      },
    });
  },
  changePassword(input: ChangePasswordRequest) {
    const user = authenticated();
    const parsed = ChangePasswordRequestSchema.parse(input);
    if (parsed.currentPassword !== user.password) fail("auth.current_password_invalid");
    newPassword(user, parsed.newPassword);
  },
  sessions() {
    return SessionListSchema.parse(authenticated().sessions);
  },
  devices() {
    return TrustedDeviceListSchema.parse(authenticated().devices);
  },
  revokeSession(id: string) {
    const user = authenticated();
    if (!user.sessions.items.some((item) => item.id === id)) fail("resource.not_found");
    const current = user.sessions.items.some((item) => item.id === id && item.current);
    user.sessions.items = user.sessions.items.filter((item) => item.id !== id);
    if (current) this.logout();
  },
  revokeOthers() {
    const user = authenticated();
    user.sessions.items = user.sessions.items.filter((item) => item.current);
    user.devices.items = user.devices.items.filter((item) => item.current);
  },
  revokeDevice(id: string) {
    const user = authenticated();
    if (!user.devices.items.some((item) => item.id === id)) fail("resource.not_found");
    user.devices.items = user.devices.items.filter((item) => item.id !== id);
  },
  revokeAllDevices() {
    authenticated().devices.items = [];
  },
};

/** Fronteira da API simulada: toda falha pública segue o catálogo de Problems. */
export async function mockRequest<T>(operation: () => T): Promise<T> {
  await mockLatency();
  try {
    return operation();
  } catch (error) {
    if (error instanceof ProblemError) throw error;
    if (error instanceof ZodError)
      throw new ProblemError(
        problemFromCode("validation_failed", {
          errors: error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
        }),
      );
    throw new ProblemError(problemFromCode("internal_error"));
  }
}
