import { selectRecordAction } from "../components/record-action-test-utils";
// Pendências finais do M01 (Claude):
// - a tela de usuários busca os papéis concedíveis EM LOTE (GET /lookups/assignable-roles/by-unit):
//   no máximo uma chamada de papéis por carregamento de dados (antes, uma por unidade + rede);
// - o editor de papéis mostra no campo de permissões as recusas do PATCH /roles da revisão final
//   (403 `access.cannot_grant_permission` e 409 `access.last_admin`, com `errors` em `permissions`).
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { getMockSession } from "@/mocks/session";
import { resetAdminStore } from "@/mocks/admin/store";
import { UsersPage, UserDetailPage } from "@/features/admin/users";
import { RolesPage } from "@/features/admin/roles";
import { installBrowserMocks } from "../browser-mocks";

const ctl = vi.hoisted(() => ({
  /** Chamadas de papéis concedíveis feitas pela tela (rota e entradas pedidas). */
  roleCalls: [] as { fn: string; args: unknown[] }[],
  /** Substitui o `updateRole` do mock (recusas da API real). */
  updateRole: null as null | ((id: string, input: unknown) => Promise<unknown>),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
// Fachada fictícia (mesmas assinaturas da real), com as chamadas de papéis registradas.
vi.mock("@/features/admin/data", async () => {
  const mock = await import("@/mocks/admin/data");
  return {
    ...mock,
    createAdminData: (session: C.SessionContext) => {
      const api = mock.createAdminData(session, { latencyMs: 0 });
      return {
        ...api,
        assignableRoles: (...args: Parameters<typeof api.assignableRoles>) => {
          ctl.roleCalls.push({ fn: "assignableRoles", args });
          return api.assignableRoles(...args);
        },
        assignableRolesByUnit: (...args: Parameters<typeof api.assignableRolesByUnit>) => {
          ctl.roleCalls.push({ fn: "assignableRolesByUnit", args });
          return api.assignableRolesByUnit(...args);
        },
        updateRole: (id: string, input: C.UpdateRoleRequest) =>
          ctl.updateRole ? ctl.updateRole(id, input) : api.updateRole(id, input),
      };
    },
  };
});
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetAdminStore();
  ctl.roleCalls = [];
  ctl.updateRole = null;
});

const session = getMockSession("admin");
const mount = (node: ReactNode) => render(<SessionProvider session={session}>{node}</SessionProvider>);
/** O que a tela pede: a rede (`null`) e todas as unidades da sessão, numa chamada só. */
const everyEntry = [null, ...session.units.map((unit) => unit.id)];
const optionsOf = (label: string) => within(screen.getByLabelText(label)).getAllByRole("option");

describe("papéis concedíveis em lote na tela de usuários", () => {
  it("a lista carrega os papéis do filtro com uma chamada; o editor de criação, com mais uma", async () => {
    const user = userEvent.setup();
    mount(<UsersPage />);
    await waitFor(() => expect(optionsOf("Papel").length).toBeGreaterThan(1));
    expect(within(screen.getByLabelText("Papel")).getByRole("option", { name: "Recepção" })).toBeInTheDocument();
    expect(ctl.roleCalls).toEqual([{ fn: "assignableRolesByUnit", args: [everyEntry] }]);

    await user.click(screen.getByRole("button", { name: "Novo usuário" }));
    await waitFor(() => expect(optionsOf("Papel do vínculo 1").length).toBeGreaterThan(2));
    expect(ctl.roleCalls).toEqual([
      { fn: "assignableRolesByUnit", args: [everyEntry] },
      { fn: "assignableRolesByUnit", args: [everyEntry] },
    ]);
  });

  it("o detalhe do usuário carrega os papéis do editor de vínculos com uma chamada", async () => {
    mount(<UserDetailPage id="10000000-0000-4000-8000-000000000004" />);
    await screen.findByRole("heading", { name: "Davi Exemplo" });
    await waitFor(() => expect(optionsOf("Papel do vínculo 1").length).toBeGreaterThan(2));
    // Papel de unidade escolhido: as unidades vêm do mesmo lote (sem chamada por unidade).
    expect(optionsOf("Unidade do vínculo 1").length).toBeGreaterThan(1);
    expect(ctl.roleCalls).toEqual([{ fn: "assignableRolesByUnit", args: [everyEntry] }]);
  });
});

describe("editor de papéis: recusas do PATCH /roles no campo de permissões", () => {
  async function saveFirstRole(problem: C.Problem) {
    ctl.updateRole = () => Promise.reject(new ProblemError(problem));
    const user = userEvent.setup();
    mount(<RolesPage />);
    await screen.findByText("Administrador da rede");
    await selectRecordAction("Alterar");
    await user.click(await screen.findByRole("button", { name: "Salvar" }));
    return screen.getByRole("group", { name: "Permissões" });
  }

  it("403 access.cannot_grant_permission: a mensagem do campo fica junto da matriz, sem a do vínculo", async () => {
    const field = "Você só pode alterar papéis cujas permissões você tem na rede";
    const detail =
      "Este papel tem permissões que você não tem na rede. Só quem tem todas elas pode alterar as permissões dele.";
    const group = await saveFirstRole(
      problemFromCode("access.cannot_grant_permission", { detail, errors: [{ path: "permissions", message: field }] }),
    );
    const inField = await within(group).findByText(field);
    expect(inField).toBeVisible();
    expect(group).toHaveAttribute("aria-describedby", inField.id);
    expect(screen.getByText(detail)).toBeVisible();
    // O título do catálogo (concessão de VÍNCULO, campo `memberships`) não aparece no editor de papéis.
    expect(screen.queryByText(C.problemCodeInfo("access.cannot_grant_permission").message)).not.toBeInTheDocument();
  });

  it("403 sem detail: a mensagem do campo continua na matriz", async () => {
    const field = "Você só pode incluir permissões que você tem na rede";
    const group = await saveFirstRole(
      problemFromCode("access.cannot_grant_permission", { errors: [{ path: "permissions", message: field }] }),
    );
    expect(await within(group).findByText(field)).toBeVisible();
  });

  it("409 access.last_admin: mensagem do campo na matriz e detail como mensagem geral", async () => {
    const field = "Nenhum administrador ativo da rede ficaria com: Gerenciar configurações de segurança";
    const detail =
      "Só quem tem uma permissão na rede consegue incluí-la num papel ou concedê-la. Deixe outro administrador da " +
      "rede com ela antes de retirá-la deste papel.";
    const group = await saveFirstRole(
      problemFromCode("access.last_admin", { detail, errors: [{ path: "permissions", message: field }] }),
    );
    expect(await within(group).findByText(field)).toBeVisible();
    expect(screen.getByText(detail)).toBeVisible();
  });
});
