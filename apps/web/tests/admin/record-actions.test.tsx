import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { resetAdminStore, adminStore } from "@/mocks/admin/store";
import { createAdminData as mockApi } from "@/mocks/admin/data";
import * as facade from "@/features/admin/data";
import { OrganizationPage } from "@/features/admin/organization";
import { RolesPage } from "@/features/admin/roles";
import { UsersPage, UserDetailPage } from "@/features/admin/users";
import { installBrowserMocks } from "../browser-mocks";
import { selectRecordAction } from "../components/record-action-test-utils";
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams() }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetAdminStore();
});
function mount(node: React.ReactNode, api = mockApi(getMockSession(), { latencyMs: 0 })) {
  vi.spyOn(facade, "createAdminData").mockReturnValue(api);
  render(<SessionProvider session={getMockSession()}>{node}</SessionProvider>);
  return api;
}
it.each(["units", "entities"] as const)("%s confirma inativação pela fachada", async (kind) => {
  const api = mockApi(getMockSession(), { latencyMs: 0 });
  const row = kind === "units" ? adminStore.units[0]! : adminStore.entities[0]!;
  const spy = vi
    .spyOn(api, kind === "units" ? "setUnitStatus" : "setLegalEntityStatus")
    .mockResolvedValue(row as never);
  mount(<OrganizationPage />, api);
  if (kind === "entities") await userEvent.click(screen.getByRole("tab", { name: "Pessoas jurídicas (CNPJ)" }));
  await selectRecordAction("Excluir");
  expect(screen.getByRole("dialog")).toHaveTextContent("continua no histórico");
  expect(spy).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  await waitFor(() => expect(spy).toHaveBeenCalledWith(row.id, "inactive"));
});
it.each(["system", "members", "empty"])("papel: regra de exclusão %s", async (kind) => {
  const api = mockApi(getMockSession(), { latencyMs: 0 });
  const role = (await api.listRoles()).items[0]!;
  role.isSystem = kind === "system";
  role.memberCount = kind === "members" ? 1 : 0;
  vi.spyOn(api, "listRoles").mockResolvedValue({ items: [role] });
  const remove = vi.spyOn(api, "deleteRole").mockResolvedValue(undefined);
  mount(<RolesPage />, api);
  await userEvent.click(await screen.findByRole("button", { name: `Ações: ${role.name}` }));
  expect(screen.getByRole("menuitem", { name: "Alterar" })).toHaveAttribute("aria-disabled", "false");
  const item = screen.getByRole("menuitem", { name: "Excluir" });
  if (kind !== "empty") {
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveAccessibleDescription(
      kind === "system"
        ? "Papéis do sistema não podem ser excluídos."
        : "Remova os usuários deste papel antes de excluir.",
    );
    await userEvent.click(item);
    expect(remove).not.toHaveBeenCalled();
  } else {
    await userEvent.click(item);
    expect(screen.getByRole("dialog")).toHaveTextContent("não pode ser desfeita");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith(role.id));
  }
});
it.each([false, true])("usuário inativa pela lista e pelo cabeçalho, detalhe=%s", async (detail) => {
  const api = mockApi(getMockSession(), { latencyMs: 0 });
  const user = (await api.listUsers()).items[0]!;
  const spy = vi.spyOn(api, "setUserStatus").mockResolvedValue(user);
  mount(detail ? <UserDetailPage id={user.id} /> : <UsersPage />, api);
  if (detail) await userEvent.click(await screen.findByRole("button", { name: "Excluir" }));
  else await selectRecordAction("Excluir", `Ações: ${user.name}`);
  expect(screen.getByRole("dialog")).toHaveTextContent("sessões serão encerradas");
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  await waitFor(() => expect(spy).toHaveBeenCalledWith(user.id, "disabled"));
});
