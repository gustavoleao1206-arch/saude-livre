// Nota de teste na Produção Restrita, na aba Integrações (0.80.0, ADR-0049 §4.11): só dados fictícios.
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import * as facade from "@/features/fiscal/data";
import { FiscalSettingsPage } from "@/features/fiscal/settings";
import { createFiscalMock, getFiscalStore } from "@/mocks/fiscal/data";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";
import { admin, certificateInput, nationalInput, paidSale, settingsInput, setup } from "./fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/fiscal",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
  saveFiscalFile: vi.fn(),
}));
vi.mock("@/features/admin/data", async () => ({
  createAdminData: (await import("@/mocks/admin/data")).createAdminData,
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  setup();
  window.history.replaceState(null, "", "/fiscal/configuracao?aba=integracoes");
});

const id = () => paidSale().legalEntityId;

async function prepare({ certificate = true, national = {} as Partial<C.FiscalNationalSettingsUpdate> } = {}) {
  const api = createFiscalMock(admin());
  if (certificate) await api.uploadCertificate(id(), certificateInput);
  await api.updateSettings(id(), {
    ...settingsInput,
    national: { ...nationalInput, environment: "disabled", nbsCode: "123019900", ...national },
  });
  const settings = api.settings;
  vi.spyOn(api, "settings").mockImplementation(async () => ({
    items: (await settings()).items.filter((s) => s.legalEntityId === id()),
  }));
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  return { api, send: vi.spyOn(api, "sendNationalTest") };
}
const mount = () =>
  render(
    <SessionProvider session={admin()}>
      <FiscalSettingsPage />
    </SessionProvider>,
  );
const openButton = () => screen.findByRole("button", { name: "Enviar nota de teste" });
async function confirm() {
  await userEvent.click(await openButton());
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Enviar agora" }));
}
const result = () => screen.findByRole("group", { name: "Resultado do teste" });

it("só envia depois de confirmar, mostra a nota aceita e baixa o XML; a configuração não muda", async () => {
  const { api, send } = await prepare();
  const before = (await api.settings()).items[0];
  mount();
  await userEvent.click(await openButton());
  expect(screen.getByRole("dialog")).toHaveTextContent("Não tem valor fiscal");
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
  expect(send).not.toHaveBeenCalled();
  await confirm();
  expect(send).toHaveBeenCalledExactlyOnceWith(id());
  const answer = await result();
  expect(answer).toHaveTextContent("Aceita");
  expect(answer).toHaveTextContent("123 / 1");
  await waitFor(() => expect(answer.parentElement).toHaveFocus());
  await userEvent.click(within(answer).getByRole("button", { name: "Baixar XML do teste" }));
  expect(vi.mocked(facade.saveFiscalFile).mock.calls[0]![0].fileName).toMatch(/^teste-DPS\d{7}2.+\.xml$/);
  expect((await api.settings()).items[0]).toEqual(before);
});

it("recusa só da E0039: mostra o código e manda pedir a liberação à prefeitura", async () => {
  await prepare();
  const municipality = { code: "E0039", message: "Município não aceita os emissores públicos.", detail: null };
  getFiscalStore(admin()).nationalTestAnswers[id()] = [municipality];
  mount();
  await confirm();
  expect(await result()).toHaveTextContent("Recusada");
  expect(await result()).toHaveTextContent("Peça a liberação à prefeitura");
  expect(await result()).toHaveTextContent("E0039: Município não aceita os emissores públicos.");
  // Com outro erro junto, o problema já não é só o município.
  getFiscalStore(admin()).nationalTestAnswers[id()] = [
    municipality,
    { code: "E0310", message: "Código inexistente.", detail: "cTribNac" },
  ];
  await confirm();
  expect(await result()).toHaveTextContent("E0310: Código inexistente.");
  expect(await result()).toHaveTextContent("123 / 2");
  expect(await result()).not.toHaveTextContent("Peça a liberação à prefeitura");
});

it("recusa só da E0037: diz que o município ainda não aderiu ao convênio", async () => {
  await prepare();
  getFiscalStore(admin()).nationalTestAnswers[id()] = [
    { code: "E0037", message: "Município inexistente no cadastro de convênio.", detail: null },
  ];
  mount();
  await confirm();
  const answer = await result();
  expect(answer).toHaveTextContent("O município ainda não aderiu ao convênio do emissor nacional.");
  expect(answer).toHaveTextContent("Peça a liberação à prefeitura");
  expect(answer).toHaveTextContent("E0037: Município inexistente no cadastro de convênio.");
});

it("sem resposta: não diz que a configuração está certa nem errada", async () => {
  await prepare();
  getFiscalStore(admin()).nationalTestAnswers[id()] = "unavailable";
  mount();
  await confirm();
  expect(await result()).toHaveTextContent("Sem resposta");
  expect(await result()).toHaveTextContent("tente de novo mais tarde");
});

it("configuração incompleta: lista o que falta e nada é enviado", async () => {
  const { api } = await prepare({ national: { nbsCode: null, approximateTaxes: null } });
  mount();
  await confirm();
  const list = await screen.findByRole("list", { name: "O que falta" });
  expect(
    within(list)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Código NBS", "Tributos aproximados: tabela do IBPT ou os percentuais digitados"]);
  expect(screen.queryByRole("group", { name: "Resultado do teste" })).not.toBeInTheDocument();
  expect(getFiscalStore(admin()).nationalTests).toEqual({});
  await expect(createFiscalMock(getMockSession("recepcao")).sendNationalTest(id())).rejects.toMatchObject({
    code: "access.forbidden",
  });
  await expect(api.sendNationalTest("00000000-0000-4000-8000-000000000000")).rejects.toMatchObject({
    code: "resource.not_found",
  });
});

it("sem certificado ou com alteração não salva, o botão fica travado e diz por quê", async () => {
  await prepare({ certificate: false });
  const view = mount();
  expect(await openButton()).toBeDisabled();
  expect(await openButton()).toHaveAccessibleDescription("Envie antes o certificado A1 deste CNPJ.");
  view.unmount();
  setup();
  await prepare();
  mount();
  expect(await openButton()).toBeEnabled();
  fireEvent.click(screen.getByRole("tab", { name: /Tributação do ISS|ISS/ }));
  fireEvent.change(screen.getByLabelText("ISS (%)"), { target: { value: "4,00" } });
  await waitFor(() =>
    expect(screen.getByText(/Salve a configuração antes de testar/, { selector: "p" })).toBeInTheDocument(),
  );
});
