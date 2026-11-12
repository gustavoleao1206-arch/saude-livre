// "Sem acesso" nas telas de administração: pela sessão (nenhum dado é buscado) e pela API
// (403 `access.forbidden` numa carga troca a página inteira por "sem acesso", sem as ações).
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { OrganizationPage } from "@/features/admin/organization";
import { UsersPage, UserDetailPage } from "@/features/admin/users";
import { RolesPage } from "@/features/admin/roles";
import { AuditPage } from "@/features/admin/audit";
import { SettingsPage } from "@/features/admin/settings";
import { installBrowserMocks } from "../browser-mocks";

const calls = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
// Toda chamada da fachada é registrada e recusada pela "API" com 403 access.forbidden.
vi.mock("@/features/admin/data", () => ({
  createAdminData: () =>
    new Proxy(
      {},
      {
        get: (_target, name) => () => {
          calls.list.push(String(name));
          return Promise.reject(new ProblemError(problemFromCode("access.forbidden")));
        },
      },
    ),
}));
// Configurações também lê os termos de consentimento pela fachada de pacientes: a mesma recusa.
vi.mock("@/features/patients/data", () => ({
  createPatientsData: () =>
    new Proxy(
      {},
      {
        get: (_target, name) => () => {
          calls.list.push(`patients.${String(name)}`);
          return Promise.reject(new ProblemError(problemFromCode("access.forbidden")));
        },
      },
    ),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  calls.list = [];
});
const mount = (profile: MockProfile, node: ReactNode) =>
  render(<SessionProvider session={getMockSession(profile)}>{node}</SessionProvider>);
const pages = [
  ["unidades", <OrganizationPage key="units" />, "Nova unidade"],
  ["usuarios", <UsersPage key="users" />, "Novo usuário"],
  ["usuarios/[id]", <UserDetailPage key="detail" id="10000000-0000-4000-8000-000000000004" />, "Redefinir senha"],
  ["papeis", <RolesPage key="roles" />, "Novo papel"],
  ["auditoria", <AuditPage key="audit" />, "Aplicar filtros"],
  ["configuracoes", <SettingsPage key="settings" />, "Salvar"],
] as const;

it.each(pages)("%s: sem a permissão na sessão, mostra 'sem acesso' e não chama a API", (_route, page) => {
  mount("recepcao", page);
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(calls.list).toEqual([]);
});

it.each(pages)("%s: 403 access.forbidden da API troca a página por 'sem acesso'", async (_route, page, action) => {
  mount("admin", page);
  // Estado final: só o aviso, sem as ações nem os filtros da área (a página inteira mudou).
  await waitFor(() => {
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
    expect(screen.queryByRole("button", { name: action })).not.toBeInTheDocument();
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
  });
  expect(calls.list.length).toBeGreaterThan(0);
  expect(screen.queryByText("Tentar novamente")).not.toBeInTheDocument();
});
