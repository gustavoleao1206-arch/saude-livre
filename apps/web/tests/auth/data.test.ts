import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
// Comportamento da API FICTÍCIA usada nos testes de componente (a camada real, que chama a API,
// é testada em tests/api/data-layer.test.ts). Mesmos nomes de features/auth|profile/data.
import * as auth from "@/mocks/auth/data";
import * as profile from "@/mocks/auth/data";
import { authMock, resetAuthMock } from "@/mocks/auth/store";
beforeEach(() => {
  resetAuthMock();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());
// Anexa handlers antes de avançar o relógio, inclusive para rejeições esperadas.
async function settle<T>(promise: Promise<T>): Promise<T> {
  const result = promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await vi.advanceTimersByTimeAsync(250);
  const outcome = await result;
  if ("error" in outcome) throw outcome.error;
  return outcome.value;
}
const loginMfa = () => settle(auth.login({ email: "mfa@example.test", password: "AcessoDemo123!" }));
describe("mock e contratos", () => {
  it("completa primeiro acesso e entrega códigos uma única vez", async () => {
    expect(await settle(auth.login({ email: "novo@example.test", password: "Provisoria123!" }))).toEqual({
      status: "password_change_required",
    });
    // Senha comum fictícia: precisa ser recusada (auth.password_too_common).
    const commonPassword = "senha12345678"; // gitleaks:allow
    await expect(settle(auth.changeRequiredPassword({ newPassword: commonPassword }))).rejects.toMatchObject({
      code: "auth.password_too_common",
    });
    await expect(settle(auth.changeRequiredPassword({ newPassword: "Provisoria123!" }))).rejects.toMatchObject({
      code: "auth.password_reused",
    });
    expect(await settle(auth.changeRequiredPassword({ newPassword: "Minha frase nova 2026!" }))).toEqual({
      status: "mfa_enrollment_required",
    });
    expect((await settle(auth.startMfaEnrollment())).otpauthUri).toMatch(/^otpauth:/);
    await expect(settle(auth.confirmMfaEnrollment({ code: "000000" }))).rejects.toMatchObject({
      code: "auth.mfa_invalid",
    });
    const result = await settle(auth.confirmMfaEnrollment({ code: "123 456", rememberDevice: true }));
    expect(result.status).toBe("authenticated");
    expect(result.recoveryCodes).toHaveLength(10);
    await expect(settle(auth.confirmMfaEnrollment({ code: "123456" }))).rejects.toMatchObject({
      code: "auth.mfa_already_enrolled",
    });
    await expect(settle(auth.startMfaEnrollment())).rejects.toMatchObject({ code: "auth.mfa_already_enrolled" });
  });
  it("valida MFA e recuperação de uso único; não lembra quando desmarcado", async () => {
    expect(await loginMfa()).toEqual({ status: "mfa_required" });
    await expect(settle(auth.verifyMfa({ code: "000000" }))).rejects.toMatchObject({ code: "auth.mfa_invalid" });
    expect(await settle(auth.verifyMfa({ recoveryCode: "abcde12345", rememberDevice: false }))).toEqual({
      status: "authenticated",
    });
    expect((await settle(profile.listTrustedDevices())).items.some((item) => item.current)).toBe(false);
    await settle(auth.logout());
    await loginMfa();
    await expect(settle(auth.verifyMfa({ recoveryCode: "ABCDE-12345" }))).rejects.toMatchObject({
      code: "auth.mfa_invalid",
    });
  });
  it("lembra por 4 horas, renova por uso e respeita teto de 7 dias", async () => {
    await loginMfa();
    await settle(auth.verifyMfa({ code: "123456" }));
    const created = Date.now();
    await settle(auth.logout());
    vi.setSystemTime(created + 4 * 3_600_000 - 500);
    expect((await loginMfa()).status).toBe("authenticated");
    vi.setSystemTime(Date.now() + 3 * 3_600_000);
    await settle(profile.listSessions());
    await settle(auth.logout());
    expect((await loginMfa()).status).toBe("authenticated");
    vi.setSystemTime(Date.now() + 4 * 3_600_000 + 1);
    await settle(auth.logout());
    expect((await loginMfa()).status).toBe("mfa_required");
    await settle(auth.verifyMfa({ code: "123456" }));
    for (let i = 0; i < 57; i++) {
      vi.setSystemTime(Date.now() + 3 * 3_600_000);
      await settle(profile.listSessions());
    }
    await settle(auth.logout());
    expect((await loginMfa()).status).toBe("mfa_required");
  });
  it.each(["mfa@example.test", "inexistente@example.test"])(
    "bloqueia na quinta falha sem enumerar %s",
    async (email) => {
      for (let i = 0; i < 4; i++)
        await expect(settle(auth.login({ email, password: "errada" }))).rejects.toMatchObject({
          code: "auth.invalid_credentials",
        });
      await expect(settle(auth.login({ email, password: "errada" }))).rejects.toMatchObject({
        code: "auth.account_locked",
        problem: { retryAfterSeconds: 30 },
      });
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(settle(auth.login({ email, password: "errada" }))).rejects.toMatchObject({
        code: "auth.invalid_credentials",
      });
    },
  );
  it("revela desativação só após conferir a senha", async () => {
    await expect(settle(auth.login({ email: "desativado@example.test", password: "errada" }))).rejects.toMatchObject({
      code: "auth.invalid_credentials",
    });
    await expect(
      settle(auth.login({ email: "desativado@example.test", password: "AcessoDemo123!" })),
    ).rejects.toMatchObject({ code: "auth.account_disabled" });
  });
  it("troca senha, encerra outras sessões e remove dispositivos", async () => {
    await loginMfa();
    await settle(auth.verifyMfa({ code: "123456" }));
    await expect(
      settle(profile.changePassword({ currentPassword: "errada", newPassword: "Minha frase nova 2026!" })),
    ).rejects.toMatchObject({ code: "auth.current_password_invalid" });
    await settle(profile.changePassword({ currentPassword: "AcessoDemo123!", newPassword: "Minha frase nova 2026!" }));
    expect((await settle(profile.listSessions())).items).toHaveLength(1);
    expect((await settle(profile.listTrustedDevices())).items).toHaveLength(0);
  });
  it("revoga sessões e dispositivos individualmente e em lote", async () => {
    await loginMfa();
    await settle(auth.verifyMfa({ code: "123456" }));
    let sessions = await settle(profile.listSessions());
    await settle(profile.revokeSession(sessions.items.find((item) => !item.current)!.id));
    const devices = await settle(profile.listTrustedDevices());
    await settle(profile.revokeTrustedDevice(devices.items.find((item) => !item.current)!.id));
    await settle(profile.revokeAllTrustedDevices());
    expect((await settle(profile.listTrustedDevices())).items).toEqual([]);
    sessions = await settle(profile.listSessions());
    await settle(profile.revokeSession(sessions.items[0]!.id));
    await expect(settle(profile.listSessions())).rejects.toMatchObject({ code: "auth.unauthenticated" });
  });
  it("encerrar outras mantém só sessão e confiança atuais; ativa MFA opcional", async () => {
    expect(await settle(auth.login({ email: "opcional@example.test", password: "AcessoDemo123!" }))).toEqual({
      status: "authenticated",
    });
    expect((await settle(profile.getProfile())).user).toMatchObject({ mfaEnrolled: false, mfaRequired: false });
    // Sessão completa: o cadastro pede a senha atual (contratos 0.2.2).
    await expect(settle(auth.startMfaEnrollment())).rejects.toMatchObject({
      code: "auth.password_confirmation_required",
    });
    await expect(settle(auth.startMfaEnrollment({ currentPassword: "errada" }))).rejects.toMatchObject({
      code: "auth.current_password_invalid",
    });
    await settle(auth.startMfaEnrollment({ currentPassword: "AcessoDemo123!" }));
    await settle(auth.confirmMfaEnrollment({ code: "123456" }));
    await settle(profile.revokeOtherSessions());
    expect((await settle(profile.listSessions())).items.every((item) => item.current)).toBe(true);
    expect((await settle(profile.listTrustedDevices())).items.every((item) => item.current)).toBe(true);
    expect((await settle(profile.getProfile())).user.mfaEnrolled).toBe(true);
  });
  it("recusa passos fora de ordem", () => {
    expect(() => authMock.startEnrollment()).toThrow();
    authMock.login({ email: "novo@example.test", password: "Provisoria123!" });
    expect(() => authMock.confirmEnrollment({ code: "123456" })).toThrow();
  });
});
