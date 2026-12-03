import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { problemCodeInfo } from "@sl/contracts";
import { SessionEndedNotice } from "@/app/(auth)/login/session-ended-notice";

// O login fala com a API só pela marca pública; aqui, a tela de login é um marcador.
vi.mock("@/lib/api/public-brand", () => ({
  publicBrand: async () => ({ tenant: null, demonstration: true, passwordResetByEmail: true }),
}));
vi.mock("@/features/auth/components/login-screen", () => ({
  LoginScreen: () => <h1>Entre na sua conta</h1>,
}));
const { default: LoginPage } = await import("@/app/(auth)/login/page");

const SUSPENDED = problemCodeInfo("auth.tenant_suspended").message;
const EXPIRED = problemCodeInfo("auth.session_expired").message;

async function mountLogin(params: Record<string, string | string[] | undefined>) {
  const page = await LoginPage({ searchParams: Promise.resolve(params), params: Promise.resolve({}) } as never);
  return render(page);
}

describe("aviso do login quando a sessão termina (0.37.0: a rede suspensa)", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("rede suspensa: a mensagem do catálogo como status e o parâmetro sai da barra de endereço", async () => {
    window.history.replaceState(null, "", "/login?suspensa=1");
    render(<SessionEndedNotice reason="auth.tenant_suspended" />);
    expect(screen.getByRole("status")).toHaveTextContent(SUSPENDED);
    expect(SUSPENDED).toBe("Esta rede está suspensa. Fale com a equipe responsável pelo sistema.");
    expect(`${window.location.pathname}${window.location.search}`).toBe("/login");
  });

  it.each([
    [{ suspensa: "1" }, SUSPENDED],
    [{ expirada: "1" }, EXPIRED],
    // Os dois juntos (só numa URL montada à mão): vale o da rede suspensa, que entrar de novo não resolve.
    [{ suspensa: "1", expirada: "1" }, SUSPENDED],
  ])("o login com %o mostra o aviso certo", async (params, message) => {
    await mountLogin(params);
    expect(screen.getByRole("status")).toHaveTextContent(message);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Entre na sua conta" })).toBeInTheDocument();
  });

  it.each([{}, { suspensa: "0" }, { suspensa: "sim" }, { suspensa: ["1", "1"] }, { suspensa: SUSPENDED }])(
    "só o valor fixo 1 conta: sem aviso com %o",
    async (params) => {
      await mountLogin(params);
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      expect(screen.queryByText(SUSPENDED)).not.toBeInTheDocument();
    },
  );
});
