import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import * as facade from "@/features/fiscal/data";
import * as adminFacade from "@/features/admin/data";
import { FiscalSettingsPage } from "@/features/fiscal/settings";
import { SaleFiscalSection } from "@/features/fiscal/sale-section";
import { FiscalDetailPage } from "@/features/fiscal/detail";
import { createFiscalMock, processFiscalQueue } from "@/mocks/fiscal/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
import {
  admin,
  certificateInput,
  configured,
  nationalInput,
  nationalNote,
  paidSale,
  saleOfTwo,
  settingsInput,
  setup,
} from "./fixtures";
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
  window.history.replaceState(null, "", "/fiscal/configuracao");
});
afterEach(() => vi.useRealTimers());
function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
function settingsApi() {
  const api = createFiscalMock(admin());
  const settings = api.settings;
  vi.spyOn(api, "settings").mockImplementation(async () => ({
    items: (await settings()).items.filter((s) => s.legalEntityId === paidSale().legalEntityId),
  }));
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  return api;
}
async function tab(label: string) {
  await userEvent.click(await screen.findByRole("tab", { name: new RegExp(label) }));
}
function change(label: string, value: string, scope: Pick<typeof screen, "getByLabelText"> = screen) {
  fireEvent.change(scope.getByLabelText(label), { target: { value } });
}

it("exibe os diagnósticos com texto por CNPJ, valida novamente e abre a correção", async () => {
  const api = settingsApi();
  const original = api.diagnostics;
  const diagnostic = vi.spyOn(api, "diagnostics").mockImplementation(async () => {
    const d = await original();
    return {
      ...d,
      items: d.items.map((i) => ({
        ...i,
        checks: i.checks.map((c) =>
          c.check === "certificate" ? { ...c, status: "warning" as const, fix: "Envie o certificado." } : c,
        ),
      })),
    };
  });
  mount(<FiscalSettingsPage />);
  const result = await api.diagnostics();
  for (const item of result.items)
    expect((await screen.findAllByText(C.formatCnpj(item.cnpj), { selector: "p" }))[0]).toBeVisible();
  await userEvent.click(await screen.findByRole("button", { name: "Validar configuração fiscal" }));
  expect(await screen.findByText(/Conferência concluída:/)).toHaveAttribute("role", "status");
  expect(diagnostic.mock.calls.length).toBeGreaterThan(2);
  await tab("Diagnóstico fiscal");
  const correction = screen.getByRole("link", { name: /Abrir Certificado digital/ });
  const params = new URLSearchParams(correction.getAttribute("href")!.slice(1));
  expect(params.get("aba")).toBe("certificado");
  expect(params.get("cnpj")).toBe(paidSale().legalEntityId);
  await userEvent.click(correction);
  expect(screen.getByRole("tab", { name: /Certificado digital/ })).toHaveAttribute("aria-selected", "true");
});
it("mantém as 11 abas em ordem, usa teclado e restaura a aba pelo histórico", async () => {
  settingsApi();
  mount(<FiscalSettingsPage />);
  const list = await screen.findAllByRole("tab");
  expect(list.map((t) => t.textContent)).toEqual([
    "1. Dados do estabelecimento",
    "2. Certificado digital",
    "3. Configuração da NFS-e",
    "4. Descrição automática",
    "5. ISS",
    "6. IBS e CBS",
    "7. Transparência tributária – IBPT",
    "8. Série e numeração da DPS",
    "9. Integrações",
    "10. Diagnóstico fiscal",
    "11. Histórico de alterações",
  ]);
  list[0]!.focus();
  await userEvent.keyboard("{ArrowRight}");
  expect(list[1]).toHaveAttribute("aria-selected", "true");
  await tab("Descrição automática");
  expect(window.location.search).toContain("aba=descricao");
  act(() => {
    window.history.replaceState(null, "", "?aba=iss");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(list[4]).toHaveAttribute("aria-selected", "true");
});
it("salva campos de abas diferentes, aponta erros escondidos e leva o foco ao campo", async () => {
  await configured();
  const api = settingsApi();
  const update = vi.spyOn(api, "updateSettings");
  mount(<FiscalSettingsPage />);
  await screen.findByLabelText("CNAE");
  change("CNAE", "0000001");
  expect(screen.getByLabelText("CNAE")).toHaveValue("0000-0/01");
  await tab("^5\\. ISS");
  change("ISS (%)", "8");
  await tab("Dados do estabelecimento");
  expect(screen.getByRole("tab", { name: /5. ISS.*1 erro/ })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
  expect(screen.getByRole("tab", { name: /5. ISS/ })).toHaveAttribute("aria-selected", "true");
  await waitFor(() => expect(screen.getByLabelText("ISS (%)")).toHaveFocus());
  change("ISS (%)", "3,00");
  await tab("Configuração da NFS-e");
  change("Descrição do serviço", "Serviço Exemplo de vacinação");
  await userEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
  await screen.findByText(/Configuração de .* salva/);
  expect(update).toHaveBeenCalledWith(
    paidSale().legalEntityId,
    expect.objectContaining({
      issRate: "3.00",
      serviceDescription: "Serviço Exemplo de vacinação",
      establishment: expect.objectContaining({ cnae: "0000001" }),
    }),
  );
  expect(screen.getByText(/Alterada por/)).toHaveTextContent(admin().user.name);
});
it("trocar de CNPJ exige confirmar o descarte de alterações", async () => {
  mount(<FiscalSettingsPage />);
  await screen.findByLabelText("CNAE");
  change("CNAE", "0000001");
  const select = screen.getByLabelText("CNPJ da configuração") as HTMLSelectElement;
  const before = select.value;
  await userEvent.selectOptions(select, Array.from(select.options).find((o) => o.value !== before)!.value);
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.click(dialog.getByRole("button", { name: "Continuar editando" }));
  expect(select.value).toBe(before);
  expect(screen.getByLabelText("CNAE")).toHaveValue("0000-0/01");
});
it("padrão da descrição não liga dados do paciente; CPF pede confirmação e cancelar preserva o foco", async () => {
  settingsApi();
  mount(<FiscalSettingsPage />);
  await tab("Descrição automática");
  expect(await screen.findByText("Padrão do sistema")).toBeVisible();
  for (const f of C.FISCAL_DESCRIPTION_SENSITIVE_FIELDS)
    expect(screen.getByRole("switch", { name: C.FISCAL_DESCRIPTION_FIELD_LABELS[f] })).not.toBeChecked();
  const cpf = screen.getByRole("switch", { name: "CPF do paciente" });
  await userEvent.click(cpf);
  expect(screen.getByRole("dialog")).toHaveTextContent("Na prévia o CPF aparece mascarado");
  await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(cpf).not.toBeChecked();
  expect(cpf).toHaveFocus();
  await userEvent.click(cpf);
  await userEvent.click(screen.getByRole("button", { name: "Ligar mesmo assim" }));
  expect(cpf).toBeChecked();
  expect(screen.getByRole("complementary")).toHaveTextContent("***.000.000-**");
});
it("valida variáveis, insere no cursor e muda a prévia ao desligar o lote", async () => {
  settingsApi();
  mount(<FiscalSettingsPage />);
  await tab("Descrição automática");
  await screen.findByLabelText("Modelo da nota");
  change("Modelo da nota", C.FISCAL_DEFAULT_NOTE_TEMPLATE + "\n{{desconhecida}}");
  expect(screen.getAllByText(/Variável desconhecida/).length).toBeGreaterThan(0);
  expect(screen.getByRole("button", { name: "Salvar descrição" })).toBeDisabled();
  change("Modelo da nota", C.FISCAL_DEFAULT_NOTE_TEMPLATE);
  const editor = screen.getByLabelText("Modelo da nota") as HTMLTextAreaElement;
  editor.focus();
  editor.setSelectionRange(0, 0);
  await userEvent.click(screen.getByRole("button", { name: "{{valor_total_venda}}" }));
  expect(editor.value.startsWith("{{valor_total_venda}}")).toBe(true);
  await waitFor(() => expect(editor).toHaveFocus());
  expect(screen.getByRole("complementary")).toHaveTextContent("LOTE-EX-01");
  await userEvent.click(screen.getByRole("switch", { name: "Número do lote" }));
  expect(screen.getByText("A nota sai sem a rastreabilidade do lote.")).toBeVisible();
  expect(screen.getByRole("complementary")).not.toHaveTextContent("LOTE-EX-01");
});
it("restaura sem gravar, salva com autoria e recarrega no conflito de descrição", async () => {
  const api = settingsApi();
  const update = vi.spyOn(api, "updateDescriptionConfig");
  mount(<FiscalSettingsPage />);
  await tab("Descrição automática");
  await screen.findByLabelText("Modelo da nota");
  change("Modelo da nota", "Exemplo\n{{vacinas}}");
  await userEvent.click(screen.getByRole("button", { name: "Restaurar o padrão" }));
  await userEvent.click(screen.getByRole("button", { name: "Restaurar" }));
  expect(update).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Modelo da nota")).toHaveValue(C.FISCAL_DEFAULT_NOTE_TEMPLATE);
  await userEvent.click(screen.getByRole("button", { name: "Salvar descrição" }));
  await screen.findByText("Descrição salva.");
  expect(await screen.findByText(/Alterada por/)).toHaveTextContent(admin().user.name);
  update.mockRejectedValueOnce(new ProblemError(problemFromCode("resource.version_conflict")));
  change("Modelo da nota", "Rascunho\n{{vacinas}}");
  await userEvent.click(screen.getByRole("button", { name: "Salvar descrição" }));
  await screen.findByText(/A descrição foi alterada por outra pessoa/);
  await waitFor(() => expect(screen.getByLabelText("Modelo da nota")).toHaveValue(C.FISCAL_DEFAULT_NOTE_TEMPLATE));
});
async function addRule(kind: "alíquota" | "classificação") {
  await userEvent.click(
    screen.getByRole("button", { name: kind === "alíquota" ? "Nova alíquota" : "Nova classificação" }),
  );
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.click(dialog.getByRole("button", { name: "Preencher com os valores de 2026" }));
  return dialog;
}
it("preenche sem gravar, salva regras, mostra a simulação, recusa sobreposição e exige motivo de revogação", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  await configured();
  const api = settingsApi();
  const rate = vi.spyOn(api, "createTaxRate"),
    classification = vi.spyOn(api, "createTaxClassification");
  mount(<FiscalSettingsPage />);
  await tab("^5\\. ISS");
  change("ISS (%)", "3,00");
  change("Classificação tributária", "200029");
  await tab("IBS e CBS");
  let dialog = await addRule("alíquota");
  expect(rate).not.toHaveBeenCalled();
  expect(dialog.getByLabelText("CBS (%)")).toHaveValue("0,90");
  await userEvent.click(dialog.getByRole("button", { name: "Salvar alíquota" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  dialog = await addRule("classificação");
  expect(classification).not.toHaveBeenCalled();
  await userEvent.click(dialog.getByRole("button", { name: "Salvar classificação" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  for (const value of ["R$ 562,60", "R$ 2,03", "R$ 0,23", "R$ 2,26"]) expect(screen.getByText(value)).toBeVisible();
  dialog = await addRule("alíquota");
  await userEvent.click(dialog.getByRole("button", { name: "Salvar alíquota" }));
  await waitFor(() =>
    expect(dialog.getAllByRole("alert").some((a) => /vigência|período|sobrep/i.test(a.textContent ?? ""))).toBe(true),
  );
  await userEvent.click(dialog.getByRole("button", { name: "Cancelar" }));
  await userEvent.click(
    within(screen.getByRole("table", { name: "Alíquotas por vigência" })).getByRole("button", { name: "Revogar" }),
  );
  dialog = within(screen.getByRole("dialog"));
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar revogação" }));
  expect(dialog.getByLabelText("Motivo da revogação")).toHaveAttribute("aria-invalid", "true");
  change("Motivo da revogação", "Correção de exemplo", dialog);
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar revogação" }));
  expect(await screen.findByText("Revogada: Correção de exemplo")).toBeVisible();
});
it("mostra a sequência e o histórico da DPS nacional", async () => {
  const note = await nationalNote();
  settingsApi();
  mount(<FiscalSettingsPage />);
  await tab("Série e numeração");
  const sequences = within(await screen.findByRole("table", { name: "Sequências da DPS" }));
  expect(await sequences.findByText("11")).toBeVisible();
  expect(sequences.getByText("10")).toBeVisible();
  expect(sequences.getByText(/DPS 10/)).toHaveTextContent(`NFS-e ${note.number}`);
  const history = within(screen.getByRole("table", { name: "30 DPS mais recentes" }));
  expect(history.getByText("10")).toBeVisible();
  expect(history.getByText("Produção Restrita")).toBeVisible();
});
it("não atribui um ambiente à reserva antiga sem identificação", async () => {
  await nationalNote();
  const api = settingsApi();
  const state = await api.dpsState(paidSale().legalEntityId);
  vi.spyOn(api, "dpsState").mockResolvedValue({
    ...state,
    history: state.history.map((h) => ({ ...h, environment: null })),
  });
  mount(<FiscalSettingsPage />);
  await tab("Série e numeração");
  const history = within(await screen.findByRole("table", { name: "30 DPS mais recentes" }));
  expect(await history.findByText("Não identificado")).toBeVisible();
  expect(history.queryByText("Produção Restrita")).not.toBeInTheDocument();
});
it("alerta sobre integração municipal e impede buscar histórico sem permissão", async () => {
  settingsApi();
  const factory = vi.spyOn(adminFacade, "createAdminData");
  mount(<FiscalSettingsPage />, {
    ...admin(),
    networkPermissions: admin().networkPermissions.filter((p) => p !== "admin.audit.read"),
  });
  await tab("Integrações");
  await userEvent.selectOptions(screen.getByLabelText("Canal de emissão"), "municipal_system");
  expect(screen.getByText(/Sem integração: a emissão automática/)).toBeVisible();
  await tab("Histórico de alterações");
  expect(screen.getByText("O histórico é visto por quem tem acesso à auditoria.")).toBeVisible();
  expect(factory).not.toHaveBeenCalled();
});
it("lista histórico fiscal com permissão", async () => {
  await configured();
  settingsApi();
  const audit = adminFacade.createAdminData(admin());
  vi.spyOn(audit, "listAuditEvents").mockImplementation(async (q) => ({
    items:
      q?.entityType === "fiscal_settings"
        ? [
            {
              id: "90000000-0000-4000-8000-000000000001",
              occurredAt: "2026-12-15T12:00:00Z",
              action: "fiscal.settings_updated",
              outcome: "success",
              actor: { userId: admin().user.id, name: admin().user.name },
              unitId: null,
              unitName: null,
              entityType: "fiscal_settings",
              entityId: paidSale().legalEntityId,
              entityLabel: null,
              ipHint: null,
              requestId: null,
              changes: { issRate: { before: "2.00", after: "3.00" } },
            },
          ]
        : [],
    nextCursor: null,
  }));
  vi.spyOn(adminFacade, "createAdminData").mockReturnValue(audit);
  mount(<FiscalSettingsPage />);
  await tab("Histórico de alterações");
  expect(await screen.findByRole("table", { name: "Histórico fiscal" })).toBeVisible();
  await waitFor(() => expect(screen.queryByText("Carregando dados…")).not.toBeInTheDocument());
  expect(screen.getByRole("table", { name: "Histórico fiscal" })).toHaveTextContent(admin().user.name);
});
it("prévia exibe marca, ambiente, lote pendente e confirma antes de enfileirar", async () => {
  await configured();
  const api = settingsApi();
  const enqueue = vi.spyOn(api, "enqueue");
  mount(<SaleFiscalSection sale={paidSale()} />);
  await userEvent.click(screen.getByRole("button", { name: "Visualizar prévia da nota" }));
  expect(screen.getByText("PRÉVIA — SEM VALOR FISCAL")).toBeVisible();
  expect(await screen.findByText("Simulação (sem valor fiscal)")).toBeVisible();
  expect(screen.getAllByText("Lote: a registrar na aplicação").length).toBeGreaterThan(0);
  await userEvent.click(screen.getByRole("button", { name: "Emitir nota fiscal" }));
  expect(enqueue).not.toHaveBeenCalled();
  expect(screen.getByText(/Pôr a nota desta venda na fila/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Confirmar emissão" }));
  await screen.findByText("Nota adicionada à fila de emissão.");
  expect(enqueue).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Emitir nota fiscal" })).not.toBeInTheDocument());
});
it("cancelada a nota da venda com devolução parcial, a prévia oferece a substituta pelo saldo", async () => {
  const api = await configured();
  const sale = await saleOfTwo();
  const original = await api.enqueue({ saleId: sale.id });
  processFiscalQueue(admin());
  const refunded = await sale.refund();
  await api.cancel(original.id, { reason: "Devolução parcial da venda" });
  mount(<SaleFiscalSection sale={refunded} />);
  expect(await screen.findByText("Notas canceladas")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Visualizar prévia da nota" }));
  await userEvent.click(await screen.findByRole("button", { name: "Emitir nota fiscal" }));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar emissão" }));
  await screen.findByText("Nota adicionada à fila de emissão.");
  const notes = (await api.documents({ unitId: refunded.unitId, saleId: sale.id })).items;
  expect(notes.map((d) => [d.status, d.amount]).sort()).toEqual([
    ["cancelled", sale.total],
    ["queued", sale.half],
  ]);
});
it("prévia não oferece emissão sem fiscal.write e rascunho não oferece prévia", async () => {
  await configured();
  const view = mount(<SaleFiscalSection sale={paidSale()} />, {
    ...admin(),
    permissions: ["fiscal.read"],
    networkPermissions: [],
  });
  await userEvent.click(screen.getByRole("button", { name: "Visualizar prévia da nota" }));
  await screen.findByText("Simulação (sem valor fiscal)");
  expect(screen.queryByRole("button", { name: "Emitir nota fiscal" })).not.toBeInTheDocument();
  view.unmount();
  mount(<SaleFiscalSection sale={{ ...paidSale(), status: "draft" }} />);
  expect(screen.queryByRole("button", { name: "Visualizar prévia da nota" })).not.toBeInTheDocument();
});
it("nota existente impede emitir e o retrato aparece depois do processamento", async () => {
  const api = await configured();
  const note = await api.enqueue({ saleId: paidSale().id });
  const view = mount(<SaleFiscalSection sale={paidSale()} />);
  await userEvent.click(screen.getByRole("button", { name: "Visualizar prévia da nota" }));
  expect(await screen.findByText(/Esta venda já tem nota/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Emitir nota fiscal" })).not.toBeInTheDocument();
  view.unmount();
  mount(<FiscalDetailPage id={note.id} />);
  expect(await screen.findByText(/A nota ainda não saiu da fila: o retrato/)).toBeVisible();
  processFiscalQueue(admin());
  await userEvent.click(screen.getByRole("button", { name: "Atualizar" }));
  expect(await screen.findByText(/Gravado na emissão:/)).toBeVisible();
  const content = await api.documentContent(note.id);
  expect(
    screen.getByText((_, el) => el?.tagName === "P" && el.textContent === content.snapshot!.description),
  ).toBeVisible();
  expect(screen.getByRole("table", { name: "Linhas da nota" })).toHaveTextContent(content.snapshot!.lines[0]!.name);
});

it("o indicador sugerido preenche o campo e marca a configuração como alterada sem salvar", async () => {
  const api = settingsApi();
  const update = vi.spyOn(api, "updateSettings");
  mount(<FiscalSettingsPage />);
  await tab("Configuração da NFS-e");
  expect(screen.getByLabelText("Indicador da operação")).toHaveValue("");
  expect(screen.queryByText("Alterações não salvas")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Usar o sugerido (030101)" }));
  expect(screen.getByLabelText("Indicador da operação")).toHaveValue("030101");
  expect(screen.getByText("Alterações não salvas")).toBeVisible();
  expect(update).not.toHaveBeenCalled();
});

it("atualiza a obrigatoriedade nas abas conforme o ambiente e descreve os campos", async () => {
  const api = settingsApi();
  await api.uploadCertificate(paidSale().legalEntityId, certificateInput);
  await api.updateSettings(paidSale().legalEntityId, { ...settingsInput, national: nationalInput });
  mount(<FiscalSettingsPage />);
  for (const environment of ["homologation", "disabled"]) {
    await tab("Configuração da NFS-e");
    await userEvent.selectOptions(screen.getByLabelText("Ambiente"), environment);
    const required = String(environment !== "disabled");
    for (const label of ["Código NBS", "CST do IBS e da CBS", "Classificação tributária"])
      expect(screen.getByLabelText(label)).toHaveAttribute("aria-required", required);
    expect(screen.getByLabelText("Código NBS")).toHaveAccessibleDescription(
      "Nomenclatura Brasileira de Serviços: 9 dígitos, informados pelo contador.",
    );
    expect(screen.getByLabelText("Regime especial")).toHaveAccessibleDescription(
      "“Nenhum” na maioria dos casos. Confirme com o contador.",
    );
    expect(screen.getByLabelText("Informar a alíquota do ISS na DPS")).toHaveAccessibleDescription(
      "Só quando o convênio do município com o emissor nacional não está ativo.",
    );
    expect(screen.getByLabelText("CST do IBS e da CBS")).toHaveAccessibleDescription(
      "3 dígitos, informados pelo contador.",
    );
    expect(screen.getByLabelText("Classificação tributária")).toHaveAccessibleDescription(
      "6 dígitos, começando pelo CST; informados pelo contador.",
    );
    expect(screen.getByLabelText("Indicador da operação")).toHaveAccessibleDescription(
      "Opcional. Deixe vazio quando a classificação não tem IBS/CBS a declarar. Confirme com o contador.",
    );
    await tab("Transparência tributária");
    for (const label of ["Federal (%)", "Estadual (%)", "Municipal (%)"])
      expect(screen.getByLabelText(label)).toHaveAttribute("aria-required", required);
    await tab("Série e numeração");
    expect(screen.getByLabelText("Série da DPS")).toHaveAttribute("aria-required", required);
    expect(screen.getByLabelText("Série da DPS")).toHaveAccessibleDescription(
      "De 1 a 5 dígitos, do aplicativo próprio; confirmada no primeiro envio.",
    );
    expect(screen.getByLabelText("Próximo número da DPS")).toHaveAccessibleDescription(
      "Só avança. Use para continuar a numeração de outro emissor.",
    );
  }
});

it("explica as listas vazias de alíquotas, classificações e sequências", async () => {
  const api = settingsApi();
  vi.spyOn(api, "taxRules").mockResolvedValue({ rates: [], classifications: [] });
  const dps = await api.dpsState(paidSale().legalEntityId);
  vi.spyOn(api, "dpsState").mockResolvedValue({ ...dps, sequences: [], history: [] });
  mount(<FiscalSettingsPage />);
  await tab("IBS e CBS");
  expect(await screen.findByText("Nenhuma alíquota cadastrada.")).toBeVisible();
  expect(screen.getByText("Nenhuma classificação cadastrada.")).toBeVisible();
  await tab("Série e numeração");
  expect(await screen.findByText("Nenhuma sequência usada ainda.")).toBeVisible();
});

it("mantém erros e avisos da conferência como itens de lista e anuncia o erro dentro do item", async () => {
  await configured();
  const api = settingsApi();
  const preview = await api.preview({ saleId: paidSale().id });
  vi.spyOn(api, "preview").mockResolvedValue({
    ...preview,
    canEmit: false,
    issues: [
      { level: "error", code: "fiscal.settings_incomplete", message: "Confira os dados do emissor." },
      { level: "warning", code: "fiscal.lot_pending", message: "Lote a registrar na aplicação." },
    ],
  });
  mount(<SaleFiscalSection sale={paidSale()} />);
  await userEvent.click(screen.getByRole("button", { name: "Visualizar prévia da nota" }));
  const conference = within(await screen.findByRole("region", { name: "Conferência" }));
  const list = conference.getByRole("list");
  const items = within(list).getAllByRole("listitem");
  expect(items).toHaveLength(2);
  expect(Array.from(list.children)).toEqual(items);
  for (const item of items) expect(item).not.toHaveAttribute("role");
  const alert = within(items[0]!).getByRole("alert");
  expect(alert).toHaveTextContent("Erro: Confira os dados do emissor.");
  expect(alert.tagName).toBe("P");
  expect(items[1]).toHaveTextContent("Aviso: Lote a registrar na aplicação.");
  expect(within(items[1]!).queryByRole("alert")).not.toBeInTheDocument();
});
