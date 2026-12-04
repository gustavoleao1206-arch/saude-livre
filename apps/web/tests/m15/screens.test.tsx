import { createRequire } from "node:module";
import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { LoginScreen } from "@/features/auth/components/login-screen";
import { BrandLogo } from "@/components/shell/brand-logo";
import { NetworkBrand } from "@/components/shell/network-brand";
import { BrandPage } from "@/features/admin/brand/page";
import { TenantExportPage } from "@/features/admin/tenant-export/page";
import { TenantLimitNotice, LimitNotice, withLimitMessage } from "@/features/admin/limits/notice";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { describeChanges } from "@/features/admin/audit-changes";
import { installBrowserMocks } from "../browser-mocks";
const calls = vi.hoisted(() => ({
  login: vi.fn(),
  select: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  brand: vi.fn(),
  updateBrand: vi.fn(),
  uploadLogo: vi.fn(),
  removeLogo: vi.fn(),
  listExports: vi.fn(),
  requestExport: vi.fn(),
  downloadExport: vi.fn(),
  save: vi.fn(),
  confirmExport: vi.fn(),
  cancelExport: vi.fn(),
  limits: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: calls.replace, refresh: calls.refresh }) }));
vi.mock("@/features/auth/data", () => ({ loginWithChoice: calls.login, selectLoginTenant: calls.select }));
vi.mock("@/features/admin/saas-data", async (original) => ({
  ...(await original<typeof import("@/features/admin/saas-data")>()),
  createSaasData: () => calls,
  saveTenantExport: calls.save,
}));
const hash = "a".repeat(64);
const settings: C.BrandSettings = {
  tenantName: "Rede Exemplo",
  displayName: null,
  logo: { contentType: "image/png", size: 2048, width: 320, height: 120, sha256: hash, url: "/api/v1/brand/logo?v=1" },
  domains: ["rede.example.test"],
  updatedAt: null,
};
const item = (status: C.TenantExportStatus = "ready", downloads = 0): C.TenantExport => ({
  id: "00000000-0000-4000-8000-000000000001",
  status,
  requested: { at: "2026-12-01T12:00:00Z", userId: null, name: "Administrador de teste" },
  expiresAt: "2026-12-04T12:00:00Z",
  readyAt: null,
  file: status === "ready" ? { name: "rede.zip", size: 4096, sha256: hash, tables: 12, rows: 320 } : null,
  downloads,
  maxDownloads: 5,
  lastDownloadAt: null,
  delivered: null,
  canceled: null,
  expiredAt: null,
});
const session = () => ({
  ...getMockSession(),
  permissions: [...getMockSession().permissions, "admin.data.export" as const],
});
function mount(children: ReactNode, allowed = true) {
  return render(
    <SessionProvider session={allowed ? session() : { ...session(), permissions: [] }}>{children}</SessionProvider>,
  );
}
const failure = (code: C.ProblemCode, detail?: string) => new ProblemError(problemFromCode(code, { detail }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.resetAllMocks();
  calls.brand.mockResolvedValue(settings);
  calls.updateBrand.mockResolvedValue(settings);
  calls.uploadLogo.mockResolvedValue({ ...settings, logo: { ...settings.logo!, sha256: "b".repeat(64) } });
  calls.removeLogo.mockResolvedValue({ ...settings, logo: null });
  calls.listExports.mockResolvedValue({ items: [item()] });
  calls.requestExport.mockResolvedValue(item("requested"));
  calls.cancelExport.mockResolvedValue(item("canceled"));
  calls.confirmExport.mockResolvedValue(item("delivered"));
  calls.limits.mockResolvedValue({
    activeUsers: { active: 9, max: 10, remaining: 1, near: true },
    units: { active: 2, max: 2, remaining: 0, near: true },
  });
});
afterEach(() => document.documentElement.classList.remove("dark"));
async function login() {
  fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "teste@example.test" } });
  fireEvent.change(screen.getByLabelText("Senha", { exact: true }), { target: { value: "SenhaDeTeste123!" } });
  fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
  await screen.findByRole("heading", { name: "Escolha a rede" });
}
function choice() {
  calls.login.mockResolvedValue({
    status: "tenant_selection_required",
    tenants: [
      { id: "b", name: "Rede B" },
      { id: "a", name: "Rede A" },
    ],
  });
}
it("lista redes na ordem da API, sem seleção prévia, e segue o status escolhido", async () => {
  choice();
  calls.select.mockResolvedValue({ status: "mfa_required" });
  render(<LoginScreen />);
  await login();
  const list = screen.getByRole("list", { name: "Redes disponíveis" });
  expect(
    within(list)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Rede B", "Rede A"]);
  expect(calls.select).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Rede A" }));
  expect(calls.select).toHaveBeenCalledWith("a");
  expect(calls.replace).toHaveBeenCalledWith("/login/mfa");
});
it("escolha vencida volta às credenciais e anuncia o problema", async () => {
  choice();
  calls.select.mockRejectedValue(failure("auth.login_choice_expired"));
  render(<LoginScreen />);
  await login();
  await userEvent.click(screen.getByRole("button", { name: "Rede B" }));
  expect(await screen.findByLabelText("E-mail")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(problemFromCode("auth.login_choice_expired").title);
  expect(screen.getByLabelText("Senha", { exact: true })).toHaveValue("");
});
it.each(["auth.tenant_suspended", "auth.account_disabled"] as const)("anuncia %s", async (code) => {
  calls.login.mockRejectedValue(failure(code));
  render(<LoginScreen />);
  fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "teste@example.test" } });
  fireEvent.change(screen.getByLabelText("Senha", { exact: true }), { target: { value: "SenhaDeTeste123!" } });
  fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(problemFromCode(code).title);
});
it.each([true, false])("demonstração = %s vem da marca do endereço", (demonstration) => {
  const { rerender } = render(
    <LoginScreen brand={{ tenant: { name: "Rede Exemplo", logoUrl: "/api/v1/public/brand/logo" }, demonstration }} />,
  );
  expect(!!screen.queryByText("Ambiente de demonstração · dados fictícios")).toBe(demonstration);
  // A marca da rede fica no cabeçalho do layout das telas de acesso, não dentro da tela.
  expect(screen.queryByText("Rede Exemplo")).not.toBeInTheDocument();
  rerender(<LoginScreen brand={{ tenant: null, demonstration }} />);
  expect(!!screen.queryByText("Ambiente de demonstração · dados fictícios")).toBe(demonstration);
});
it("NetworkBrand mostra o logotipo da mesma origem com o nome e recusa endereço externo", () => {
  const { rerender } = render(<NetworkBrand brand={{ name: "Rede Exemplo", logoUrl: "/api/v1/public/brand/logo" }} />);
  expect(screen.getByText("Rede Exemplo")).toBeVisible();
  expect(screen.getByAltText("")).toHaveAttribute("src", "/api/v1/public/brand/logo");
  rerender(<NetworkBrand brand={{ name: "Rede Exemplo", logoUrl: "//externo.test/logo.png" }} />);
  expect(screen.queryByAltText("")).not.toBeInTheDocument();
  expect(screen.getByText("Rede Exemplo")).toBeVisible();
});
it("BrandLogo usa o logotipo da rede; sem logotipo (ou com endereço externo), a marca da Saúde Livre", () => {
  const s = { ...session(), brand: { name: "Rede Exemplo", logoUrl: "/api/v1/brand/logo" } };
  const { rerender } = render(<BrandLogo session={s} />);
  expect(screen.getByRole("link", { name: "Rede Exemplo — início" })).toBeVisible();
  expect(screen.getByAltText("")).toHaveAttribute("src", s.brand.logoUrl);
  const saudeLivre = (file: string) => {
    expect(screen.getByRole("link", { name: "Saúde Livre CRM — início" })).toBeVisible();
    expect(decodeURIComponent(screen.getByAltText("").getAttribute("src")!)).toContain(file);
    expect(screen.queryByText("Rede Exemplo")).not.toBeInTheDocument();
  };
  rerender(<BrandLogo session={{ ...s, brand: { ...s.brand, logoUrl: null } }} compact />);
  saudeLivre("/brand/saude-livre-simbolo-branco.png");
  rerender(<BrandLogo session={{ ...s, brand: { ...s.brand, logoUrl: null } }} />);
  saudeLivre("/brand/saude-livre-marca-branca.png");
  rerender(<BrandLogo session={{ ...s, brand: { ...s.brand, logoUrl: "https://externo.test/logo.png" } }} />);
  saudeLivre("/brand/saude-livre-marca-branca.png");
});
it("marca: valida nome e arquivo, troca, remove a versão exibida e lista domínios", async () => {
  mount(<BrandPage />);
  expect(await screen.findByText("rede.example.test")).toBeVisible();
  const user = userEvent.setup({ applyAccept: false });
  fireEvent.change(screen.getByLabelText("Nome de exibição"), { target: { value: "A" } });
  await user.click(screen.getByRole("button", { name: "Salvar nome" }));
  expect(calls.updateBrand).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Nome de exibição"), { target: { value: "" } });
  await user.click(screen.getByRole("button", { name: "Salvar nome" }));
  expect(calls.updateBrand).toHaveBeenCalledWith({ displayName: null });
  await user.upload(screen.getByLabelText("Trocar"), new File(["svg"], "logo.svg", { type: "image/svg+xml" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Use um arquivo PNG, JPEG ou WebP.");
  expect(calls.uploadLogo).not.toHaveBeenCalled();
  await user.upload(
    screen.getByLabelText("Trocar"),
    new File([new Uint8Array(204801)], "grande.png", { type: "image/png" }),
  );
  expect(screen.getByRole("alert")).toHaveTextContent("200 KB");
  const file = new File(["png"], "logo.png", { type: "image/png" });
  await user.upload(screen.getByLabelText("Trocar"), file);
  expect(calls.uploadLogo).toHaveBeenCalledWith(file);
  await user.click(screen.getByRole("button", { name: "Remover" }));
  expect(calls.removeLogo).toHaveBeenCalledWith("b".repeat(64));
  expect(await screen.findByLabelText("Enviar logotipo")).toBeVisible();
});
it("mostra a recusa da API para logotipo", async () => {
  calls.uploadLogo.mockRejectedValue(failure("brand.logo_invalid", "Imagem recusada pela API."));
  mount(<BrandPage />);
  await userEvent.upload(await screen.findByLabelText("Trocar"), new File(["x"], "logo.png", { type: "image/png" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Imagem recusada pela API.");
});
it.each([BrandPage, TenantExportPage])("sem permissão não busca dados protegidos", (Page) => {
  mount(<Page />, false);
  expect(screen.getByText("Área do Administrador da rede.")).toBeVisible();
  expect(calls.brand).not.toHaveBeenCalled();
  expect(calls.listExports).not.toHaveBeenCalled();
});
it("pedir exige confirmação, prende/devolve foco e apresenta pedido já aberto", async () => {
  calls.listExports.mockResolvedValue({ items: [] });
  calls.requestExport.mockRejectedValue(failure("tenant_export.already_open"));
  mount(<TenantExportPage />);
  const user = userEvent.setup();
  const trigger = screen.getByRole("button", { name: "Pedir exportação completa" });
  await user.click(trigger);
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("dados pessoais e de saúde de todas as pessoas da rede");
  await user.tab();
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
  await user.click(within(dialog).getByRole("button", { name: "Confirmar" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(problemFromCode("tenant_export.already_open").title);
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
  calls.requestExport.mockResolvedValue(item("requested"));
  calls.listExports.mockResolvedValue({ items: [item("requested")] });
  await user.click(trigger);
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar" }));
  expect(await screen.findByText(C.TENANT_EXPORT_STATUS_LABELS.requested)).toBeVisible();
});
it("baixa, salva, mostra os dois hashes, copia e confirma somente após download", async () => {
  const file = { fileName: "rede.zip", sha256: hash, blob: new Blob(["zip"]) };
  calls.downloadExport.mockResolvedValue(file);
  mount(<TenantExportPage />);
  const user = userEvent.setup();
  const confirm = await screen.findByRole("button", { name: "Confirmar recebimento" });
  expect(confirm).toBeDisabled();
  calls.listExports.mockResolvedValue({ items: [item("ready", 1)] });
  await user.click(screen.getByRole("button", { name: "Baixar" }));
  expect(calls.save).toHaveBeenCalledWith(file);
  expect(await screen.findByText("SHA-256 recebido no download")).toBeVisible();
  expect(screen.getAllByText(hash)).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Copiar" }));
  expect(await screen.findByText("SHA-256 copiado.")).toBeVisible();
  await user.click(confirm);
  expect(screen.getByRole("dialog")).toHaveTextContent("O arquivo sai do servidor e não pode ser baixado de novo.");
  calls.listExports.mockResolvedValue({ items: [item("delivered", 1)] });
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar" }));
  expect(calls.confirmExport).toHaveBeenCalledWith(item().id);
  expect(await screen.findByText("Recebida")).toBeVisible();
});
it.each(["requested", "ready"] as const)("cancela exportação %s", async (status) => {
  calls.listExports.mockResolvedValue({ items: [item(status)] });
  mount(<TenantExportPage />);
  await userEvent.click(await screen.findByRole("button", { name: "Cancelar" }));
  calls.listExports.mockResolvedValue({ items: [item("canceled")] });
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar" }));
  expect(calls.cancelExport).toHaveBeenCalledWith(item().id);
  expect(await screen.findByText("Cancelada")).toBeVisible();
});
it.each(["delivered", "expired", "canceled"] as const)("situação %s não permite ações no arquivo", async (status) => {
  calls.listExports.mockResolvedValue({ items: [item(status)] });
  mount(<TenantExportPage />);
  expect(await screen.findByText(C.TENANT_EXPORT_STATUS_LABELS[status])).toBeVisible();
  expect(screen.queryByRole("button", { name: "Baixar" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancelar" })).not.toBeInTheDocument();
});
it("limite de downloads impede baixar e mantém confirmação disponível", async () => {
  calls.listExports.mockResolvedValue({ items: [item("ready", 5)] });
  mount(<TenantExportPage />);
  expect(await screen.findByRole("button", { name: "Baixar" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Confirmar recebimento" })).toBeEnabled();
  expect(screen.getByText("Downloads: 5 de 5")).toBeVisible();
});
it("consulta limites e anuncia uso e bloqueio; sem limite não exibe aviso", async () => {
  const view = mount(
    <>
      <TenantLimitNotice kind="activeUsers" />
      <TenantLimitNotice kind="units" />
    </>,
  );
  expect(await screen.findByText("A rede usa 9 de 10 usuários ativos.")).toBeVisible();
  expect(await screen.findByText(/Criar ou reativar está bloqueado/)).toBeVisible();
  expect(calls.limits).toHaveBeenCalledTimes(2);
  view.unmount();
  const { container } = render(
    <LimitNotice kind="units" usage={{ active: 100, max: null, near: false, remaining: null }} />,
  );
  expect(container).toBeEmptyDOMElement();
});
it.each(["tenant.user_limit_reached", "tenant.unit_limit_reached"] as const)(
  "preserva mensagem e detalhe de %s",
  async (code) => {
    await expect(withLimitMessage(Promise.reject(failure(code, "Uso: 10 de 10.")))).rejects.toThrow(
      `${problemFromCode(code).title} Uso: 10 de 10.`,
    );
  },
);
it("rótulos da auditoria da marca e da exportação são legíveis", () => {
  const rows = describeChanges({
    displayName: "Rede",
    contentType: "image/png",
    size: 1,
    width: 16,
    height: 16,
    sha256: hash,
    fileSize: 1024,
    tables: 2,
    rows: 9,
    download: 1,
    maxDownloads: 5,
    downloads: 2,
    previousStatus: "ready",
    expiresAt: "2026-12-04T12:00:00Z",
  });
  expect(rows.map((r) => r.label)).toEqual(
    expect.arrayContaining(["Nome de exibição", "SHA-256", "Tabelas", "Linhas", "Downloads"]),
  );
  expect(rows.find((r) => r.label === "Situação anterior")?.value).toBe("Pronta para baixar");
});
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (root: Element, options: unknown) => Promise<{ violations: unknown[] }>;
};
it.each(["claro", "escuro"])("axe estrutural nas telas novas, tema %s", async (theme) => {
  document.documentElement.classList.toggle("dark", theme === "escuro");
  for (const Page of [BrandPage, TenantExportPage]) {
    const view = mount(<Page />);
    await screen.findByText(Page === BrandPage ? "Endereços" : "rede.zip");
    expect((await axe.run(view.container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
    view.unmount();
  }
  choice();
  const view = render(<LoginScreen brand={{ tenant: { name: "Rede", logoUrl: null }, demonstration: false }} />);
  await login();
  expect((await axe.run(view.container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
});

it("falha no download anuncia a mensagem e não salva o arquivo", async () => {
  calls.downloadExport.mockRejectedValue(failure("tenant_export.download_limit_reached"));
  mount(<TenantExportPage />);
  await userEvent.click(await screen.findByRole("button", { name: "Baixar" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    problemFromCode("tenant_export.download_limit_reached").title,
  );
  expect(calls.save).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Confirmar recebimento" })).toBeDisabled();
});
it("hash diferente é anunciado e impede confirmar recebimento", async () => {
  calls.downloadExport.mockResolvedValue({ fileName: "rede.zip", sha256: "b".repeat(64), blob: new Blob(["zip"]) });
  mount(<TenantExportPage />);
  await screen.findByText("rede.zip");
  calls.listExports.mockResolvedValue({ items: [item("ready", 1)] });
  await userEvent.click(screen.getByRole("button", { name: "Baixar" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Os valores são diferentes.");
  expect(screen.getByRole("button", { name: "Confirmar recebimento" })).toBeDisabled();
});
