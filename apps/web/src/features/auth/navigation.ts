import type { AuthStatus } from "@sl/contracts";
const routes = {
  authenticated: "/dashboard",
  mfa_required: "/login/mfa",
  mfa_enrollment_required: "/login/mfa/cadastro",
  password_change_required: "/login/nova-senha",
} as const satisfies Record<AuthStatus, string>;

/**
 * Navegação completa (troca o documento). Ao entrar, a sessão acabou de mudar: o cache do roteador do Next foi montado
 * sem ela (a tela do login pré-carrega o /dashboard, que respondia "vá para o login"), e o Firefox reaproveitava essa
 * resposta, ficando no login depois de a senha conferir. Um objeto, para os testes trocarem o método.
 */
export const fullNavigation = {
  replace(href: string): void {
    window.location.replace(href);
  },
};

/** Os passos do login trocam de tela pelo roteador; a sessão aberta entra na área logada carregada do zero. */
export function navigateAuthStatus(status: AuthStatus, router: { replace: (href: string) => void }): void {
  if (status === "authenticated") fullNavigation.replace(routes.authenticated);
  else router.replace(routes[status]);
}
