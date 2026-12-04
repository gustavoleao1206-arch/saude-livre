import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installBrowserMocks } from "../../../../tests/browser-mocks";
import { LoginScreen } from "./login-screen";
import { MfaScreen } from "./mfa-screen";
import { RequiredPasswordScreen } from "./required-password-screen";
import { EnrollmentScreen } from "./enrollment-screen";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import * as data from "../data";
import { fullNavigation } from "../navigation";
const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("../data", () => ({
  loginWithChoice: vi.fn(),
  selectLoginTenant: vi.fn(),
  verifyMfa: vi.fn(),
  changeRequiredPassword: vi.fn(),
  startMfaEnrollment: vi.fn(),
  confirmMfaEnrollment: vi.fn(),
}));
vi.mock("qrcode", () => ({ default: { toDataURL: vi.fn().mockResolvedValue("data:image/png;base64,AA==") } }));
const error = (code: Parameters<typeof problemFromCode>[0], retryAfterSeconds?: number) =>
  new ProblemError(problemFromCode(code, { retryAfterSeconds }));
beforeEach(() => {
  vi.clearAllMocks();
  installBrowserMocks();
  // A sessão aberta entra no /dashboard por navegação completa (o jsdom não navega).
  vi.spyOn(fullNavigation, "replace").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
async function fillLogin() {
  fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "mfa@example.test" } });
  fireEvent.change(screen.getByLabelText("Senha", { exact: true }), { target: { value: "AcessoDemo123!" } });
  fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
}
describe("Login", () => {
  it("omite o aviso quando a API informa dados reais", () => {
    render(<LoginScreen brand={{ tenant: null, demonstration: false }} />);
    expect(screen.queryByText("Ambiente de demonstração · dados fictícios")).not.toBeInTheDocument();
  });
  it("mantém o aviso de demonstração no ambiente de teste", () => {
    render(<LoginScreen />);
    expect(screen.getByText("Ambiente de demonstração · dados fictícios")).toBeVisible();
  });
  it("mostra ajuda sem e-mail, alterna visibilidade e segue status", async () => {
    vi.mocked(data.loginWithChoice).mockResolvedValue({ status: "mfa_required" });
    const user = userEvent.setup();
    render(<LoginScreen />);
    expect(screen.getByRole("heading")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Mostrar senha" }));
    expect(screen.getByLabelText("Senha", { exact: true })).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Esqueci a senha" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Procure o administrador da sua unidade");
    await user.keyboard("{Escape}");
    await fillLogin();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login/mfa"));
    expect(screen.getByLabelText("Senha", { exact: true })).toHaveValue("");
  });
  it.each(["auth.invalid_credentials", "auth.account_disabled"] as const)("anuncia %s pelo catálogo", async (code) => {
    vi.mocked(data.loginWithChoice).mockRejectedValue(error(code));
    render(<LoginScreen />);
    await fillLogin();
    expect(await screen.findByText(problemFromCode(code).title)).toBeVisible();
  });
  it.each(["auth.account_locked", "auth.rate_limited"] as const)(
    "conta regressivamente %s e libera o envio",
    async (code) => {
      vi.useFakeTimers();
      vi.mocked(data.loginWithChoice).mockRejectedValue(error(code, 3));
      render(<LoginScreen />);
      await act(async () => {
        await fillLogin();
      });
      expect(screen.getByRole("timer")).toHaveTextContent("Tente novamente em 3 s.");
      expect(screen.getByRole("button", { name: "Entrar" })).toBeDisabled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(screen.getByRole("timer")).toHaveTextContent("Tente novamente em 2 s.");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(screen.queryByRole("timer")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Entrar" })).toBeEnabled();
    },
  );
});
describe("MFA", () => {
  it("aceita colar espaços, autoenvia e lembra por padrão", async () => {
    vi.mocked(data.verifyMfa).mockResolvedValue({ status: "authenticated" });
    const user = userEvent.setup();
    render(<MfaScreen />);
    expect(screen.getByRole("checkbox")).toBeChecked();
    await user.click(screen.getByLabelText("Código do autenticador"));
    await user.paste("123 456");
    await waitFor(() =>
      expect(data.verifyMfa).toHaveBeenCalledExactlyOnceWith({ code: "123456", rememberDevice: true }),
    );
    expect(fullNavigation.replace).toHaveBeenCalledWith("/dashboard");
    expect(replace).not.toHaveBeenCalledWith("/dashboard");
  });
  it("associa MFA inválido ao campo; recuperação envia rememberDevice false", async () => {
    vi.mocked(data.verifyMfa)
      .mockRejectedValueOnce(error("auth.mfa_invalid"))
      .mockResolvedValue({ status: "authenticated" });
    const user = userEvent.setup();
    render(<MfaScreen />);
    await user.type(screen.getByLabelText("Código do autenticador"), "000000");
    await waitFor(() =>
      expect(screen.getByLabelText("Código do autenticador")).toHaveAttribute("aria-invalid", "true"),
    );
    expect(screen.getByLabelText("Código do autenticador")).toHaveAccessibleDescription(
      expect.stringContaining("Código inválido"),
    );
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Usar código de recuperação" }));
    await user.type(screen.getByLabelText("Código de recuperação"), "abcde12345");
    await user.click(screen.getByRole("button", { name: "Verificar código" }));
    expect(data.verifyMfa).toHaveBeenLastCalledWith({ recoveryCode: "ABCDE-12345", rememberDevice: false });
  });
});
describe("Nova senha", () => {
  async function fill(password: string) {
    fireEvent.change(screen.getByLabelText("Nova senha", { exact: true }), { target: { value: password } });
    fireEvent.change(screen.getByLabelText("Confirme a nova senha"), { target: { value: password } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar nova senha" }));
  }
  it("exige confirmação e navega para cadastro", async () => {
    vi.mocked(data.changeRequiredPassword).mockResolvedValue({ status: "mfa_enrollment_required" });
    render(<RequiredPasswordScreen />);
    fireEvent.change(screen.getByLabelText("Nova senha", { exact: true }), {
      target: { value: "Minha frase nova 2026!" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar nova senha" }));
    expect(await screen.findByText("As senhas não coincidem")).toBeVisible();
    expect(data.changeRequiredPassword).not.toHaveBeenCalled();
    await fill("Minha frase nova 2026!");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login/mfa/cadastro"));
  });
  it.each([
    ["senha12345678", "auth.password_too_common"],
    ["Provisoria123!", "auth.password_reused"],
  ] as const)("associa %s ao erro de senha", async (password, code) => {
    vi.mocked(data.changeRequiredPassword).mockRejectedValue(error(code));
    render(<RequiredPasswordScreen />);
    await fill(password);
    await waitFor(() =>
      expect(screen.getByLabelText("Nova senha", { exact: true })).toHaveAccessibleDescription(
        problemFromCode(code).title,
      ),
    );
  });
});
describe("Cadastro de MFA", () => {
  const codes = Array.from({ length: 10 }, (_, i) => `DEMO${i}-12345`);
  beforeEach(() => {
    vi.mocked(data.startMfaEnrollment).mockResolvedValue({
      secret: "JBSWY3DPEHPK3PXP",
      otpauthUri: "otpauth://totp/demo?secret=JBSWY3DPEHPK3PXP",
    });
  });
  it("gera QR, confirma rememberDevice, exige guarda e remove códigos ao continuar", async () => {
    vi.mocked(data.confirmMfaEnrollment).mockResolvedValue({ status: "authenticated", recoveryCodes: codes });
    const user = userEvent.setup();
    const { unmount } = render(<EnrollmentScreen />);
    expect(await screen.findByRole("img")).toHaveAttribute("src", expect.stringContaining("data:"));
    await user.click(screen.getByRole("button", { name: "Já adicionei ao aplicativo" }));
    expect(screen.getByRole("heading")).toHaveFocus();
    expect(screen.getByRole("checkbox")).toBeChecked();
    await user.type(screen.getByLabelText("Código do autenticador"), "123456");
    await user.click(screen.getByRole("button", { name: "Ativar autenticador" }));
    expect(data.confirmMfaEnrollment).toHaveBeenCalledWith({ code: "123456", rememberDevice: true });
    expect(
      within(await screen.findByRole("list", { name: "Códigos de recuperação" })).getAllByRole("listitem"),
    ).toHaveLength(10);
    expect(screen.getByRole("button", { name: "Continuar" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Copiar códigos" }));
    expect(await navigator.clipboard.readText()).toBe(codes.join("\n"));
    await user.click(screen.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    expect(screen.queryByText(codes[0]!)).not.toBeInTheDocument();
    expect(fullNavigation.replace).toHaveBeenCalledWith("/dashboard");
    expect(replace).not.toHaveBeenCalledWith("/dashboard");
    unmount();
    vi.mocked(data.startMfaEnrollment).mockRejectedValue(error("auth.mfa_already_enrolled"));
    render(<EnrollmentScreen />);
    expect(await screen.findByText(problemFromCode("auth.mfa_already_enrolled").title)).toBeVisible();
    expect(screen.queryByText(codes[0]!)).not.toBeInTheDocument();
  });
  it("pede a senha atual quando a API exige (S2), marca a senha errada e segue com o QR", async () => {
    vi.mocked(data.startMfaEnrollment)
      .mockRejectedValueOnce(error("auth.password_confirmation_required"))
      .mockRejectedValueOnce(error("auth.current_password_invalid"));
    const user = userEvent.setup();
    render(<EnrollmentScreen onComplete={vi.fn()} />);
    const password = await screen.findByLabelText("Senha atual");
    expect(screen.getByText(/confirme sua senha atual antes de cadastrar/)).toBeVisible();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirmar senha" }));
    expect(password).toHaveAccessibleDescription("Informe a senha atual");
    await user.type(password, "senha errada");
    await user.click(screen.getByRole("button", { name: "Confirmar senha" }));
    expect(data.startMfaEnrollment).toHaveBeenLastCalledWith({ currentPassword: "senha errada" });
    expect(await screen.findByLabelText("Senha atual")).toHaveAccessibleDescription(
      problemFromCode("auth.current_password_invalid").title,
    );
    await user.clear(screen.getByLabelText("Senha atual"));
    await user.type(screen.getByLabelText("Senha atual"), "AcessoDemo123!");
    await user.click(screen.getByRole("button", { name: "Confirmar senha" }));
    expect(data.startMfaEnrollment).toHaveBeenLastCalledWith({ currentPassword: "AcessoDemo123!" });
    expect(await screen.findByRole("img")).toHaveAttribute("src", expect.stringContaining("data:"));
    expect(screen.queryByLabelText("Senha atual")).not.toBeInTheDocument();
  });
  it("associa erro de confirmação e envia opção desmarcada", async () => {
    vi.mocked(data.confirmMfaEnrollment).mockRejectedValue(error("auth.mfa_invalid"));
    const user = userEvent.setup();
    render(<EnrollmentScreen />);
    await user.click(await screen.findByRole("button", { name: "Já adicionei ao aplicativo" }));
    await user.click(screen.getByRole("checkbox"));
    await user.type(screen.getByLabelText("Código do autenticador"), "000000");
    await user.click(screen.getByRole("button", { name: "Ativar autenticador" }));
    expect(data.confirmMfaEnrollment).toHaveBeenCalledWith({ code: "000000", rememberDevice: false });
    expect(screen.getByLabelText("Código do autenticador")).toHaveAccessibleDescription(
      problemFromCode("auth.mfa_invalid").title,
    );
  });
});
