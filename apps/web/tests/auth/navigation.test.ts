import { afterEach, expect, it, vi } from "vitest";
import type { AuthStatus } from "@sl/contracts";
import { fullNavigation, navigateAuthStatus } from "@/features/auth/navigation";
afterEach(() => {
  vi.restoreAllMocks();
});
it.each<[AuthStatus, string]>([
  ["mfa_required", "/login/mfa"],
  ["mfa_enrollment_required", "/login/mfa/cadastro"],
  ["password_change_required", "/login/nova-senha"],
])("navega %s para %s pelo roteador", (status, path) => {
  const full = vi.spyOn(fullNavigation, "replace").mockImplementation(() => undefined);
  const replace = vi.fn();
  navigateAuthStatus(status, { replace });
  expect(replace).toHaveBeenCalledExactlyOnceWith(path);
  expect(full).not.toHaveBeenCalled();
});
it("a sessão aberta entra no /dashboard por navegação completa, sem o cache do roteador de antes do login", () => {
  const full = vi.spyOn(fullNavigation, "replace").mockImplementation(() => undefined);
  const replace = vi.fn();
  navigateAuthStatus("authenticated", { replace });
  expect(full).toHaveBeenCalledExactlyOnceWith("/dashboard");
  expect(replace).not.toHaveBeenCalled();
});
