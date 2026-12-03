import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PASSWORD_HELP_MESSAGE, PASSWORD_RESET_REQUESTED_MESSAGE, PASSWORD_RESET_TOKEN_MINUTES } from "@sl/contracts";
import { installBrowserMocks } from "../../../../tests/browser-mocks";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import * as data from "../data";
import { ForgotPasswordScreen } from "./forgot-password-screen";
import { ResetPasswordScreen } from "./reset-password-screen";
import { LoginScreen } from "./login-screen";

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("../data", () => ({
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
  loginWithChoice: vi.fn(),
  selectLoginTenant: vi.fn(),
}));

const token = "token-ficticio-para-teste";
const password = "Minha frase nova 2026!";
const sentMessage = `Se houver uma conta com esse e-mail, enviamos um link para criar uma senha nova. Ele vale ${PASSWORD_RESET_TOKEN_MINUTES} minutos. Confira também a caixa de spam.`;
const error = (code: Parameters<typeof problemFromCode>[0], retryAfterSeconds?: number) =>
  new ProblemError(problemFromCode(code, { retryAfterSeconds }));

beforeEach(() => {
  vi.resetAllMocks();
  installBrowserMocks();
  window.history.replaceState(null, "", "/");
  vi.mocked(data.requestPasswordReset).mockResolvedValue({ message: PASSWORD_RESET_REQUESTED_MESSAGE });
  vi.mocked(data.resetPassword).mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

function openReset(fragment = `#token=${token}`) {
  window.history.replaceState(null, "", `/redefinir-senha${fragment}`);
  return render(<ResetPasswordScreen />);
}

function sendEmail(email = "conta@example.test") {
  fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: email } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar link" }));
}

function savePassword(value = password, confirmation = value) {
  fireEvent.change(screen.getByLabelText("Nova senha", { exact: true }), { target: { value } });
  fireEvent.change(screen.getByLabelText("Confirme a nova senha"), { target: { value: confirmation } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar nova senha" }));
}

function expectEmptyPasswords() {
  expect(screen.getByLabelText("Nova senha", { exact: true })).toHaveValue("");
  expect(screen.getByLabelText("Confirme a nova senha")).toHaveValue("");
}

describe("Esqueci a senha no login", () => {
  it("leva ao pedido por e-mail quando disponível", () => {
    render(<LoginScreen brand={{ tenant: null, demonstration: false, passwordResetByEmail: true }} />);
    expect(screen.getByRole("link", { name: "Esqueci a senha" })).toHaveAttribute("href", "/esqueci-a-senha");
    expect(screen.queryByRole("button", { name: "Esqueci a senha" })).not.toBeInTheDocument();
  });

  it.each([false, undefined])("mantém o diálogo quando a marca informa %s", async (passwordResetByEmail) => {
    const user = userEvent.setup();
    render(<LoginScreen brand={{ tenant: null, demonstration: false, passwordResetByEmail }} />);
    expect(screen.queryByRole("link", { name: "Esqueci a senha" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Esqueci a senha" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(PASSWORD_HELP_MESSAGE);
  });
});

describe("Pedido do link", () => {
  it.each(["conta@example.test", "sem-conta@example.test"])("exibe a mesma confirmação para %s", async (email) => {
    const storage = vi.spyOn(Storage.prototype, "setItem");
    window.history.replaceState(null, "", "/esqueci-a-senha");
    render(<ForgotPasswordScreen />);
    expect(screen.getByRole("heading", { name: "Esqueceu a senha?" })).toHaveFocus();
    expect(screen.getByLabelText("E-mail").closest("form")).toHaveAttribute("method", "post");
    sendEmail(email);
    expect(await screen.findByText(sentMessage)).toBeVisible();
    expect(screen.getByText(sentMessage).closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
    expect(data.requestPasswordReset).toHaveBeenCalledExactlyOnceWith(email);
    expect(screen.queryByLabelText("E-mail")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading")).toHaveFocus());
    expect(screen.getByRole("link", { name: "Voltar ao login" })).toHaveAttribute("href", "/login");
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/esqueci-a-senha");
    expect(storage).not.toHaveBeenCalled();
  });

  it("valida o e-mail antes de chamar a fachada", async () => {
    render(<ForgotPasswordScreen />);
    sendEmail("invalido");
    await waitFor(() => expect(screen.getByLabelText("E-mail")).toHaveAttribute("aria-invalid", "true"));
    expect(data.requestPasswordReset).not.toHaveBeenCalled();
  });

  it("substitui o formulário pela ajuda no 503", async () => {
    vi.mocked(data.requestPasswordReset).mockRejectedValue(error("auth.password_reset_unavailable"));
    render(<ForgotPasswordScreen />);
    sendEmail();
    expect(await screen.findByText(PASSWORD_HELP_MESSAGE)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Enviar link" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("E-mail")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading")).toHaveFocus());
  });

  it("anuncia validation_failed e permite corrigir o e-mail", async () => {
    vi.mocked(data.requestPasswordReset).mockRejectedValue(
      new ProblemError(
        problemFromCode("validation_failed", {
          errors: [{ path: "email", message: "Confira o e-mail informado" }],
        }),
      ),
    );
    render(<ForgotPasswordScreen />);
    sendEmail();
    await waitFor(() =>
      expect(screen.getByLabelText("E-mail")).toHaveAccessibleDescription("Confira o e-mail informado"),
    );
    expect(screen.getByRole("button", { name: "Enviar link" })).toBeEnabled();
  });

  it("aguarda o 429 antes de permitir novo envio", async () => {
    vi.useFakeTimers();
    vi.mocked(data.requestPasswordReset).mockRejectedValue(error("auth.rate_limited", 3));
    render(<ForgotPasswordScreen />);
    await act(async () => sendEmail());
    expect(screen.getByRole("timer")).toHaveTextContent("Tente novamente em 3 s.");
    expect(screen.getByRole("button", { name: "Enviar link" })).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByRole("timer")).toHaveTextContent("Tente novamente em 2 s.");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByRole("timer")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Enviar link" })).toBeEnabled();
  });
});

describe("Redefinição pelo fragmento", () => {
  it("lê uma vez, limpa a barra e mantém o token só em memória no Strict Mode", async () => {
    window.history.replaceState(null, "", `/redefinir-senha#token=${token}`);
    const history = vi.spyOn(window.history, "replaceState");
    const storage = vi.spyOn(Storage.prototype, "setItem");
    const { container } = render(
      <StrictMode>
        <ResetPasswordScreen />
      </StrictMode>,
    );
    expect(history).toHaveBeenCalledExactlyOnceWith(null, "", "/redefinir-senha");
    expect(window.location.hash).toBe("");
    expect(container.innerHTML).not.toContain(token);
    await waitFor(() => expect(screen.getByRole("heading")).toHaveFocus());
    expect(screen.getByLabelText("Nova senha", { exact: true })).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("Confirme a nova senha")).toHaveAttribute("autocomplete", "new-password");
    expect(screen.getByLabelText("Nova senha", { exact: true }).closest("form")).toHaveAttribute("method", "post");
    expect(screen.getByText("Pelo menos 12 caracteres.")).toBeVisible();
    savePassword();
    expect(await screen.findByText("Senha alterada. Entre com a senha nova.")).toBeVisible();
    expect(data.resetPassword).toHaveBeenCalledExactlyOnceWith(token, password);
    expect(storage).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(window.location.search + window.location.hash).toBe("");
    expect(replace).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Senha alterada" })).toHaveFocus());
    expect(screen.queryByLabelText("Nova senha", { exact: true })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ir para o login" })).toHaveAttribute("href", "/login");
  });

  it.each(["", "#token=", "#outro=teste", "#token=a&token=b", `#token=${"a".repeat(257)}`, "?token=ignorado"])(
    "recusa um link incompleto ou malformado (%s)",
    (fragment) => {
      openReset(fragment);
      expect(screen.getByText("Link inválido ou incompleto.")).toBeVisible();
      expect(screen.getByRole("heading")).toHaveFocus();
      expect(screen.queryByLabelText("Nova senha", { exact: true })).not.toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Pedir outro link" })).toHaveAttribute("href", "/esqueci-a-senha");
      expect(window.location.hash + window.location.search).toBe("");
      expect(data.resetPassword).not.toHaveBeenCalled();
    },
  );

  it("descarta o token ao desmontar: recarregar a URL limpa exige outro link", () => {
    const { unmount } = openReset();
    unmount();
    render(<ResetPasswordScreen />);
    expect(screen.getByText("Link inválido ou incompleto.")).toBeVisible();
  });

  it.each([
    [password, "Outra frase longa!", "As senhas não coincidem"],
    ["curta", "curta", "A senha deve ter pelo menos 12 caracteres"],
  ])("limpa os campos na validação local: %s", async (value, confirmation, message) => {
    openReset();
    savePassword(value, confirmation);
    expect(await screen.findByText(message)).toBeVisible();
    expectEmptyPasswords();
    expect(data.resetPassword).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("heading")).toHaveFocus());
  });

  it("mostra a mensagem de link inválido da API e permite pedir outro", async () => {
    vi.mocked(data.resetPassword).mockRejectedValue(
      new ProblemError(
        problemFromCode("auth.password_reset_invalid", {
          detail: "Link inválido ou vencido. Peça outro.",
        }),
      ),
    );
    openReset();
    savePassword();
    const message = await screen.findByText("Link inválido ou vencido. Peça outro.");
    expect(message.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
    expect(screen.queryByLabelText("Nova senha", { exact: true })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Pedir outro link" })).toHaveAttribute("href", "/esqueci-a-senha");
    await waitFor(() => expect(screen.getByRole("heading")).toHaveFocus());
  });

  it.each(["auth.password_too_common", "auth.password_reused", "validation_failed"] as const)(
    "limpa as senhas após %s e aceita nova tentativa com o mesmo token",
    async (code) => {
      vi.mocked(data.resetPassword).mockRejectedValueOnce(error(code));
      openReset();
      savePassword();
      await waitFor(() => expect(screen.getAllByText(problemFromCode(code).title).length).toBeGreaterThan(0));
      expectEmptyPasswords();
      await waitFor(() => expect(screen.getByRole("heading")).toHaveFocus());
      if (code !== "validation_failed") {
        expect(screen.getByLabelText("Nova senha", { exact: true })).toHaveAccessibleDescription(
          problemFromCode(code).title,
        );
      }
      savePassword("Outra frase exclusiva 2026!");
      expect(await screen.findByText("Senha alterada. Entre com a senha nova.")).toBeVisible();
      expect(data.resetPassword).toHaveBeenLastCalledWith(token, "Outra frase exclusiva 2026!");
    },
  );

  it("limpa as senhas e aguarda o 429", async () => {
    vi.useFakeTimers();
    vi.mocked(data.resetPassword).mockRejectedValue(error("auth.rate_limited", 2));
    openReset();
    await act(async () => savePassword());
    expectEmptyPasswords();
    // Relógio falso: o act acima já aplicou o efeito do foco.
    expect(screen.getByRole("heading")).toHaveFocus();
    expect(screen.getByRole("timer")).toHaveTextContent("Tente novamente em 2 s.");
    expect(screen.getByRole("button", { name: "Salvar nova senha" })).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByRole("button", { name: "Salvar nova senha" })).toBeEnabled();
  });

  it("permite preencher e enviar pelo teclado", async () => {
    const user = userEvent.setup();
    openReset();
    await user.tab();
    expect(screen.getByLabelText("Nova senha", { exact: true })).toHaveFocus();
    await user.type(screen.getByLabelText("Nova senha", { exact: true }), password);
    await user.tab();
    await user.tab();
    expect(screen.getByLabelText("Confirme a nova senha")).toHaveFocus();
    await user.type(screen.getByLabelText("Confirme a nova senha"), `${password}{Enter}`);
    expect(await screen.findByText("Senha alterada. Entre com a senha nova.")).toBeVisible();
  });
});
