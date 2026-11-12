import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { problemCodeInfo } from "@sl/contracts";
import { logout } from "@/features/auth/data";
import { ErrorScreen } from "./error-screen";

vi.mock("@/features/auth/data", () => ({ logout: vi.fn() }));

describe("ErrorScreen (error boundaries)", () => {
  const assign = vi.fn();
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });
  const setup = (error: unknown) => {
    vi.stubGlobal("location", { ...window.location, assign });
    const retry = vi.fn();
    render(<ErrorScreen error={error} retry={retry} />);
    return { retry, user: userEvent.setup() };
  };

  it("mensagem do catálogo em português, código para o suporte e nova tentativa", async () => {
    const { retry, user } = setup(Object.assign(new Error("detalhe interno que não aparece"), { digest: "123abc" }));
    expect(screen.getByRole("heading", { name: "Não foi possível carregar esta página" })).toBeVisible();
    expect(screen.getByText(problemCodeInfo("internal_error").message)).toBeVisible();
    expect(screen.getByText("123abc")).toBeVisible();
    expect(screen.queryByText(/detalhe interno/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("Sair encerra a sessão e vai ao login, mesmo com a API fora do ar", async () => {
    vi.mocked(logout).mockRejectedValue(new Error("API fora do ar"));
    const { user } = setup(new Error("x"));
    await user.click(screen.getByRole("button", { name: "Sair" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/login"));
    expect(logout).toHaveBeenCalledOnce();
  });
});
