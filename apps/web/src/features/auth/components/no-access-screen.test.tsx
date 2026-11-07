import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { problemCodeInfo } from "@sl/contracts";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { logout } from "../data";
import { NoAccessScreen } from "./no-access-screen";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../data", () => ({ logout: vi.fn() }));

describe("Sem acesso (GET /me com 403 access.forbidden)", () => {
  afterEach(() => vi.clearAllMocks());

  it("explica, oferece Sair e tentar de novo", async () => {
    vi.mocked(logout).mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<NoAccessScreen />);
    expect(screen.getByRole("heading", { name: "Sem acesso no momento" })).toBeVisible();
    expect(screen.getByText(problemCodeInfo("access.forbidden").message)).toBeVisible();
    expect(screen.getByRole("link", { name: "Tentar novamente" })).toHaveAttribute("href", "/dashboard");
    await user.click(screen.getByRole("button", { name: "Sair" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/login"));
  });

  it("falha ao sair mostra a mensagem e deixa tentar de novo", async () => {
    vi.mocked(logout).mockRejectedValue(new ProblemError(problemFromCode("internal_error")));
    const user = userEvent.setup();
    render(<NoAccessScreen />);
    await user.click(screen.getByRole("button", { name: "Sair" }));
    expect(await screen.findByText(problemCodeInfo("internal_error").message)).toBeVisible();
    expect(screen.getByRole("button", { name: "Sair" })).toBeEnabled();
    expect(router.replace).not.toHaveBeenCalled();
  });
});
