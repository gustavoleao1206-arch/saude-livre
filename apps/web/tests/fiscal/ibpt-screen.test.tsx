// Aba "Transparência tributária – IBPT" (T-0093): só dados, token e percentuais fictícios.
import { createRequire } from "node:module";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import * as facade from "@/features/fiscal/data";
import * as adminFacade from "@/features/admin/data";
import { FiscalSettingsPage } from "@/features/fiscal/settings";
import { createFiscalMock, getFiscalStore } from "@/mocks/fiscal/data";
import { ibptMockDay, ibptMockTable } from "@/mocks/fiscal/ibpt";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";
import { admin, certificateInput, nationalInput, paidSale, settingsInput, setup } from "./fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/fiscal",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
}));
vi.mock("@/features/admin/data", async () => ({
  createAdminData: (await import("@/mocks/admin/data")).createAdminData,
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  setup();
  document.documentElement.classList.remove("dark");
  window.history.replaceState(null, "", "/fiscal/configuracao?aba=ibpt");
});

const TOKEN = "token-ficticio-do-teste";
const id = () => paidSale().legalEntityId;
const br = (iso: string) => iso.split("-").reverse().join("/");

/** Um CNPJ só, com o emissor, o NBS e o município preenchidos; `token` guarda o token antes de abrir a tela. */
async function prepare({ token = false, complete = true } = {}) {
  const api = createFiscalMock(admin());
  if (complete) {
    await api.uploadCertificate(id(), certificateInput);
    await api.updateSettings(id(), { ...settingsInput, national: { ...nationalInput, nbsCode: "123019900" } });
  }
  if (token) await api.updateIbpt(id(), { version: 0, enabled: true, token: TOKEN });
  const settings = api.settings;
  vi.spyOn(api, "settings").mockImplementation(async () => ({
    items: (await settings()).items.filter((s) => s.legalEntityId === id()),
  }));
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  return api;
}
const answer = (value: ReturnType<typeof ibptMockTable> | "unavailable" | "token_rejected") => {
  getFiscalStore(admin()).ibptAnswers[id()] = value;
};
const mount = (session = admin()) =>
  render(
    <SessionProvider session={session}>
      <FiscalSettingsPage />
    </SessionProvider>,
  );
const region = (name: string) => screen.findByRole("region", { name });
const click = async (name: string, scope: Pick<typeof screen, "getByRole"> = screen) =>
  userEvent.click(scope.getByRole("button", { name }));
const dialog = () => within(screen.getByRole("dialog"));
const change = (label: string, value: string) =>
  fireEvent.change(dialog().getByLabelText(label), { target: { value } });
const typed = () => screen.getByText("Percentuais usados só sem tabela do IBPT vigente").closest("details")!;
const csv = (name: string) =>
  new File(
    [
      "codigo;ex;tipo;descricao;nacionalfederal;importadosfederal;estadual;municipal;vigenciainicio;vigenciafim;chave;versao;fonte\n",
      `123019900;;1;Serviço fictício;8.88;0;0.00;3.33;${ibptMockDay(-5)};${ibptMockDay(40)};K;00.1.A;IBPT\n`,
    ],
    name,
    { type: "text/csv" },
  );

it("sem tabela: diz o que se consulta, explica o que falta e abre os percentuais digitados", async () => {
  await prepare();
  mount();
  const situation = await region("Situação da tabela");
  expect(situation).toHaveTextContent("Sem tabela");
  for (const text of ["AL", "2704302", "123019900", "040101"]) expect(within(situation).getByText(text)).toBeVisible();
  expect(typed()).toHaveAttribute("open");
  expect(situation).toHaveTextContent("Fonte: tabela informada pelo administrador.");
  for (const name of ["Testar e consultar tributação", "Atualizar tabela agora"]) {
    const button = screen.getByRole("button", { name });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription("Para consultar, guarde antes o token do IBPT.");
  }
  expect(screen.getByRole("button", { name: "Importar tabela CSV" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Restaurar configuração automática" })).not.toBeInTheDocument();
  expect(screen.queryByText(/chega na próxima etapa/)).not.toBeInTheDocument();
  expect(screen.getAllByText(/Não são o ISS, o\s+IBS nem a CBS devidos/)).toHaveLength(1);
  expect(screen.getByText("Nenhuma tabela carregada ainda.")).toBeVisible();
});

it("sem NBS e sem município, aponta as abas que faltam e trava as ações", async () => {
  await prepare({ complete: false });
  mount();
  const situation = within(await region("Situação da tabela"));
  expect(situation.getByRole("link", { name: "Dados do estabelecimento" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Preencher manualmente" })).toBeDisabled();
  await userEvent.click(situation.getByRole("link", { name: "Configuração da NFS-e" }));
  expect(screen.getByRole("tab", { name: /Configuração da NFS-e/ })).toHaveAttribute("aria-selected", "true");
});

it("liga só com token; o token guardado não volta e sai do campo ao salvar", async () => {
  const api = await prepare();
  const update = vi.spyOn(api, "updateIbpt");
  mount();
  const integration = within(await region("Integração"));
  await click("Salvar integração");
  expect(integration.getByText("Nenhuma alteração para salvar.")).toBeVisible();
  await userEvent.click(integration.getByRole("switch", { name: "Consultar o IBPT automaticamente" }));
  await click("Salvar integração");
  const field = integration.getByLabelText("Token do IBPT");
  expect(field).toHaveAccessibleDescription(/Cole o token do IBPT antes de ligar/);
  expect(field).toHaveFocus();
  fireEvent.change(field, { target: { value: "curto" } });
  await click("Salvar integração");
  expect(integration.getByRole("alert")).toHaveTextContent("O token parece incompleto");
  expect(update).not.toHaveBeenCalled();
  expect(field).toHaveAttribute("type", "password");
  expect(field).toHaveAttribute("autocomplete", "off");
  fireEvent.change(field, { target: { value: TOKEN } });
  await click("Salvar integração");
  expect(await screen.findByText("Integração salva.")).toBeVisible();
  expect(update).toHaveBeenCalledWith(id(), { version: 0, enabled: true, token: TOKEN });
  expect(await screen.findByText(/Token guardado desde/)).toBeVisible();
  expect(screen.getByLabelText("Token do IBPT")).toHaveValue("");
  expect(document.body.innerHTML).not.toContain(TOKEN);
  expect(window.location.href).not.toContain(TOKEN);
  expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(TOKEN);

  // Sem colar outro, o token guardado continua: o pedido nem leva o campo.
  await userEvent.click(screen.getByRole("switch", { name: "Consultar o IBPT automaticamente" }));
  await click("Salvar integração");
  await waitFor(() => expect(update).toHaveBeenLastCalledWith(id(), { version: 1, enabled: false }));
});

it("sair da aba descarta o token digitado", async () => {
  await prepare();
  mount();
  fireEvent.change(await screen.findByLabelText("Token do IBPT"), { target: { value: TOKEN } });
  await userEvent.click(screen.getByRole("tab", { name: /5\. ISS/ }));
  expect(screen.queryByLabelText("Token do IBPT")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("tab", { name: /Transparência tributária/ }));
  expect(await screen.findByLabelText("Token do IBPT")).toHaveValue("");
});

it("apagar o token pede confirmação, desliga a consulta e devolve o foco ao cancelar", async () => {
  const api = await prepare({ token: true });
  const update = vi.spyOn(api, "updateIbpt");
  mount();
  const button = await screen.findByRole("button", { name: "Apagar token" });
  await userEvent.click(button);
  await click("Manter token", dialog());
  expect(update).not.toHaveBeenCalled();
  await waitFor(() => expect(button).toHaveFocus());
  await userEvent.click(button);
  await click("Apagar token", dialog());
  expect(await screen.findByText("Token apagado e consulta automática desligada.")).toBeVisible();
  expect(update).toHaveBeenCalledWith(id(), { version: 1, enabled: false, token: null });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Apagar token" })).not.toBeInTheDocument());
  expect(screen.getByRole("switch", { name: "Consultar o IBPT automaticamente" })).not.toBeChecked();
  // O botão saiu da tela: o foco fica no aviso do resultado, junto da ação.
  await waitFor(() => expect(screen.getByText("Token apagado e consulta automática desligada.")).toHaveFocus());
});

it("conflito de versão recarrega com aviso e limpa o token", async () => {
  const api = await prepare({ token: true });
  mount();
  const field = await screen.findByLabelText("Token do IBPT");
  await api.updateIbpt(id(), { version: 1, enabled: false });
  fireEvent.change(field, { target: { value: TOKEN } });
  await click("Salvar integração");
  expect(await screen.findByText(/A integração foi alterada por outra pessoa/)).toBeVisible();
  expect(field).toHaveValue("");
  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "Consultar o IBPT automaticamente" })).not.toBeChecked(),
  );
});

it("testar mostra a resposta sem guardar; atualizar guarda e a segunda vez diz que já estava em dia", async () => {
  const api = await prepare({ token: true });
  const sync = vi.spyOn(api, "syncIbpt");
  mount();
  const actions = within(await region("Atualizar a tabela"));
  await click("Testar e consultar tributação");
  expect(await actions.findByText("Consulta de teste: nada foi guardado.")).toBeVisible();
  for (const text of ["11,11%", "0,00%", "2,22%", "00.0.X", `${br(ibptMockDay(-30))} a ${br(ibptMockDay(30))}`])
    expect(actions.getByText(text)).toBeVisible();
  expect(screen.getByText("Nenhuma tabela carregada ainda.")).toBeVisible();
  expect((await api.ibpt(id())).current).toBeNull();

  await click("Atualizar tabela agora");
  expect(await screen.findByText(/Tabela atualizada: versão 00\.0\.X/)).toBeVisible();
  expect(actions.queryByText("Consulta de teste: nada foi guardado.")).not.toBeInTheDocument();
  const situation = await region("Situação da tabela");
  await waitFor(() => expect(situation).toHaveTextContent("Tabela vigente"));
  expect(situation).toHaveTextContent("Consulta ao IBPT");
  expect(situation).toHaveTextContent(/Federais: R\$\s64,44 \(11,11%\).*Fonte: IBPT – versão 00\.0\.X\./);
  expect(typed()).not.toHaveAttribute("open");
  await click("Atualizar tabela agora");
  expect(await screen.findByText("A tabela já estava em dia.")).toBeVisible();
  expect(sync.mock.calls.map(([, mode]) => mode)).toEqual(["test", "sync", "sync"]);
  const history = within(screen.getByRole("table", { name: "30 cargas mais recentes da tabela do IBPT" }));
  expect(history.getAllByRole("row")).toHaveLength(2);
  expect(history.getByText("em uso")).toBeVisible();
});

it("IBPT fora do ar: mostra a mensagem da API, registra a falha e mantém a tabela à vista", async () => {
  const api = await prepare({ token: true });
  await api.syncIbpt(id(), "sync");
  answer("unavailable");
  mount();
  const situation = await region("Situação da tabela");
  await click("Atualizar tabela agora");
  expect(await screen.findByRole("alert")).toHaveTextContent("Não deu para consultar o IBPT agora.");
  await waitFor(() => expect(situation).toHaveTextContent("O IBPT não respondeu"));
  expect(situation).toHaveTextContent("Tabela vigente");
  expect(situation).toHaveTextContent("11,11%");
  answer("token_rejected");
  await click("Testar e consultar tributação");
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("O IBPT recusou o token."));
  expect(document.body.innerHTML).not.toContain(TOKEN);
});

it("avisa a tabela perto de vencer e a vencida, com texto além da cor", async () => {
  const api = await prepare({ token: true });
  answer(ibptMockTable({ validTo: ibptMockDay(3) }));
  await api.syncIbpt(id(), "sync");
  const view = mount();
  let situation = await region("Situação da tabela");
  expect(situation).toHaveTextContent("Tabela perto de vencer");
  expect(situation).toHaveTextContent(`A tabela em uso vence em ${br(ibptMockDay(3))}. Atualize a tabela.`);
  view.unmount();
  const rate = getFiscalStore(admin()).ibpt[id()]!.rates[0]!;
  rate.validTo = ibptMockDay(-2);
  mount();
  situation = await region("Situação da tabela");
  expect(situation).toHaveTextContent("Tabela vencida");
  expect(situation).toHaveTextContent(`A tabela venceu em ${br(ibptMockDay(-2))}. Atualize a tabela.`);
  expect(typed()).toHaveAttribute("open");
});

it("importa o CSV do estado; recusa outro estado, outro tipo e arquivo grande", async () => {
  const api = await prepare();
  const send = vi.spyOn(api, "importIbptTable");
  mount();
  await screen.findByRole("button", { name: "Importar tabela CSV" });
  await click("Importar tabela CSV");
  expect(screen.getByRole("dialog")).toHaveTextContent("envie sem abrir no Excel e sem mudar o nome");
  const pick = (file: File) =>
    fireEvent.change(dialog().getByLabelText("Arquivo da tabela do IBPT"), { target: { files: [file] } });
  await click("Enviar tabela", dialog());
  expect(dialog().getByRole("alert")).toHaveTextContent("Escolha o arquivo da tabela.");
  pick(new File(["x"], "tabela.xlsx"));
  await click("Enviar tabela", dialog());
  expect(dialog().getByRole("alert")).toHaveTextContent("Escolha um arquivo .csv.");
  const big = csv("TabelaIBPTaxAL00.1.A.csv");
  Object.defineProperty(big, "size", { value: 5 * 1024 * 1024 + 1 });
  pick(big);
  await click("Enviar tabela", dialog());
  expect(dialog().getByRole("alert")).toHaveTextContent("O arquivo passa de 5 MB.");
  expect(send).not.toHaveBeenCalled();
  pick(csv("TabelaIBPTaxSP00.1.A.csv"));
  await click("Enviar tabela", dialog());
  await waitFor(() => expect(dialog().getByRole("alert")).toHaveTextContent("não é o da tabela do estado deste CNPJ"));
  pick(csv("TabelaIBPTaxAL00.1.A.csv"));
  await click("Enviar tabela", dialog());
  expect(await screen.findByText(/Tabela atualizada: versão 00\.1\.A/)).toBeVisible();
  const situation = await region("Situação da tabela");
  await waitFor(() => expect(situation).toHaveTextContent("Tabela CSV do IBPT"));
  expect(situation).toHaveTextContent("8,88%");
});

it("preenche à mão com vírgula e motivo, vale antes da tabela e se restaura com motivo", async () => {
  const api = await prepare({ token: true });
  await api.syncIbpt(id(), "sync");
  const save = vi.spyOn(api, "saveIbptRate");
  mount();
  const opener = await screen.findByRole("button", { name: "Preencher manualmente" });
  await userEvent.click(opener);
  // Nada de sugestão: todos os campos nascem vazios.
  for (const label of ["Federal (%)", "Estadual (%)", "Municipal (%)", "Versão da tabela", "Motivo"])
    expect(dialog().getByLabelText(label)).toHaveValue("");
  await click("Guardar percentuais", dialog());
  expect(dialog().getByLabelText("Federal (%)")).toHaveAttribute("aria-invalid", "true");
  expect(dialog().getAllByText(/Informe o percentual/).length).toBeGreaterThan(0);
  expect(save).not.toHaveBeenCalled();
  await click("Cancelar", dialog());
  await waitFor(() => expect(opener).toHaveFocus());

  await userEvent.click(opener);
  change("Federal (%)", "0");
  change("Estadual (%)", "0");
  change("Municipal (%)", "1,1");
  change("Início da vigência", ibptMockDay(-1));
  change("Fim da vigência", ibptMockDay(20));
  change("Versão da tabela", "00.0.M");
  change("Motivo", "Percentuais fictícios do teste");
  await click("Guardar percentuais", dialog());
  expect(dialog().getAllByText(/O percentual federal não pode ser zero/).length).toBeGreaterThan(0);
  change("Federal (%)", "10,1");
  await click("Guardar percentuais", dialog());
  expect(await screen.findByText("Percentuais guardados. Valem antes da tabela automática.")).toBeVisible();
  expect(save).toHaveBeenCalledWith(id(), expect.objectContaining({ federal: "10.1", state: "0", municipal: "1.1" }));
  const situation = await region("Situação da tabela");
  await waitFor(() => expect(situation).toHaveTextContent("Preenchimento manual"));
  expect(situation).toHaveTextContent("10,10%");
  expect(situation).toHaveTextContent("Fonte: tabela informada pelo administrador – versão 00.0.M.");

  await click("Restaurar configuração automática");
  await click("Confirmar restauração", dialog());
  expect(dialog().getByLabelText("Motivo")).toHaveAttribute("aria-invalid", "true");
  change("Motivo", "Voltar à tabela oficial");
  await click("Confirmar restauração", dialog());
  expect(await screen.findByText("Configuração automática restaurada.")).toBeVisible();
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Restaurar configuração automática" })).not.toBeInTheDocument(),
  );
  expect(situation).toHaveTextContent("Consulta ao IBPT");
  const history = screen.getByRole("table", { name: "30 cargas mais recentes da tabela do IBPT" });
  expect(history).toHaveTextContent("Percentuais fictícios do teste");
  expect(history).toHaveTextContent("Voltar à tabela oficial");
  await waitFor(() => expect(screen.getByText("Configuração automática restaurada.")).toHaveFocus());
});

it("a carga da rotina aparece sem nome de pessoa", async () => {
  const api = await prepare({ token: true });
  await api.syncIbpt(id(), "sync");
  const rate = getFiscalStore(admin()).ibpt[id()]!.rates[0]!;
  rate.created = { ...rate.created, userId: null, name: "Sistema" };
  mount();
  expect(await region("Situação da tabela")).toHaveTextContent("rotina automática");
});

it("os percentuais digitados continuam no formulário da configuração e o erro leva o foco a eles", async () => {
  const api = await prepare({ token: true });
  await api.syncIbpt(id(), "sync");
  const update = vi.spyOn(api, "updateSettings");
  mount();
  await region("Situação da tabela");
  expect(typed()).not.toHaveAttribute("open");
  await userEvent.click(screen.getByText("Percentuais usados só sem tabela do IBPT vigente"));
  expect(typed()).toHaveAttribute("open");
  const field = screen.getByLabelText("Federal (%)");
  fireEvent.change(field, { target: { value: "150" } });
  await userEvent.click(screen.getByRole("tab", { name: /5\. ISS/ }));
  await click("Salvar configuração");
  expect(screen.getByRole("tab", { name: /Transparência tributária.*1 erro/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await waitFor(() => expect(field).toHaveFocus());
  fireEvent.change(field, { target: { value: "13,45" } });
  await click("Salvar percentuais digitados");
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      id(),
      expect.objectContaining({
        national: expect.objectContaining({
          approximateTaxes: { federal: "13.45", state: "2.00", municipal: "3.00" },
        }),
      }),
    ),
  );
});

it("mostra o carregamento, o erro com nova tentativa e a falta de permissão", async () => {
  const api = await prepare();
  const load = vi.spyOn(api, "ibpt").mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")));
  const view = mount();
  expect(await screen.findByRole("button", { name: "Recarregar" })).toBeVisible();
  expect(screen.queryByRole("region", { name: "Situação da tabela" })).not.toBeInTheDocument();
  // Sem saber da tabela, os percentuais digitados ficam à mão.
  expect(typed()).toHaveAttribute("open");
  await click("Recarregar");
  expect(await region("Situação da tabela")).toBeVisible();
  expect(load).toHaveBeenCalledTimes(2);
  view.unmount();
  load.mockClear();
  mount(getMockSession("recepcao"));
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(load).not.toHaveBeenCalled();
});

it("só consulta a situação com a aba aberta", async () => {
  const api = await prepare();
  const load = vi.spyOn(api, "ibpt");
  window.history.replaceState(null, "", "/fiscal/configuracao?aba=iss");
  mount();
  await screen.findByLabelText("ISS (%)");
  expect(load).not.toHaveBeenCalled();
});

it("o histórico de alterações traz só os eventos do IBPT deste CNPJ", async () => {
  await prepare();
  const audit = adminFacade.createAdminData(admin());
  const event = (
    entityType: C.AuditEvent["entityType"],
    action: C.AuditEvent["action"],
    changes: C.AuditEvent["changes"],
    n: number,
  ): C.AuditEvent => ({
    id: `90000000-0000-4000-8000-00000000000${n}`,
    occurredAt: "2026-12-15T12:00:00Z",
    action,
    outcome: "success",
    actor: { userId: admin().user.id, name: admin().user.name },
    unitId: null,
    unitName: null,
    entityType,
    entityId: id(),
    entityLabel: null,
    ipHint: null,
    requestId: null,
    changes,
  });
  const list = vi.spyOn(audit, "listAuditEvents").mockImplementation(async (q) => ({
    items:
      q?.entityType === "fiscal_ibpt_settings"
        ? [event("fiscal_ibpt_settings", "fiscal.ibpt_settings_updated", { enabled: true, accessChanged: true }, 1)]
        : q?.entityType === "fiscal_ibpt_rate"
          ? [event("fiscal_ibpt_rate", "fiscal.ibpt_rate_saved", { federal: "11.11", tableVersion: "00.0.X" }, 2)]
          : [],
    nextCursor: null,
  }));
  vi.spyOn(adminFacade, "createAdminData").mockReturnValue(audit);
  window.history.replaceState(null, "", "/fiscal/configuracao?aba=historico");
  mount();
  const table = await screen.findByRole("table", { name: "Histórico fiscal" });
  await waitFor(() => expect(table).toHaveTextContent("Integração com o IBPT · Consulta automática, Token do IBPT"));
  expect(table).not.toHaveTextContent("Emissão automática");
  expect(table).toHaveTextContent("Tributos aproximados (IBPT) · Percentual federal, Versão da tabela");
  for (const entityType of ["fiscal_ibpt_settings", "fiscal_ibpt_rate"])
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ entityType, entityId: id() }));
});

const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (node: Element, options: object) => Promise<{ violations: unknown[] }>;
};
it.each(["claro", "escuro"])(
  "axe na aba e nos diálogos no tema %s",
  async (theme) => {
    document.documentElement.classList.toggle("dark", theme === "escuro");
    const api = await prepare({ token: true });
    await api.syncIbpt(id(), "sync");
    await api.saveIbptRate(id(), {
      federal: "10.1",
      state: "0",
      municipal: "1.1",
      validFrom: ibptMockDay(-1),
      validTo: ibptMockDay(20),
      tableVersion: "00.0.M",
      reason: "Percentuais fictícios do teste",
    });
    mount();
    await region("Situação da tabela");
    const rules = { "color-contrast": { enabled: false }, region: { enabled: false } };
    expect((await axe.run(document.body, { rules })).violations).toEqual([]);
    for (const [name, close] of [
      ["Apagar token", "Manter token"],
      ["Importar tabela CSV", "Cancelar"],
      ["Preencher manualmente", "Cancelar"],
      ["Restaurar configuração automática", "Cancelar"],
    ] as const) {
      await click(name);
      expect((await axe.run(screen.getByRole("dialog"), { rules })).violations).toEqual([]);
      await click(close, dialog());
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.getByRole("button", { name })).toHaveFocus();
    }
  },
  20_000,
);
