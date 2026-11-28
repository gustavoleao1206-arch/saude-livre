import { beforeEach, expect, it, vi } from "vitest";
import Page from "@/app/(app)/pacotes/relatorios/page";
const mocks = vi.hoisted(() => ({ requireSession: vi.fn(), redirect: vi.fn() }));
vi.mock("@/lib/session/server", () => ({ requireSession: mocks.requireSession }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
beforeEach(() => vi.resetAllMocks());
it("aguarda a sessão antes de redirecionar o relatório antigo", async () => {
  let resolveSession!: () => void;
  mocks.requireSession.mockReturnValue(
    new Promise<void>((resolve) => {
      resolveSession = resolve;
    }),
  );
  mocks.redirect.mockImplementation(() => {
    throw new Error("NEXT_REDIRECT");
  });
  const page = Page();
  expect(mocks.requireSession).toHaveBeenCalledOnce();
  expect(mocks.redirect).not.toHaveBeenCalled();
  resolveSession();
  await expect(page).rejects.toThrow("NEXT_REDIRECT");
  expect(mocks.redirect).toHaveBeenCalledWith("/relatorios/pacotes");
});
it("não redireciona ao relatório quando a sessão é recusada", async () => {
  mocks.requireSession.mockRejectedValue(new Error("Sessão necessária"));
  await expect(Page()).rejects.toThrow("Sessão necessária");
  expect(mocks.redirect).not.toHaveBeenCalled();
});
