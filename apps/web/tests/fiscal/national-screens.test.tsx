import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import * as facade from "@/features/fiscal/data";
import { FiscalSettingsPage } from "@/features/fiscal/settings";
import { FiscalListPage } from "@/features/fiscal/list";
import { FiscalDetailPage } from "@/features/fiscal/detail";
import { createFiscalMock, getFiscalStore, processFiscalQueue } from "@/mocks/fiscal/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
import { admin, certificateInput, configured, nationalInput, paidSale, setup } from "./fixtures";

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
function apiForSettings() {
  const api = createFiscalMock(admin());
  const list = api.settings;
  vi.spyOn(api, "settings").mockImplementation(async () => ({
    items: (await list()).items.filter((s) => s.legalEntityId === paidSale().legalEntityId),
  }));
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  return api;
}
const fakeFile = () => new File([new Uint8Array([1, 2, 3, 4])], "ficticio.pfx", { type: "application/x-pkcs12" });
async function openTab(label: string) {
  await userEvent.click(await screen.findByRole("tab", { name: new RegExp(label) }));
}
async function openUpload() {
  await openTab("Certificado digital");
  await userEvent.click(await screen.findByRole("button", { name: "Enviar certificado" }));
  return within(screen.getByRole("dialog"));
}
async function fillUpload(password = certificateInput.password) {
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.upload(dialog.getByLabelText("Arquivo do certificado A1"), fakeFile());
  await userEvent.type(dialog.getByLabelText("Senha do certificado"), password);
  return dialog;
}
async function fillNational() {
  await openTab("Configuração da NFS-e");
  await userEvent.selectOptions(await screen.findByLabelText("Ambiente"), "homologation");
  for (const [label, value] of [
    ["Código NBS", "123456789"],
    ["Série da DPS", "123"],
    ["Próximo número da DPS", "10"],
    ["Federal (%)", "1,00"],
    ["Estadual (%)", "2,00"],
    ["Municipal (%)", "3,00"],
    ["CST do IBS e da CBS", "000"],
    ["Classificação tributária", "000001"],
  ])
    fireEvent.change(screen.getByLabelText(label!), { target: { value } });
}

it("certificado vazio, envio, troca e remoção recarregam os metadados e a configuração", async () => {
  const api = apiForSettings();
  const upload = vi.spyOn(api, "uploadCertificate");
  const load = vi.spyOn(api, "certificate");
  const remove = vi.spyOn(api, "removeCertificate");
  mount(<FiscalSettingsPage />);
  await openTab("Certificado digital");
  await screen.findByText("Nenhum certificado enviado. Necessário para o emissor nacional.");
  await openUpload();
  let dialog = await fillUpload();
  expect(dialog.getByLabelText("Senha do certificado")).toHaveAttribute("type", "password");
  expect(dialog.getByLabelText("Senha do certificado")).toHaveAttribute("autocomplete", "new-password");
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar envio" }));
  await screen.findByText("Certificado enviado com sucesso.");
  expect(upload).toHaveBeenCalledWith(paidSale().legalEntityId, certificateInput);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(await screen.findByText("Titular fictício do certificado A1")).toBeVisible();
  expect(screen.getByText("Emissora fictícia de testes")).toBeVisible();
  expect(screen.getByText("SERIE-FICTICIA")).toBeVisible();
  expect(screen.getByText("Em uso")).toBeVisible();
  expect(screen.getByText("Validade").nextElementSibling).toHaveTextContent(
    /\d{2}\/\d{2}\/\d{4} a \d{2}\/\d{2}\/\d{4}/,
  );
  expect(screen.getByText("Enviado por").nextElementSibling).toHaveTextContent(admin().user.name);
  expect(screen.getByText("CNPJ do certificado").nextElementSibling).toHaveTextContent(
    C.formatCnpj(getFiscalStore(admin()).certificates[paidSale().legalEntityId]!.cnpj),
  );
  expect(load).toHaveBeenCalledTimes(2);
  expect(api.settings).toHaveBeenCalledTimes(2);
  await userEvent.click(screen.getByRole("button", { name: "Trocar certificado" }));
  dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByLabelText("Senha do certificado")).toHaveValue("");
  expect(dialog.getByLabelText("Arquivo do certificado A1")).toHaveValue("");
  await fillUpload();
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar envio" }));
  await screen.findByText("Certificado trocado com sucesso.");
  await userEvent.click(screen.getByRole("button", { name: "Remover certificado" }));
  dialog = within(screen.getByRole("dialog"));
  expect(
    dialog.getByText("O emissor nacional deste CNPJ para de emitir até um novo certificado ser enviado."),
  ).toBeVisible();
  expect(remove).not.toHaveBeenCalled();
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar remoção" }));
  await screen.findByText("Certificado removido.");
  await screen.findByText("Nenhum certificado enviado. Necessário para o emissor nacional.");
  expect(api.settings).toHaveBeenCalledTimes(4);
  expect(load).toHaveBeenCalledTimes(4);
});

it.each([30, 0, -1])("destaca o vencimento do certificado com %i dias", async (days) => {
  const api = apiForSettings();
  const result = await api.uploadCertificate(paidSale().legalEntityId, certificateInput);
  vi.spyOn(api, "certificate").mockResolvedValue({ certificate: { ...result.certificate!, expiresInDays: days } });
  mount(<FiscalSettingsPage />);
  await openTab("Certificado digital");
  expect(
    await screen.findByText(days < 0 ? /Certificado vencido/ : new RegExp(`Certificado vence em ${days} dia`)),
  ).toBeVisible();
});

it("senha errada é ligada ao campo, não é aparada e as credenciais são limpas", async () => {
  const api = apiForSettings();
  const upload = vi.spyOn(api, "uploadCertificate");
  mount(<FiscalSettingsPage />);
  await openUpload();
  const dialog = await fillUpload(" senha-de-teste ");
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar envio" }));
  await dialog.findByText(C.problemCodeInfo("fiscal.certificate_invalid").message);
  expect(upload).toHaveBeenCalledWith(paidSale().legalEntityId, { ...certificateInput, password: " senha-de-teste " });
  expect(dialog.getByLabelText("Senha do certificado")).toHaveAttribute("aria-invalid", "true");
  expect(dialog.getByLabelText("Senha do certificado")).toHaveValue("");
  expect(dialog.getByLabelText("Arquivo do certificado A1")).toHaveValue("");
  await fillUpload();
  await userEvent.click(dialog.getByRole("button", { name: "Fechar envio" }));
  const reopened = await openUpload();
  expect(reopened.getByLabelText("Senha do certificado")).toHaveValue("");
  expect(reopened.getByLabelText("Arquivo do certificado A1")).toHaveValue("");
});

it.each(["fiscal.certificate_expired", "fiscal.certificate_without_cnpj", "fiscal.certificate_cnpj_mismatch"] as const)(
  "mostra %s junto ao arquivo, sem expor detalhe",
  async (code) => {
    const api = apiForSettings();
    vi.spyOn(api, "uploadCertificate").mockRejectedValue(
      new ProblemError(problemFromCode(code, { detail: "CONTEUDO-QUE-NAO-DEVE-APARECER" })),
    );
    mount(<FiscalSettingsPage />);
    await openUpload();
    const dialog = await fillUpload();
    await userEvent.click(dialog.getByRole("button", { name: "Confirmar envio" }));
    await dialog.findByText(C.problemCodeInfo(code).message);
    expect(dialog.getByLabelText("Arquivo do certificado A1")).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText("CONTEUDO-QUE-NAO-DEVE-APARECER")).not.toBeInTheDocument();
  },
);

it("recusa arquivo acima de 64 KB antes de enviar e exige senha", async () => {
  const api = apiForSettings();
  const upload = vi.spyOn(api, "uploadCertificate");
  mount(<FiscalSettingsPage />);
  const dialog = await openUpload();
  await userEvent.upload(
    dialog.getByLabelText("Arquivo do certificado A1"),
    new File([new Uint8Array(C.FISCAL_CERTIFICATE_MAX_BYTES + 1)], "grande.p12"),
  );
  expect(dialog.getByText(/O arquivo passa de 64 KB/)).toBeVisible();
  expect(dialog.getByLabelText("Arquivo do certificado A1")).toHaveValue("");
  expect(upload).not.toHaveBeenCalled();
  await userEvent.upload(dialog.getByLabelText("Arquivo do certificado A1"), fakeFile());
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar envio" }));
  expect(dialog.getByLabelText("Senha do certificado")).toHaveAttribute("aria-invalid", "true");
  expect(upload).not.toHaveBeenCalled();
});

it("limpa arquivo e senha durante o envio e bloqueia envios duplicados", async () => {
  const api = apiForSettings();
  let resolve!: (value: C.FiscalCertificateState) => void;
  const upload = vi.spyOn(api, "uploadCertificate").mockReturnValue(
    new Promise((r) => {
      resolve = r;
    }),
  );
  mount(<FiscalSettingsPage />);
  await openUpload();
  const dialog = await fillUpload();
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar envio" }));
  await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
  expect(dialog.getByLabelText("Senha do certificado")).toHaveValue("");
  expect(dialog.getByLabelText("Arquivo do certificado A1")).toHaveValue("");
  expect(dialog.getByRole("button", { name: "Confirmar envio" })).toBeDisabled();
  resolve({ certificate: null });
  await screen.findByText("Certificado enviado com sucesso.");
});

it("estado do certificado mostra carregamento, falha e nova tentativa", async () => {
  const api = apiForSettings();
  let reject!: (error: unknown) => void;
  vi.spyOn(api, "certificate").mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")));
  mount(<FiscalSettingsPage />);
  await openTab("Certificado digital");
  const region = within(await screen.findByRole("region", { name: "Certificado digital A1" }));
  await region.findByRole("button", { name: "Recarregar" });
  vi.mocked(api.certificate).mockImplementationOnce(
    () =>
      new Promise((_, r) => {
        reject = r;
      }),
  );
  await userEvent.click(region.getByRole("button", { name: "Recarregar" }));
  expect(region.getByText("Carregando dados…")).toBeVisible();
  reject(new ProblemError(problemFromCode("internal_error")));
  await userEvent.click(await region.findByRole("button", { name: "Recarregar" }));
  await region.findByText("Nenhum certificado enviado. Necessário para o emissor nacional.");
});

it("liga Produção Restrita com os campos e o indicador sugerido", async () => {
  await configured();
  const api = apiForSettings();
  await api.uploadCertificate(paidSale().legalEntityId, certificateInput);
  const update = vi.spyOn(api, "updateSettings");
  mount(<FiscalSettingsPage />);
  await fillNational();
  expect(screen.getByLabelText("Código NBS")).toHaveAttribute("maxlength", "9");
  expect(screen.getByLabelText("Código NBS")).toHaveAttribute("inputmode", "numeric");
  expect(screen.getByLabelText("Indicador da operação")).toHaveValue("");
  await userEvent.click(screen.getByRole("button", { name: "Usar o sugerido (030101)" }));
  await userEvent.click(screen.getByLabelText("Informar a alíquota do ISS na DPS"));
  await userEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
  await screen.findByText(/Configuração de .* salva/);
  expect(update).toHaveBeenCalledWith(
    paidSale().legalEntityId,
    expect.objectContaining({
      national: {
        ...nationalInput,
        sendIssRate: true,
        ibsCbs: { ...nationalInput.ibsCbs, operationIndicator: C.FISCAL_SUGGESTED_OPERATION_INDICATOR },
      },
    }),
  );
  expect(screen.getByLabelText("Ambiente")).toHaveValue("homologation");
});

it("liga erros national por campo, inclusive o grupo de tributos", async () => {
  await configured();
  const api = apiForSettings();
  vi.spyOn(api, "updateSettings").mockRejectedValue(
    new ProblemError(
      problemFromCode("validation_failed", {
        errors: [
          { path: "national.nbsCode", message: "NBS recusado" },
          { path: "national.ibsCbs.classCode", message: "Classificação recusada" },
          { path: "national.approximateTaxes.federal", message: "Percentual recusado" },
          { path: "national.dpsSeries", message: "Série recusada" },
        ],
      }),
    ),
  );
  mount(<FiscalSettingsPage />);
  await fillNational();
  await userEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
  for (const label of ["Código NBS", "Classificação tributária", "Federal (%)", "Série da DPS"])
    expect(screen.getByLabelText(label)).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByLabelText("Classificação tributária")).toHaveAccessibleDescription(/Classificação recusada/);
});

it("sem certificado aponta Ambiente e oferece envio; produção avisa e mostra a trava da API", async () => {
  await configured();
  apiForSettings();
  mount(<FiscalSettingsPage />);
  await fillNational();
  await userEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
  expect(screen.getByLabelText("Ambiente")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByLabelText("Ambiente")).toHaveAccessibleDescription(/Envie o certificado A1/);
  await userEvent.click(screen.getByRole("button", { name: "Enviar certificado A1" }));
  expect(screen.getByRole("dialog")).toBeVisible();
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Fechar envio" }));
  await openTab("Configuração da NFS-e");
  await userEvent.selectOptions(screen.getByLabelText("Ambiente"), "production");
  const approval = screen.getByRole("switch", { name: /Confirmei a autorização da API nacional/ });
  expect(approval).not.toBeChecked();
  await userEvent.click(approval);
  expect(
    screen.getByText("Produção emite notas com valor fiscal. Só com o OK do proprietário e do contador."),
  ).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
  expect(screen.getByLabelText("Ambiente")).toHaveAccessibleDescription(
    /A produção do emissor nacional ainda não foi liberada/,
  );
});

it("resposta antiga sem national usa padrões e campos vazios opcionais", async () => {
  const api = apiForSettings();
  delete getFiscalStore(admin()).settings.find((s) => s.legalEntityId === paidSale().legalEntityId)!.national;
  const update = vi.spyOn(api, "updateSettings");
  mount(<FiscalSettingsPage />);
  expect(await screen.findByLabelText("Ambiente")).toHaveValue("disabled");
  expect(screen.getByLabelText("Regime especial")).toHaveValue("0");
  expect(screen.getByLabelText("Próximo número da DPS")).toHaveValue("1");
  for (const label of [
    "Código NBS",
    "Série da DPS",
    "Federal (%)",
    "Estadual (%)",
    "Municipal (%)",
    "CST do IBS e da CBS",
    "Classificação tributária",
    "Indicador da operação",
  ])
    expect(screen.getByLabelText(label)).toHaveValue("");
  await userEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
  await screen.findByText(/Configuração de .* salva/);
  expect(update).toHaveBeenCalledWith(
    paidSale().legalEntityId,
    expect.objectContaining({
      national: {
        environment: "disabled",
        specialTaxRegime: "0",
        dpsNextNumber: 1,
        nbsCode: null,
        dpsSeries: null,
        sendIssRate: false,
        approximateTaxes: null,
        ibsCbs: { cst: null, classCode: null, operationIndicator: null },
      },
    }),
  );
});

it("lista marca Produção Restrita e cancelamento envia motivo mantendo recusa da Sefin no diálogo", async () => {
  const api = await configured();
  const d = await api.enqueue({ saleId: paidSale().id });
  processFiscalQueue(admin());
  const db = getFiscalStore(admin());
  db.documents[0]!.environment = "homologation";
  const view = mount(<FiscalListPage />);
  expect(await screen.findByText("Produção Restrita — sem valor fiscal")).toBeVisible();
  view.unmount();
  db.cancelRejections[d.id] = "E0822: Cancelamento fora do prazo da Sefin.";
  const cancel = vi.spyOn(api, "cancel");
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  mount(<FiscalDetailPage id={d.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Cancelar nota" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByLabelText("Motivo no padrão nacional")).toHaveValue("9");
  await userEvent.selectOptions(dialog.getByLabelText("Motivo no padrão nacional"), "2");
  await userEvent.type(dialog.getByLabelText("Motivo do cancelamento"), "Serviço não foi prestado");
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar cancelamento" }));
  expect(await dialog.findByText(db.cancelRejections[d.id]!)).toBeVisible();
  expect(dialog.getByText(C.problemCodeInfo("fiscal.cancel_rejected").message)).toBeVisible();
  expect(cancel).toHaveBeenCalledWith(d.id, { reason: "Serviço não foi prestado", reasonCode: "2" });
  expect(screen.getByRole("dialog")).toBeVisible();
  expect((await api.document(d.id)).status).toBe("authorized");
  delete db.cancelRejections[d.id];
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar cancelamento" }));
  await screen.findByText("Nota cancelada.");
});

it("rejeição de 1000 caracteres preserva quebras e permite quebra de sequências longas", async () => {
  const api = await configured("999999");
  const d = await api.enqueue({ saleId: paidSale().id });
  processFiscalQueue(admin());
  const message = `Linha inicial\n${"x".repeat(986)}`;
  getFiscalStore(admin()).documents[0]!.rejection!.message = message;
  mount(<FiscalDetailPage id={d.id} />);
  const text = await screen.findByText(/Linha inicial/);
  expect(text.textContent).toContain(message);
  expect(text).toHaveClass("whitespace-pre-wrap", "[overflow-wrap:anywhere]");
});

it("permissão local de configuração não exibe nem busca certificado ou emissor", () => {
  const factory = vi.spyOn(facade, "createFiscalData");
  mount(<FiscalSettingsPage />, { ...admin(), networkPermissions: [], permissions: ["fiscal.settings.manage"] });
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(screen.queryByText("Emissor nacional da NFS-e")).not.toBeInTheDocument();
  expect(screen.queryByText("Certificado digital A1")).not.toBeInTheDocument();
  expect(factory).not.toHaveBeenCalled();
});

it("Escape descarta credenciais e devolve foco ao botão de envio", async () => {
  apiForSettings();
  mount(<FiscalSettingsPage />);
  await openUpload();
  await fillUpload();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Enviar certificado" })).toHaveFocus();
  const dialog = await openUpload();
  expect(dialog.getByLabelText("Senha do certificado")).toHaveValue("");
  expect(dialog.getByLabelText("Arquivo do certificado A1")).toHaveValue("");
});

it("recarrega o certificado e a configuração quando o envio termina após fechar o diálogo", async () => {
  const api = apiForSettings();
  const original = api.uploadCertificate;
  let finish!: () => void;
  vi.spyOn(api, "uploadCertificate").mockImplementation(async (entity, input) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return original(entity, input);
  });
  const load = vi.spyOn(api, "certificate");
  mount(<FiscalSettingsPage />);
  await openUpload();
  const dialog = await fillUpload();
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar envio" }));
  await waitFor(() => expect(api.uploadCertificate).toHaveBeenCalledTimes(1));
  await userEvent.click(dialog.getByRole("button", { name: "Fechar envio" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  finish();
  await screen.findByText("Titular fictício do certificado A1");
  expect(load).toHaveBeenCalledTimes(2);
  expect(api.settings).toHaveBeenCalledTimes(2);
});

it("erro no grupo de tributos é anunciado junto aos percentuais", async () => {
  await configured();
  const api = apiForSettings();
  vi.spyOn(api, "updateSettings").mockRejectedValue(
    new ProblemError(
      problemFromCode("validation_failed", {
        errors: [{ path: "national.approximateTaxes", message: "Confira os tributos aproximados com o contador" }],
      }),
    ),
  );
  mount(<FiscalSettingsPage />);
  await fillNational();
  await userEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
  await openTab("Transparência tributária");
  expect(screen.getByRole("group", { name: "Tributos aproximados (%)" })).toHaveAccessibleDescription(
    "Confira os tributos aproximados com o contador",
  );
});
