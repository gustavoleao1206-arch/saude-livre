// Camadas de dados reais (features/auth, features/profile, lib/session) contra um fetch simulado:
// rota, método, corpo, CSRF, validação da resposta e conversão de erros.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CSRF_HEADER, CSRF_HEADER_VALUE, type ProblemCode } from "@sl/contracts";
import * as auth from "@/features/auth/data";
import * as profile from "@/features/profile/data";
import { changeActiveUnit } from "@/lib/session/data";
import { problemFromCode } from "@/lib/api/problem";
import { getMockSession } from "@/mocks/session";

const fetchMock = vi.fn<typeof fetch>();
const calls = () =>
  fetchMock.mock.calls.map(([input]) => {
    const request = input as Request;
    return { method: request.method, path: new URL(request.url).pathname, csrf: request.headers.get(CSRF_HEADER) };
  });
const lastBody = async () => (fetchMock.mock.calls.at(-1)![0] as Request).json();
const noContent = () => new Response(null, { status: 204 });
const fail = (code: ProblemCode) =>
  Response.json(problemFromCode(code), {
    status: problemFromCode(code).status,
    headers: { "content-type": "application/problem+json" },
  });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("autenticação", () => {
  it("login, MFA e troca obrigatória usam as rotas do contrato com CSRF", async () => {
    fetchMock.mockImplementation(async () => Response.json({ status: "mfa_required" }));
    await expect(auth.login({ email: "pessoa@example.test", password: "segredo" })).resolves.toEqual({
      status: "mfa_required",
    });
    expect(await lastBody()).toEqual({ email: "pessoa@example.test", password: "segredo" });
    await auth.verifyMfa({ code: "123 456", rememberDevice: false });
    expect(await lastBody()).toEqual({ code: "123456", rememberDevice: false });
    await auth.verifyMfa({ recoveryCode: "abcde 12345" });
    expect(await lastBody()).toEqual({ recoveryCode: "ABCDE-12345", rememberDevice: true });
    await auth.changeRequiredPassword({ newPassword: "Frase longa e nova" });
    expect(calls()).toEqual([
      { method: "POST", path: "/api/v1/auth/login", csrf: CSRF_HEADER_VALUE },
      { method: "POST", path: "/api/v1/auth/mfa/verify", csrf: CSRF_HEADER_VALUE },
      { method: "POST", path: "/api/v1/auth/mfa/verify", csrf: CSRF_HEADER_VALUE },
      { method: "POST", path: "/api/v1/auth/password/change-required", csrf: CSRF_HEADER_VALUE },
    ]);
  });

  it("código de MFA inválido é recusado sem chamar a API, com erro no campo", async () => {
    await expect(auth.verifyMfa({ code: "12" })).rejects.toMatchObject({
      code: "validation_failed",
      problem: { errors: [expect.objectContaining({ path: "code" })] },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("erro da API chega à tela como ProblemError do catálogo", async () => {
    fetchMock.mockResolvedValue(fail("auth.invalid_credentials"));
    await expect(auth.login({ email: "pessoa@example.test", password: "errada" })).rejects.toMatchObject({
      code: "auth.invalid_credentials",
    });
  });

  it("resposta fora do contrato vira internal_error", async () => {
    fetchMock.mockResolvedValue(Response.json({ status: "admin" }));
    await expect(auth.login({ email: "pessoa@example.test", password: "x" })).rejects.toMatchObject({
      code: "internal_error",
    });
  });

  it("cadastro do MFA: chamadas simultâneas compartilham a mesma requisição", async () => {
    const enrollment = { secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/SL:x?secret=JBSWY3DPEHPK3PXP" };
    fetchMock.mockImplementation(async () => Response.json(enrollment));
    const [a, b] = await Promise.all([auth.startMfaEnrollment(), auth.startMfaEnrollment()]);
    expect(a).toEqual(enrollment);
    expect(b).toBe(a);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await auth.startMfaEnrollment();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockResolvedValueOnce(fail("auth.mfa_already_enrolled"));
    await expect(auth.startMfaEnrollment()).rejects.toMatchObject({ code: "auth.mfa_already_enrolled" });
    await expect(auth.startMfaEnrollment()).resolves.toEqual(enrollment);
  });

  it("cadastro do MFA com a senha atual (0.2.2): corpo com currentPassword, sem compartilhar a requisição", async () => {
    const enrollment = { secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/SL:x?secret=JBSWY3DPEHPK3PXP" };
    fetchMock.mockResolvedValueOnce(fail("auth.password_confirmation_required"));
    await expect(auth.startMfaEnrollment()).rejects.toMatchObject({ code: "auth.password_confirmation_required" });
    expect(await lastBody()).toEqual({});
    fetchMock.mockImplementation(async () => Response.json(enrollment));
    const [a, b] = await Promise.all([
      auth.startMfaEnrollment({ currentPassword: "senha atual" }),
      auth.startMfaEnrollment({ currentPassword: "senha atual" }),
    ]);
    expect(a).toEqual(enrollment);
    expect(b).toEqual(enrollment);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(await lastBody()).toEqual({ currentPassword: "senha atual" });
    expect(calls().at(-1)).toEqual({ method: "POST", path: "/api/v1/auth/mfa/enroll", csrf: CSRF_HEADER_VALUE });
  });

  it("confirmação do MFA devolve os códigos de recuperação", async () => {
    const recoveryCodes = Array.from({ length: 10 }, (_, i) => `ABCD${i}-12345`);
    fetchMock.mockResolvedValue(Response.json({ status: "authenticated", recoveryCodes }));
    await expect(auth.confirmMfaEnrollment({ code: "123456", rememberDevice: true })).resolves.toEqual({
      status: "authenticated",
      recoveryCodes,
    });
    expect(calls()[0]).toEqual({ method: "POST", path: "/api/v1/auth/mfa/enroll/confirm", csrf: CSRF_HEADER_VALUE });
  });

  it("logout aceita 204", async () => {
    fetchMock.mockResolvedValue(noContent());
    await expect(auth.logout()).resolves.toBeUndefined();
    expect(calls()).toEqual([{ method: "POST", path: "/api/v1/auth/logout", csrf: CSRF_HEADER_VALUE }]);
  });
});

describe("meu perfil e sessão", () => {
  const id = "50000000-0000-4000-8000-000000000002";

  it("lê o contexto, as sessões e os dispositivos pela API", async () => {
    const session = getMockSession("recepcao");
    const item = {
      id,
      current: true,
      pendingStep: null,
      createdAt: "2026-11-06T12:00:00Z",
      lastSeenAt: "2026-11-06T12:00:00Z",
      expiresAt: "2026-11-06T16:00:00Z",
      ipHint: "192.0.x.x",
      userAgent: "Chrome",
    };
    fetchMock
      .mockResolvedValueOnce(Response.json(session))
      .mockResolvedValueOnce(Response.json({ items: [item] }))
      .mockResolvedValueOnce(Response.json({ items: [{ ...item, lastUsedAt: item.lastSeenAt, ipHint: undefined }] }));
    await expect(profile.getProfile()).resolves.toEqual(session);
    await expect(profile.listSessions()).resolves.toEqual({ items: [item] });
    expect((await profile.listTrustedDevices()).items).toHaveLength(1);
    expect(calls()).toEqual([
      { method: "GET", path: "/api/v1/me", csrf: CSRF_HEADER_VALUE },
      { method: "GET", path: "/api/v1/me/sessions", csrf: CSRF_HEADER_VALUE },
      { method: "GET", path: "/api/v1/me/trusted-devices", csrf: CSRF_HEADER_VALUE },
    ]);
  });

  it("alterações usam PUT/DELETE com CSRF e o id no caminho", async () => {
    fetchMock.mockImplementation(async () => noContent());
    await profile.changePassword({ currentPassword: "atual", newPassword: "Frase longa e nova" });
    await profile.revokeSession(id);
    await profile.revokeOtherSessions();
    await profile.revokeTrustedDevice(id);
    await profile.revokeAllTrustedDevices();
    expect(calls()).toEqual([
      { method: "PUT", path: "/api/v1/me/password", csrf: CSRF_HEADER_VALUE },
      { method: "DELETE", path: `/api/v1/me/sessions/${id}`, csrf: CSRF_HEADER_VALUE },
      { method: "DELETE", path: "/api/v1/me/sessions", csrf: CSRF_HEADER_VALUE },
      { method: "DELETE", path: `/api/v1/me/trusted-devices/${id}`, csrf: CSRF_HEADER_VALUE },
      { method: "DELETE", path: "/api/v1/me/trusted-devices", csrf: CSRF_HEADER_VALUE },
    ]);
  });

  it("troca de unidade: PUT /me/active-unit devolve o novo contexto", async () => {
    const session = getMockSession("admin");
    const unitId = session.units[2]!.id;
    fetchMock.mockResolvedValue(Response.json({ ...session, activeUnitId: unitId }));
    await expect(changeActiveUnit(unitId)).resolves.toMatchObject({ activeUnitId: unitId });
    expect(await lastBody()).toEqual({ unitId });
    expect(calls()).toEqual([{ method: "PUT", path: "/api/v1/me/active-unit", csrf: CSRF_HEADER_VALUE }]);
  });

  it("unidade recusada pela API vira ProblemError", async () => {
    fetchMock.mockResolvedValue(fail("access.unit_not_allowed"));
    await expect(changeActiveUnit(id)).rejects.toMatchObject({ code: "access.unit_not_allowed" });
  });
});
