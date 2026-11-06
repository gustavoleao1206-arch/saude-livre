import type { AuthStatus } from "@sl/contracts";
const routes = {
  authenticated: "/dashboard",
  mfa_required: "/login/mfa",
  mfa_enrollment_required: "/login/mfa/cadastro",
  password_change_required: "/login/nova-senha",
} as const satisfies Record<AuthStatus, string>;
export function navigateAuthStatus(status: AuthStatus, router: { replace: (href: string) => void }): void {
  router.replace(routes[status]);
}
