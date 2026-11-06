import { expect, it, vi } from "vitest";
import type { AuthStatus } from "@sl/contracts";
import { navigateAuthStatus } from "@/features/auth/navigation";
it.each<[AuthStatus, string]>([
  ["authenticated", "/dashboard"],
  ["mfa_required", "/login/mfa"],
  ["mfa_enrollment_required", "/login/mfa/cadastro"],
  ["password_change_required", "/login/nova-senha"],
])("navega %s para %s", (status, path) => {
  const replace = vi.fn();
  navigateAuthStatus(status, { replace });
  expect(replace).toHaveBeenCalledExactlyOnceWith(path);
});
