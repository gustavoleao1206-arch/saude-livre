import { selectRecordAction } from "../components/record-action-test-utils";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { adminStore as db, mockId, resetAdminStore } from "@/mocks/admin/store";
import { createAdminData } from "@/mocks/admin/data";
import { OrganizationPage } from "@/features/admin/organization";
import { UserBadges, UsersPage, UserDetailPage } from "@/features/admin/users";
import { RolesPage } from "@/features/admin/roles";
import { AuditPage } from "@/features/admin/audit";
import { SettingsPage } from "@/features/admin/settings";
import { TemporaryPasswordDialog } from "@/features/admin/components/temporary-password";
import { MembershipEditor } from "@/features/admin/components/memberships";
import { PermissionMatrix } from "@/features/admin/components/permission-matrix";
import { ConfirmAction, ContractForm } from "@/features/admin/components/shared";
import { Controller } from "react-hook-form";
import { installBrowserMocks } from "../browser-mocks";
const mock = vi.hoisted(() => ({ profile: "admin" as MockProfile }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
// A sessão do shell vem do servidor (GET /me); aqui, a sessão fictícia do perfil do teste.
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
// As telas usam a fachada FICTÍCIA (mesmas assinaturas da camada real, que chama a API).
vi.mock("@/features/admin/data", () => import("@/mocks/admin/data"));
vi.mock("@/features/applications/data", () => import("@/mocks/applications/data"));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetAdminStore();
  mock.profile = "admin";
});
const mount = (node: React.ReactNode) =>
  render(<SessionProvider session={getMockSession(mock.profile)}>{node}</SessionProvider>);
const message = (code: C.ProblemCode) => C.problemCodeInfo(code).message;
async function confirm(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(screen.getByRole("button", { name: label }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar" }));
}

describe("Componentes administrativos", () => {
  it("exibe a senha uma vez, impede Escape e exige confirmação", async () => {
    function Harness() {
      const [secret, setSecret] = useState<C.TemporaryPassword | undefined>({
        temporaryPassword: "Demo-senha-provisoria",
        expiresAt: "2026-11-09T10:00:00Z",
      });
      return secret ? (
        <TemporaryPasswordDialog credentials={secret} onClose={() => setSecret(undefined)} />
      ) : (
        <p>Concluído</p>
      );
    }
    const user = userEvent.setup();
    const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<Harness />);
    expect(screen.getByText("Demo-senha-provisoria")).toBeVisible();
    expect(screen.getByRole("button", { name: "Concluir" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Copiar senha" }));
    expect(clipboard).toHaveBeenCalledWith("Demo-senha-provisoria");
    await user.click(screen.getByLabelText("Anotei a senha"));
    await user.click(screen.getByRole("button", { name: "Concluir" }));
    expect(screen.queryByText("Demo-senha-provisoria")).not.toBeInTheDocument();
    expect(screen.getByText("Concluído")).toBeVisible();
  });
  it("oculta unidade para papel de rede e valida duplicidade pelo contrato", async () => {
    const submit = vi.fn();
    const user = userEvent.setup();
    mount(
      <ContractForm
        schema={C.ReplaceMembershipsRequestSchema}
        defaults={{ memberships: [{ roleId: "", unitId: "" }] }}
        fields={[]}
        submit={submit}
      >
        {(form) => (
          <Controller
            control={form.control}
            name="memberships"
            render={({ field }) => <MembershipEditor value={field.value} onChange={field.onChange} />}
          />
        )}
      </ContractForm>,
    );
    await screen.findByRole("option", { name: "Administrador da rede" }, { timeout: 2000 });
    await user.selectOptions(screen.getByLabelText("Papel do vínculo 1"), mockId(4, 1));
    expect(screen.queryByLabelText("Unidade do vínculo 1")).not.toBeInTheDocument();
    expect(screen.getByText("Todas as unidades")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Adicionar vínculo" }));
    await user.selectOptions(screen.getByLabelText("Papel do vínculo 2"), mockId(4, 1));
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Vínculo repetido")).toBeVisible();
    expect(submit).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Remover vínculo 2" }));
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    expect(submit).toHaveBeenCalledWith({ memberships: [{ roleId: mockId(4, 1), unitId: null }] });
  });
  it("desabilita networkOnly na matriz de unidade", () => {
    render(<PermissionMatrix catalog={[...C.PERMISSION_CATALOG]} scope="unit" value={[]} onChange={vi.fn()} />);
    expect(screen.getByRole("checkbox", { name: /Gerenciar papéis e permissões/ })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /Gerenciar usuários e vínculos/ })).toBeEnabled();
    // Uma por permissão só de rede do catálogo (M01: 4; M03/M04 acrescentou catálogo, recolhimento e fornecedores).
    expect(screen.getAllByText(/indisponível neste escopo/)).toHaveLength(C.NETWORK_ONLY_PERMISSION_CODES.length);
  });
});

describe("Regras apresentadas na interface", () => {
  it.each([
    [{ mfaEnrolled: true, mfaRequired: true }, "MFA ativo", "success", true],
    [{ mfaEnrolled: true, mfaRequired: false }, "MFA ativo", "success", false],
    [{ mfaEnrolled: false, mfaRequired: true }, "MFA pendente", "warning", true],
    // Papel sem permissão sensível (ex.: Recepção): o MFA é opcional, nunca "pendente".
    [{ mfaEnrolled: false, mfaRequired: false }, "MFA opcional", "neutral", false],
  ] as const)("selo de MFA de %o: %s", (mfa, label, tone, required) => {
    render(<UserBadges user={{ ...db.users[0]!, ...mfa }} />);
    expect(screen.getByText(label)).toHaveAttribute("data-tone", tone);
    expect(!!screen.queryByText("MFA obrigatório")).toBe(required);
    if (!mfa.mfaRequired) expect(screen.queryByText("MFA pendente")).not.toBeInTheDocument();
  });
  it("mostra CNPJ duplicado no campo e preserva máscara alfanumérica", async () => {
    const user = userEvent.setup();
    mount(<OrganizationPage />);
    await user.click(screen.getByRole("tab", { name: "Pessoas jurídicas (CNPJ)" }));
    await user.click(screen.getByRole("button", { name: "Novo CNPJ" }));
    await user.type(screen.getByLabelText("CNPJ"), db.entities[1]!.cnpj.toLowerCase());
    expect(screen.getByLabelText("CNPJ")).toHaveValue(C.formatCnpj(db.entities[1]!.cnpj));
    await user.type(screen.getByLabelText("Razão social"), "Duplicado Demo");
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(screen.getByLabelText("CNPJ")).toHaveAccessibleDescription(
        expect.stringContaining(message("organization.cnpj_duplicate")),
      ),
    );
  });
  it.each(["organization.unit_code_duplicate", "organization.legal_entity_inactive"] as const)(
    "mostra %s ao criar unidade",
    async (code) => {
      if (code === "organization.legal_entity_inactive") db.entities[0]!.status = "inactive";
      const user = userEvent.setup();
      mount(<OrganizationPage />);
      await user.click(screen.getByRole("button", { name: "Nova unidade" }));
      await screen.findByRole("option", { name: /11.222.333/ });
      await user.selectOptions(screen.getByLabelText("Pessoa jurídica (CNPJ)"), mockId(3, 1));
      await user.type(screen.getByLabelText("Nome da unidade"), "Demo Unidade");
      await user.type(screen.getByLabelText("Código"), "MCZ-01");
      await user.type(screen.getByLabelText("Cidade"), "Maceió");
      await user.click(screen.getByRole("button", { name: "Salvar" }));
      expect((await screen.findAllByText(message(code))).length).toBeGreaterThan(0);
    },
  );
  it("mostra e-mail duplicado ao criar usuário", async () => {
    const user = userEvent.setup();
    mount(<UsersPage />);
    await user.click(screen.getByRole("button", { name: "Novo usuário" }));
    await user.type(screen.getByLabelText("Nome completo"), "Duplicado Demo");
    await user.type(screen.getByLabelText("E-mail"), "marina@example.test");
    await screen.findByRole("option", { name: "Auditor" }, { timeout: 2000 });
    await user.selectOptions(screen.getByLabelText("Papel do vínculo 1"), mockId(4, 7));
    await user.click(screen.getByRole("button", { name: "Criar usuário" }));
    await waitFor(() =>
      expect(screen.getByLabelText("E-mail")).toHaveAccessibleDescription(message("identity.email_duplicate")),
    );
  });
  it("protege último administrador e próprios vínculos na tela de detalhe", async () => {
    const user = userEvent.setup();
    mount(<UserDetailPage id={mockId(1, 1)} />);
    await screen.findByRole("heading", { name: "Marina Exemplo" });
    await user.click(screen.getByRole("button", { name: "Salvar vínculos" }));
    expect((await screen.findAllByText(message("access.cannot_edit_own_memberships"))).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Excluir" }));
    await user.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
    expect(await screen.findByText(message("access.last_admin"))).toBeVisible();
  });
  it("mostra contenção de gerente no detalhe de alvo com vínculo de rede", async () => {
    mock.profile = "gerente";
    db.users[0]!.memberships.push({ ...db.users[1]!.memberships[0]!, id: crypto.randomUUID() });
    const user = userEvent.setup();
    mount(<UserDetailPage id={mockId(1, 1)} />);
    await screen.findByRole("heading", { name: "Marina Exemplo" });
    await confirm(user, "Redefinir senha");
    expect(await screen.findByText(message("access.cannot_manage_target"))).toBeVisible();
  });
  it.each(["access.network_only_permission", "role.in_use", "role.system_immutable"] as const)(
    "apresenta erro do mock %s no diálogo da ação",
    async (code) => {
      const api = createAdminData(getMockSession());
      let action: () => Promise<unknown>;
      if (code === "access.network_only_permission")
        action = () => api.updateRole(mockId(4, 4), { permissions: ["admin.audit.read"] });
      else if (code === "role.system_immutable") action = () => api.updateRole(mockId(4, 4), { name: "Renomeado" });
      else {
        db.roles[3]!.isSystem = false;
        action = () => api.deleteRole(mockId(4, 4));
      }
      const user = userEvent.setup();
      render(
        <ConfirmAction
          label="Aplicar alteração"
          description="Confirme a operação de teste."
          action={action}
          onDone={vi.fn()}
        />,
      );
      await confirm(user, "Aplicar alteração");
      expect(await screen.findByText(message(code))).toBeVisible();
    },
  );
  it("bloqueia a edição do nome e exclusão de papel do sistema", async () => {
    const user = userEvent.setup();
    mount(<RolesPage />);
    await screen.findByText("Administrador da rede");
    await user.click(screen.getAllByRole("button", { name: /^Ações:/ })[0]!);
    expect(screen.getByRole("menuitem", { name: "Excluir" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "Excluir" })).toHaveAccessibleDescription(
      "Papéis do sistema não podem ser excluídos.",
    );
    await user.keyboard("{Escape}");
    await selectRecordAction("Alterar");
    expect(screen.queryByLabelText("Nome do papel")).not.toBeInTheDocument();
    expect(await screen.findByText(/nome e a descrição deste papel do sistema são protegidos/)).toBeVisible();
  });
  it("valida período máximo da auditoria na tela", async () => {
    const user = userEvent.setup();
    mount(<AuditPage />);
    await user.type(screen.getByLabelText("De", { exact: true }), "2020-01-01");
    await user.type(screen.getByLabelText("Até", { exact: true }), "2026-01-01");
    await user.click(screen.getByRole("button", { name: "Aplicar filtros" }));
    expect(await screen.findByText("O período deve ter no máximo 366 dias")).toBeVisible();
  });
  it("valida configurações cruzadas e salva valores válidos", async () => {
    const user = userEvent.setup();
    mount(<SettingsPage />);
    const idle = await screen.findByLabelText("Inatividade da sessão (min)");
    await user.clear(idle);
    await user.type(idle, "120");
    const max = screen.getByLabelText("Duração máxima da sessão (h)");
    await user.clear(max);
    await user.type(max, "1");
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    expect(
      (await screen.findAllByText("A inatividade não pode passar da duração máxima da sessão")).length,
    ).toBeGreaterThan(0);
    await user.clear(max);
    await user.type(max, "4");
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Alterações salvas.")).toBeVisible();
    expect(db.settings.sessionMaxHours).toBe(4);
  });
  it("redefine senha e limpa a credencial ao concluir", async () => {
    const user = userEvent.setup();
    mount(<UserDetailPage id={mockId(1, 4)} />);
    await screen.findByRole("heading", { name: "Davi Exemplo" });
    await confirm(user, "Redefinir senha");
    const dialog = await screen.findByRole("dialog", { name: "Senha provisória" });
    expect(within(dialog).getByText(/Demo-/)).toBeVisible();
    await user.click(screen.getByLabelText("Anotei a senha"));
    await user.click(screen.getByRole("button", { name: "Concluir" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Redefinir senha" })).toHaveFocus());
  });
  it.each([
    <OrganizationPage key="units" />,
    <UsersPage key="users" />,
    <UserDetailPage key="detail" id={mockId(1, 1)} />,
    <RolesPage key="roles" />,
    <AuditPage key="audit" />,
    <SettingsPage key="settings" />,
  ])("nega acesso nas seis telas sem permissão", (page) => {
    mock.profile = "recepcao";
    mount(page);
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  });
});

it("cria papel, limpa permissões exclusivas ao trocar escopo e atualiza lista", async () => {
  const user = userEvent.setup();
  mount(<RolesPage />);
  await user.click(screen.getByRole("button", { name: "Novo papel" }));
  await user.type(await screen.findByLabelText("Nome do papel"), "Consulta Demo");
  await user.selectOptions(screen.getByLabelText("Escopo"), "network");
  await user.click(screen.getByRole("checkbox", { name: /Gerenciar papéis e permissões/ }));
  await user.selectOptions(screen.getByLabelText("Escopo"), "unit");
  expect(screen.getByRole("checkbox", { name: /Gerenciar papéis e permissões/ })).not.toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: "Ver o painel inicial" }));
  await user.click(screen.getByRole("button", { name: "Criar papel" }));
  expect(await screen.findByText("Consulta Demo")).toBeVisible();
  expect(db.roles.find((r) => r.name === "Consulta Demo")?.permissions).toEqual(["dashboard.view"]);
});
it("cria usuário e elimina a senha da tela depois da confirmação", async () => {
  const user = userEvent.setup();
  mount(<UsersPage />);
  await user.click(screen.getByRole("button", { name: "Novo usuário" }));
  await user.type(screen.getByLabelText("Nome completo"), "Pessoa Nova Demo");
  await user.type(screen.getByLabelText("E-mail"), "nova@example.test");
  await screen.findByRole("option", { name: "Auditor" }, { timeout: 2000 });
  await user.selectOptions(screen.getByLabelText("Papel do vínculo 1"), mockId(4, 7));
  await user.click(screen.getByRole("button", { name: "Criar usuário" }));
  const dialog = await screen.findByRole("dialog", { name: "Senha provisória" });
  expect(within(dialog).getByText(/Demo-/)).toBeVisible();
  await user.click(screen.getByLabelText("Anotei a senha"));
  await user.click(screen.getByRole("button", { name: "Concluir" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole("button", { name: "Novo usuário" })).toHaveFocus());
  await user.type(screen.getByLabelText("Buscar usuários"), "Pessoa Nova Demo");
  expect(await screen.findByRole("link", { name: "Pessoa Nova Demo" })).toBeVisible();
  expect(screen.queryByText(/Demo-[a-f0-9]/)).not.toBeInTheDocument();
});
it("cria CNPJ e unidade e reflete o cadastro nas tabelas", async () => {
  const user = userEvent.setup();
  mount(<OrganizationPage />);
  await user.click(screen.getByRole("tab", { name: "Pessoas jurídicas (CNPJ)" }));
  await user.click(screen.getByRole("button", { name: "Novo CNPJ" }));
  await user.type(screen.getByLabelText("CNPJ"), "AB123456000110");
  await user.type(screen.getByLabelText("Razão social"), "Empresa Nova Demo");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(screen.getByText("Empresa Nova Demo")).toBeVisible());
  await user.click(screen.getByRole("tab", { name: "Unidades" }));
  await user.click(screen.getByRole("button", { name: "Nova unidade" }));
  const option = await screen.findByRole("option", { name: /Empresa Nova Demo/ });
  await user.selectOptions(screen.getByLabelText("Pessoa jurídica (CNPJ)"), option);
  await user.type(screen.getByLabelText("Nome da unidade"), "Unidade Nova Demo");
  await user.type(screen.getByLabelText("Código"), "NOVA-01");
  await user.type(screen.getByLabelText("Cidade"), "Maceió");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(screen.getByText("Unidade Nova Demo")).toBeVisible());
});

it("usuários têm uma busca e percorrem os cursores até o fim, voltando e reiniciando ao filtrar", async () => {
  const api = createAdminData(getMockSession());
  const first = await api.listUsers({ limit: 10 });
  const second = await api.listUsers({ limit: 10, cursor: first.nextCursor! });
  const third = await api.listUsers({ limit: 10, cursor: second.nextCursor! });
  const user = userEvent.setup();
  mount(<UsersPage />);
  await screen.findByRole("link", { name: first.items[0]!.name });
  expect(screen.getAllByRole("textbox")).toHaveLength(1);
  expect(screen.getByRole("textbox", { name: "Buscar usuários" })).toBeVisible();
  expect(screen.getAllByRole("navigation", { name: "Paginação da tabela" })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Página anterior" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(screen.getByRole("button", { name: "Próxima página" })).toBeDisabled();
  await screen.findByRole("link", { name: second.items[0]!.name });
  expect(screen.queryByRole("link", { name: first.items[0]!.name })).not.toBeInTheDocument();
  expect(screen.getByText("Página 2")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Próxima página" }));
  await screen.findByRole("link", { name: third.items[0]!.name });
  expect(within(screen.getByRole("region", { name: "Usuários da rede" })).getAllByRole("link")).toHaveLength(
    third.items.length,
  );
  expect(screen.getByRole("button", { name: "Próxima página" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Página anterior" }));
  await screen.findByRole("link", { name: second.items[0]!.name });
  expect(screen.getByText("Página 2")).toBeVisible();
  await user.type(screen.getByLabelText("Buscar usuários"), first.items[0]!.email);
  await screen.findByRole("link", { name: first.items[0]!.name });
  expect(screen.getByText("Página 1")).toBeVisible();
  expect(screen.getByRole("button", { name: "Página anterior" })).toBeDisabled();
  expect(within(screen.getByRole("region", { name: "Usuários da rede" })).getAllByRole("link")).toHaveLength(1);
});

it("auditoria usa cursor, volta ao lote anterior e reinicia ao aplicar filtros", async () => {
  const api = createAdminData(getMockSession());
  const first = await api.listAuditEvents({ limit: 10 });
  const second = await api.listAuditEvents({ limit: 10, cursor: first.nextCursor! });
  const user = userEvent.setup();
  mount(<AuditPage />);
  const table = await screen.findByRole("region", { name: "Eventos de auditoria" });
  expect(screen.queryByRole("textbox", { name: "Buscar em Eventos de auditoria" })).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Buscar autor" })).toBeVisible();
  const expectedLabels = (items: C.AuditEvent[]) => items.map((item) => item.entityLabel);
  const visibleLabels = () =>
    within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[6]!.textContent);
  expect(visibleLabels()).toEqual(expectedLabels(first.items));
  await user.click(screen.getByRole("button", { name: "Próxima página" }));
  await waitFor(() => expect(table).toHaveAttribute("aria-busy", "false"));
  expect(visibleLabels()).toEqual(expectedLabels(second.items));
  expect(screen.getByText("Página 2")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Página anterior" }));
  await waitFor(() => expect(table).toHaveAttribute("aria-busy", "false"));
  expect(visibleLabels()).toEqual(expectedLabels(first.items));
  await user.click(screen.getByRole("button", { name: "Próxima página" }));
  await waitFor(() => expect(table).toHaveAttribute("aria-busy", "false"));
  await user.selectOptions(screen.getByLabelText("Ação", { exact: true }), "auth.login_succeeded");
  await user.click(screen.getByRole("button", { name: "Aplicar filtros" }));
  await screen.findByRole("region", { name: "Eventos de auditoria" });
  expect(screen.getByText("Página 1")).toBeVisible();
  expect(screen.getByRole("button", { name: "Página anterior" })).toBeDisabled();
});

it("unidades, CNPJs e papéis exibem apenas uma busca contextual", async () => {
  const user = userEvent.setup();
  const { unmount } = mount(<OrganizationPage />);
  await screen.findByRole("region", { name: "Unidades cadastradas" });
  expect(screen.getAllByRole("textbox")).toHaveLength(1);
  expect(screen.getByPlaceholderText("Buscar unidade por nome ou código")).toBeVisible();
  await user.click(screen.getByRole("tab", { name: "Pessoas jurídicas (CNPJ)" }));
  await screen.findByRole("region", { name: "Pessoas jurídicas cadastradas" });
  expect(screen.getAllByRole("textbox")).toHaveLength(1);
  expect(screen.getByPlaceholderText("Buscar pessoa jurídica por nome ou CNPJ")).toBeVisible();
  unmount();
  mount(<RolesPage />);
  await screen.findByRole("region", { name: "Papéis da rede" });
  expect(screen.getAllByRole("textbox")).toHaveLength(1);
  expect(screen.getByPlaceholderText("Buscar papel por nome")).toBeVisible();
});
