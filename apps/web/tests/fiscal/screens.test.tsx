import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import * as facade from "@/features/fiscal/data";
import { FiscalListPage } from "@/features/fiscal/list";
import { FiscalDetailPage } from "@/features/fiscal/detail";
import { FiscalSettingsPage } from "@/features/fiscal/settings";
import { SaleFiscalSection } from "@/features/fiscal/sale-section";
import { SaleDetailPage } from "@/features/sales/detail";
import { createFiscalMock, processFiscalQueue, getFiscalStore } from "@/mocks/fiscal/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { visibleNavigation } from "@/config/navigation";
import { installBrowserMocks } from "../browser-mocks";
import { admin, configured, paidSale, settingsInput, setup } from "./fixtures";
vi.mock("next/navigation", () => ({
  usePathname: () => "/fiscal",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  setup();
  window.history.replaceState(null, "", "/fiscal/configuracao");
});
function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
async function note(code = "040101") {
  const api = await configured(code);
  const d = await api.enqueue({ saleId: paidSale().id });
  processFiscalQueue(admin());
  return api.document(d.id);
}
it("lista, filtra, pagina e sinaliza a simulação", async () => {
  const d = await note();
  const db = getFiscalStore(admin());
  for (let i = 1; i <= 30; i++)
    db.documents.push(
      C.FiscalDocumentSchema.parse({
        ...d,
        id: `80000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        status: "rejected",
        number: String(i + 1),
      }),
    );
  mount(<FiscalListPage />);
  await screen.findByRole("button", { name: "Carregar mais" });
  expect(screen.getAllByText("Simulação — sem valor fiscal")).toHaveLength(30);
  await userEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
  await screen.findByText("31 registros carregados");
  expect(screen.queryByRole("button", { name: "Carregar mais" })).not.toBeInTheDocument();
  await userEvent.selectOptions(screen.getByLabelText("Situação"), "authorized");
  await screen.findByText("1 registro carregado");
  expect(within(screen.getByRole("table")).queryByText("Rejeitada")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Abrir nota 1 da venda/ })).toHaveAttribute("href", `/fiscal/${d.id}`);
  await userEvent.selectOptions(screen.getByLabelText("Situação"), "processing");
  await screen.findByText("Nenhum registro encontrado");
});
it("mostra os tributos, as alíquotas e a chave no detalhe", async () => {
  const d = await note();
  mount(<FiscalDetailPage id={d.id} />);
  await screen.findByText(d.accessKey!);
  expect(screen.getByText("ISS")).toBeVisible();
  expect(screen.getByText(/Alíquota 2,00%/)).toHaveTextContent("2,00");
  expect(screen.getByText(/Alíquota 0,90%/)).toBeVisible();
  expect(screen.getByText(/Alíquota 0,10%/)).toBeVisible();
  expect(screen.getByText("Simulação — sem valor fiscal")).toBeVisible();
  expect(screen.getByText("Tentativas")).toBeVisible();
});
it("reenvia a rejeitada e atualiza a fila", async () => {
  const d = await note("999999");
  const api = createFiscalMock(admin());
  await api.updateSettings(d.legalEntity.id, { ...settingsInput, version: 1 });
  mount(<FiscalDetailPage id={d.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Reenviar" }));
  await screen.findByText("Nota reenviada para a fila.");
  await screen.findByText("Na fila");
  expect(screen.queryByRole("button", { name: "Reenviar" })).not.toBeInTheDocument();
  processFiscalQueue(admin());
  await userEvent.click(screen.getByRole("button", { name: "Atualizar" }));
  await screen.findByText("Autorizada");
});
it("recusa motivo curto, mostra contador e registra o cancelamento", async () => {
  const d = await note();
  mount(<FiscalDetailPage id={d.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Cancelar nota" }));
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.type(dialog.getByLabelText("Motivo do cancelamento"), "curto");
  expect(dialog.getByText(/5\/255 caracteres/)).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar cancelamento" }));
  expect(dialog.getByLabelText("Motivo do cancelamento")).toHaveAttribute("aria-invalid", "true");
  expect((await createFiscalMock(admin()).document(d.id)).status).toBe("authorized");
  await userEvent.clear(dialog.getByLabelText("Motivo do cancelamento"));
  await userEvent.type(dialog.getByLabelText("Motivo do cancelamento"), "Venda emitida com dados incorretos");
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar cancelamento" }));
  await screen.findByText("Nota cancelada.");
  await screen.findByText("Venda emitida com dados incorretos");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
it("configuração exige campos ao ligar e salva os dados corrigidos", async () => {
  mount(<FiscalSettingsPage />);
  const toggle = (await screen.findAllByRole("switch"))[0]!;
  await userEvent.click(toggle);
  await userEvent.click(screen.getAllByRole("button", { name: "Salvar configuração" })[0]!);
  expect(screen.getAllByLabelText("Inscrição municipal")[0]).toHaveAttribute("aria-invalid", "true");
  expect(screen.getAllByLabelText("Código IBGE do município")[0]).toHaveAttribute("aria-invalid", "true");
  for (const [label, value] of [
    ["Inscrição municipal", "12345"],
    ["Código IBGE do município", "2704302"],
    ["Código de tributação nacional do serviço", "040101"],
    ["Descrição do serviço", "Serviço fictício de vacinação"],
  ])
    fireEvent.change(screen.getAllByLabelText(label!)[0]!, { target: { value } });
  await userEvent.click(screen.getAllByRole("button", { name: "Salvar configuração" })[0]!);
  await screen.findByText(/Configuração de .* salva/);
  await userEvent.click(screen.getByRole("tab", { name: /Certificado digital/ }));
  expect(screen.getAllByText("Nenhum certificado enviado. Necessário para o emissor nacional.")[0]).toBeVisible();
});
it("mostra o detalhe do erro junto ao campo e recarrega em conflito de versão", async () => {
  await configured();
  const api = createFiscalMock(admin());
  const update = vi.spyOn(api, "updateSettings").mockRejectedValueOnce(
    new ProblemError(
      problemFromCode("validation_failed", {
        errors: [{ path: "municipalRegistration", message: "Inscrição não reconhecida pelo município" }],
      }),
    ),
  );
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  mount(<FiscalSettingsPage />);
  await userEvent.click((await screen.findAllByRole("button", { name: "Salvar configuração" }))[0]!);
  expect(await screen.findByText("Inscrição não reconhecida pelo município")).toBeVisible();
  getFiscalStore(admin()).settings[0]!.version = 2;
  update.mockRestore();
  await userEvent.click(screen.getAllByRole("button", { name: "Salvar configuração" })[0]!);
  await screen.findByText(/A configuração foi alterada por outra pessoa/);
  await userEvent.click(screen.getAllByRole("button", { name: "Salvar configuração" })[0]!);
  await screen.findByText(/Configuração de .* salva/);
});
it("venda paga exibe prévia e explica emissão desligada", async () => {
  mount(<SaleDetailPage id={paidSale().id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Visualizar prévia da nota" }));
  expect(await screen.findByText(/A emissão não está configurada neste CNPJ/)).toBeVisible();
});
it("emite na venda e mantém as canceladas como histórico", async () => {
  const d = await note();
  const api = createFiscalMock(admin());
  await api.cancel(d.id, { reason: "Cancelamento fictício para substituição" });
  mount(<SaleFiscalSection sale={paidSale()} />);
  await userEvent.click(await screen.findByRole("button", { name: "Visualizar prévia da nota" }));
  await userEvent.click(await screen.findByRole("button", { name: "Emitir nota fiscal" }));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar emissão" }));
  await screen.findByText("Nota adicionada à fila de emissão.");
  await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  await screen.findByText("Na fila");
  expect(screen.getByRole("link", { name: "Ver detalhe da nota fiscal" })).toHaveAttribute(
    "href",
    expect.stringMatching(/^\/fiscal\//),
  );
  expect(screen.getByText("Notas canceladas")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Emitir nota" })).not.toBeInTheDocument();
});
it.each(["040101", "999999"])("leitor não vê ações na nota %s", async (code) => {
  const d = await note(code);
  const s = { ...admin(), permissions: ["fiscal.read"] as C.PermissionCode[], networkPermissions: [] };
  mount(<FiscalDetailPage id={d.id} />, s);
  await screen.findByText("Tentativas");
  expect(screen.queryByRole("button", { name: "Reenviar" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancelar nota" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Configuração fiscal" })).not.toBeInTheDocument();
});
it("sem escrita não emite; sem leitura não busca; configuração exige permissão de rede", async () => {
  const s = { ...admin(), permissions: ["fiscal.read"] as C.PermissionCode[], networkPermissions: [] };
  const { unmount } = mount(<SaleFiscalSection sale={paidSale()} />, s);
  await screen.findByText("Esta venda ainda não tem nota fiscal válida.");
  expect(screen.queryByRole("button", { name: "Emitir nota" })).not.toBeInTheDocument();
  unmount();
  const factory = vi.spyOn(facade, "createFiscalData");
  const noAccess = { ...s, permissions: ["fiscal.settings.manage"] as C.PermissionCode[] };
  mount(
    <>
      <SaleFiscalSection sale={paidSale()} />
      <FiscalSettingsPage />
    </>,
    noAccess,
  );
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(factory).not.toHaveBeenCalled();
});
it("troca de unidade remove a lista anterior e busca a unidade atual", async () => {
  const d = await note();
  const view = mount(<FiscalListPage />);
  await screen.findByText("1 registro carregado");
  view.rerender(
    <SessionProvider session={{ ...admin(), activeUnitId: admin().units[2]!.id }}>
      <FiscalListPage />
    </SessionProvider>,
  );
  await screen.findByText("Nenhum registro encontrado");
  expect(screen.queryByRole("link", { name: new RegExp(`Abrir nota ${d.number} da venda`) })).not.toBeInTheDocument();
});
it("menu Fiscal está ativo somente para quem pode ler", () => {
  expect(visibleNavigation(["fiscal.read"]).flatMap((g) => g.items)).toContainEqual(
    expect.objectContaining({ id: "fiscal", href: "/fiscal", status: "available" }),
  );
  expect(
    visibleNavigation([])
      .flatMap((g) => g.items)
      .some((i) => i.id === "fiscal"),
  ).toBe(false);
});
it("erro de listagem oferece recarga", async () => {
  const api = createFiscalMock(admin());
  vi.spyOn(api, "documents").mockRejectedValueOnce(new ProblemError(problemFromCode("fiscal.provider_unavailable")));
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  mount(<FiscalListPage />);
  await userEvent.click(await screen.findByRole("button", { name: "Recarregar" }));
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  expect(screen.getByText("Nenhum registro encontrado")).toBeVisible();
});

it("escrita da unidade ativa não permite cancelar nota de outra unidade", async () => {
  const d = await note();
  const session = {
    ...admin(),
    activeUnitId: admin().units[2]!.id,
    networkPermissions: ["fiscal.read"] as C.PermissionCode[],
  };
  mount(<FiscalDetailPage id={d.id} />, session);
  await screen.findByText("Autorizada");
  expect(screen.queryByRole("button", { name: "Cancelar nota" })).not.toBeInTheDocument();
});
