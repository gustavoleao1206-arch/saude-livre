import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { CrmContactListPage } from "@/features/crm/contact-list";
import { CrmHistoryPage } from "@/features/crm/history";
import * as data from "@/features/crm/data";
import * as patients from "@/features/patients/data";
import { createCrmMock } from "@/mocks/crm/data";
import { getMockSession } from "@/mocks/session";
import { visibleNavigation } from "@/config/navigation";
import { commerceMockControls } from "@/mocks/commerce/store";
import { installBrowserMocks } from "../browser-mocks";
import { firstContact, reception, reset, unpublish } from "./fixtures";
vi.mock("@/features/crm/data", async () => ({ createCrmData: (await import("@/mocks/crm/data")).createCrmMock }));
vi.mock("@/features/patients/data", async () => ({
  createPatientsData: (await import("@/mocks/patients/data")).createPatientsMock,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/crm",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
});
const mount = (node: ReactNode = <CrmContactListPage />, session = reception()) =>
  render(<SessionProvider session={session}>{node}</SessionProvider>);
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name: label }), { target: { value } });
const open = async (name = "Ana Exemplo CRM") => {
  const card = await screen.findByRole("article", { name });
  await userEvent.click(within(card).getByRole("button", { name: "Registrar contato" }));
  return screen.getByRole("dialog");
};
it("mostra unidade, doses, contatos próprios e responsável, sem documentos ou nomes na URL", async () => {
  mount();
  const ana = await screen.findByRole("article", { name: "Ana Exemplo CRM" });
  expect(screen.getByText(/Unidade Ponta Verde/)).toBeVisible();
  expect(screen.getByText("Calculada em 27/11/2026")).toBeVisible();
  expect(within(ana).getByText(/A própria pessoa · Ana/)).toBeVisible();
  expect(within(ana).getByText("ana.crm@example.test")).toBeVisible();
  expect(within(ana).getByText("Hepatite B · 2ª dose")).toBeVisible();
  expect(within(ana).getAllByText("pode tomar desde 01/01/2026")).toHaveLength(2);
  expect(within(ana).getByText("Venda 101 · Hepatite B Exemplo")).toBeVisible();
  const minor = screen.getByRole("article", { name: "Bia Menor Exemplo" });
  expect(within(minor).getByText("12 anos · menor")).toBeVisible();
  expect(within(minor).getByText("Responsável legal · Daniela Responsável Exemplo")).toBeVisible();
  const whatsapp = screen.getByRole("article", { name: "Caio WhatsApp Exemplo" });
  expect(within(whatsapp).getByText("Canais autorizados: WhatsApp")).toBeVisible();
  expect(within(whatsapp).getByText("WhatsApp")).toBeVisible();
  expect(screen.queryByText(/CPF/)).not.toBeInTheDocument();
  for (const link of screen.getAllByRole("link", { name: "Histórico" }))
    expect(link.getAttribute("href")).toMatch(/^\/crm\/historico(?:\?personId=[a-f0-9-]+)?$/);
});
it("alterna abas por teclado, mostra preços e aviso das oportunidades", async () => {
  mount();
  await screen.findByRole("article", { name: "Ana Exemplo CRM" });
  screen.getByRole("tab", { name: "Doses compradas" }).focus();
  await userEvent.keyboard("{ArrowRight}");
  await screen.findByRole("article", { name: "Ana Exemplo CRM" });
  expect(screen.getByRole("complementary", { name: "Aviso das oportunidades" })).toHaveTextContent(
    "Ofertas pelo contato do cadastro. Não insista com quem pediu para não receber.",
  );
  expect(screen.getAllByText(/Vacina Dengue Exemplo ·/)[0]).toHaveTextContent("R$ 1.234,56");
  expect(screen.getByRole("tab", { name: "Oportunidades" })).toHaveAttribute("aria-selected", "true");
});
it.each([
  ["admin", true],
  ["admin", false],
  ["recepcao", true],
  ["recepcao", false],
] as const)("%s vê aviso fixo sem link de configurações (termo publicado: %s)", async (profile, published) => {
  if (!published) unpublish();
  const session = getMockSession(profile);
  const api = patients.createPatientsData(session);
  const terms = vi.spyOn(api, "consentTerms");
  vi.spyOn(patients, "createPatientsData").mockReturnValue(api);
  mount(<CrmContactListPage />, session);
  await userEvent.click(screen.getByRole("tab", { name: "Oportunidades" }));
  expect(await screen.findByRole("article", { name: "Ana Exemplo CRM" })).toBeVisible();
  const notice = screen.getByRole("complementary", { name: "Aviso das oportunidades" });
  expect(notice).toHaveTextContent("Ofertas pelo contato do cadastro. Não insista com quem pediu para não receber.");
  expect(within(notice).queryByRole("link")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Termos de consentimento em Configurações" })).not.toBeInTheDocument();
  expect(terms).not.toHaveBeenCalled();
});
it("pagina, filtra linha e limpa os resultados anteriores", async () => {
  vi.spyOn(data, "createCrmData").mockImplementation((session) => {
    const api = createCrmMock(session);
    return { ...api, contactList: (q) => api.contactList({ ...q, limit: 1 }) };
  });
  mount();
  await screen.findByRole("article", { name: "Ana Exemplo CRM" });
  expect(screen.getAllByRole("article")).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
  await screen.findByRole("article", { name: "Bia Menor Exemplo" });
  await userEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
  await screen.findByRole("article", { name: "Caio WhatsApp Exemplo" });
  expect(screen.queryByRole("button", { name: "Carregar mais" })).not.toBeInTheDocument();
  change("Linha do cartão", "influenza");
  await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
  expect(screen.getByText("Influenza (gripe) · Dose anual")).toBeVisible();
  expect(screen.queryByText("Hepatite B · 2ª dose")).not.toBeInTheDocument();
});
it("diálogo limita canais, marca linhas e não oferece campo de texto; Escape devolve foco", async () => {
  mount();
  const dialog = await open("Caio WhatsApp Exemplo");
  expect(
    within(within(dialog).getByRole("combobox", { name: "Canal" }))
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["WhatsApp"]);
  expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
  expect(within(dialog).getByRole("checkbox", { name: "Hepatite B" })).toBeChecked();
  expect(within(dialog).getByText("A conversa não fica no sistema.")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  expect(
    within(screen.getByRole("article", { name: "Caio WhatsApp Exemplo" })).getByRole("button", {
      name: "Registrar contato",
    }),
  ).toHaveFocus();
});
it("exige ao menos uma linha e resultado antes de salvar", async () => {
  mount();
  const dialog = await open("Caio WhatsApp Exemplo");
  await userEvent.click(within(dialog).getByRole("checkbox", { name: "Hepatite B" }));
  await userEvent.click(within(dialog).getByRole("button", { name: "Salvar contato" }));
  expect(await screen.findByText("Escolha ao menos uma vacina")).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Resultado" })).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("alert")).toHaveFocus();
});
it.each(["will_come", "bought", "not_interested"] as const)("%s retira a pessoa e anuncia 30 dias", async (outcome) => {
  mount();
  await open();
  change("Resultado", outcome);
  await userEvent.click(screen.getByRole("button", { name: "Salvar contato" }));
  await screen.findByText("Contato registrado. Sai das listas por 30 dias.");
  await waitFor(() => expect(screen.queryByRole("article", { name: "Ana Exemplo CRM" })).not.toBeInTheDocument());
  await userEvent.click(screen.getByRole("tab", { name: "Oportunidades" }));
  await screen.findByRole("article", { name: "Bia Menor Exemplo" });
  expect(screen.queryByRole("article", { name: "Ana Exemplo CRM" })).not.toBeInTheDocument();
});
it.each(["no_answer", "wrong_number"] as const)("%s mantém a pessoa com último contato", async (outcome) => {
  mount();
  await open();
  change("Resultado", outcome);
  await userEvent.click(screen.getByRole("button", { name: "Salvar contato" }));
  const card = await screen.findByRole("article", { name: "Ana Exemplo CRM" });
  expect(
    await within(card).findByText(`Último contato: 27/11/2026 · ${C.CRM_CONTACT_OUTCOME_LABELS[outcome]} · WhatsApp`),
  ).toBeVisible();
});
it.each(C.CRM_LISTS)("confirma retirada de autorização da finalidade de %s", async (list) => {
  mount();
  if (list === "offers") await userEvent.click(screen.getByRole("tab", { name: "Oportunidades" }));
  await open();
  change("Resultado", "opted_out");
  const region = screen.getByRole("region", { name: "Confirmar retirada da autorização" });
  expect(within(region).getByText(C.CONSENT_PURPOSE_LABELS[C.CRM_LIST_PURPOSE[list]])).toBeVisible();
  expect(within(region).getByText("Isso retira, agora, a autorização desta lista em todos os canais.")).toBeVisible();
  expect(within(region).getByText("Ela não volta para as listas desta finalidade.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Salvar contato" })).toBeDisabled();
  await userEvent.click(within(region).getByRole("checkbox"));
  await userEvent.click(screen.getByRole("button", { name: "Salvar contato" }));
  expect(
    await screen.findByText(
      `Autorização retirada: ${C.CONSENT_PURPOSE_LABELS[C.CRM_LIST_PURPOSE[list]]}. A pessoa não volta para as listas desta finalidade.`,
    ),
  ).toBeVisible();
  await waitFor(() => expect(screen.queryByRole("article", { name: "Ana Exemplo CRM" })).not.toBeInTheDocument());
});
it("crm.not_in_list recarrega e mostra a mensagem", async () => {
  const api = createCrmMock(reception());
  const load = vi.spyOn(api, "contactList");
  vi.spyOn(data, "createCrmData").mockReturnValue(api);
  mount();
  await open();
  const { input } = await firstContact("purchased", "will_come");
  await api.registerContact(input);
  change("Resultado", "no_answer");
  await userEvent.click(screen.getByRole("button", { name: "Salvar contato" }));
  await screen.findByText(/A lista foi recarregada/);
  expect(load.mock.calls.length).toBeGreaterThanOrEqual(2);
  await waitFor(() => expect(screen.queryByRole("article", { name: "Ana Exemplo CRM" })).not.toBeInTheDocument());
});
it.each(["crm.channel_not_allowed", "validation_failed"] as const)(
  "%s associa erro ao campo e mantém diálogo",
  async (code) => {
    const api = createCrmMock(reception());
    vi.spyOn(api, "registerContact").mockRejectedValue(
      new ProblemError(
        problemFromCode(code, {
          errors: [
            { path: code === "validation_failed" ? "groups" : "channel", message: "Confira a seleção autorizada." },
          ],
        }),
      ),
    );
    vi.spyOn(data, "createCrmData").mockReturnValue(api);
    mount();
    await open();
    change("Resultado", "no_answer");
    await userEvent.click(screen.getByRole("button", { name: "Salvar contato" }));
    expect(await screen.findByText("Confira a seleção autorizada.")).toBeVisible();
    expect(screen.getByRole("dialog")).toBeVisible();
  },
);
it("nega escrita por permissão e esconde CRM sem leitura", async () => {
  mount(<CrmContactListPage />, getMockSession("auditor"));
  await screen.findByRole("article", { name: "Ana Exemplo CRM" });
  expect(screen.queryByRole("button", { name: "Registrar contato" })).not.toBeInTheDocument();
  expect(
    visibleNavigation([])
      .flatMap((group) => group.items)
      .some((item) => item.id === "crm"),
  ).toBe(false);
  for (const profile of ["recepcao", "gerente"] as const)
    expect(getMockSession(profile).permissions).toEqual(expect.arrayContaining(["crm.read", "crm.contact"]));
});
it("access.forbidden durante registro muda para consulta", async () => {
  const api = createCrmMock(reception());
  vi.spyOn(api, "registerContact").mockRejectedValue(new ProblemError(problemFromCode("access.forbidden")));
  vi.spyOn(data, "createCrmData").mockReturnValue(api);
  mount();
  await open();
  change("Resultado", "no_answer");
  await userEvent.click(screen.getByRole("button", { name: "Salvar contato" }));
  await screen.findByText(/Seu papel permite apenas consultar/);
  expect(screen.queryByRole("button", { name: "Registrar contato" })).not.toBeInTheDocument();
});
it("histórico decrescente, paginado, filtrado por ID e com autorização retirada", async () => {
  const { api, input } = await firstContact();
  await api.registerContact(input);
  commerceMockControls.now = "2026-11-27T14:00:00Z";
  await api.registerContact({ ...input, outcome: "opted_out" });
  const history = vi.spyOn(api, "history");
  vi.spyOn(data, "createCrmData").mockReturnValue({ ...api, history: (q) => api.history({ ...q, limit: 1 }) });
  mount(<CrmHistoryPage personId={input.personId} />);
  expect(await screen.findByText("Autorização retirada")).toBeVisible();
  expect(screen.getByText("27/11/2026, 11:00")).toBeVisible();
  expect(history).toHaveBeenCalledWith(expect.objectContaining({ personId: input.personId, unitId: input.unitId }));
  await userEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
  await screen.findByText("27/11/2026, 10:00");
  expect(
    within(screen.getByRole("list", { name: "Contatos registrados" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([expect.stringContaining("Não quer mais receber"), expect.stringContaining("Não atendeu")]);
});
it("filtro de histórico inválido não busca todos os contatos", () => {
  const factory = vi.spyOn(data, "createCrmData");
  mount(<CrmHistoryPage personId="nome inválido" />);
  expect(screen.getByRole("alert")).toHaveTextContent("identificador da pessoa é inválido");
  expect(factory).not.toHaveBeenCalled();
});
it("descarta página atrasada depois de trocar filtro", async () => {
  const { api, input } = await firstContact();
  const initial = await api.contactList({ ...input, limit: 1 });
  let resolve!: (page: C.CrmContactListPage) => void;
  const pending = new Promise<C.CrmContactListPage>((done) => {
    resolve = done;
  });
  vi.spyOn(data, "createCrmData").mockReturnValue({
    ...api,
    contactList: (q) => (q.cursor ? pending : api.contactList({ ...q, limit: 1 })),
  });
  mount();
  await screen.findByRole("article", { name: "Ana Exemplo CRM" });
  await userEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
  change("Linha do cartão", "bcg");
  await screen.findByText("Ninguém para contatar nesta lista hoje.");
  await act(async () => resolve(initial));
  expect(screen.queryByRole("article")).not.toBeInTheDocument();
});

it("sem crm.read não busca dados nem permite abrir a área", () => {
  const factory = vi.spyOn(data, "createCrmData");
  mount(<CrmContactListPage />, getMockSession("aplicador"));
  expect(screen.getByText("Você não tem acesso ao CRM nesta unidade.")).toBeVisible();
  expect(factory).not.toHaveBeenCalled();
});
it("falha de lista permite recarregar sem mostrar vazio enganoso", async () => {
  const api = createCrmMock(reception());
  vi.spyOn(api, "contactList").mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")));
  vi.spyOn(data, "createCrmData").mockReturnValue(api);
  mount();
  await screen.findByRole("alert");
  expect(screen.queryByText("Ninguém para contatar nesta lista hoje.")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Recarregar" }));
  expect(await screen.findByRole("article", { name: "Ana Exemplo CRM" })).toBeVisible();
});
it("troca de unidade descarta resposta anterior e não conserva contatos na tela", async () => {
  const { api, input } = await firstContact();
  const first = await api.contactList(input);
  let resolve!: (page: C.CrmContactListPage) => void;
  const pending = new Promise<C.CrmContactListPage>((done) => {
    resolve = done;
  });
  vi.spyOn(data, "createCrmData").mockImplementation((session) => ({
    ...createCrmMock(session),
    contactList: (q) => (q.unitId === input.unitId ? pending : Promise.resolve({ ...first, items: [] })),
  }));
  const mounted = mount();
  const session = reception();
  session.activeUnitId = session.units[1]!.id;
  mounted.rerender(
    <SessionProvider session={session}>
      <CrmContactListPage />
    </SessionProvider>,
  );
  await screen.findByText("Ninguém para contatar nesta lista hoje.");
  await act(async () => resolve(first));
  expect(screen.queryByRole("article")).not.toBeInTheDocument();
  expect(screen.getByText(/Unidade Arapiraca/)).toBeVisible();
});
it("trocar resultado exige nova confirmação de retirada", async () => {
  mount();
  await open();
  change("Resultado", "opted_out");
  await userEvent.click(screen.getByRole("checkbox", { name: "Confirmo a retirada da autorização" }));
  change("Resultado", "no_answer");
  change("Resultado", "opted_out");
  expect(screen.getByRole("checkbox", { name: "Confirmo a retirada da autorização" })).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Salvar contato" })).toBeDisabled();
});
it("histórico da unidade mostra também o responsável do menor", async () => {
  const api = createCrmMock(reception());
  const unitId = reception().activeUnitId!;
  const minor = (await api.contactList({ unitId, list: "purchased" })).items[1]!;
  await api.registerContact({
    unitId,
    personId: minor.person.id,
    list: "purchased",
    channel: "whatsapp",
    outcome: "no_answer",
    groups: ["hepatitis_b"],
  });
  mount(<CrmHistoryPage />);
  expect(await screen.findByText("Quem foi contatado: Daniela Responsável Exemplo · Responsável legal")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Bia Menor Exemplo" })).toBeVisible();
});

it("pacotes preservam a fila do CRM em caso de indisponibilidade, sem mensagem ou contato duplicado", async () => {
  const api = createCrmMock(reception());
  const read = vi.spyOn(api, "contactList").mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")));
  const register = vi.spyOn(api, "registerContact");
  vi.spyOn(data, "createCrmData").mockReturnValue(api);
  mount(<CrmContactListPage packagesOnly />);
  await screen.findByRole("alert");
  expect(screen.queryByText("Ninguém para contatar nesta lista hoje.")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Recarregar" }));
  const card = await screen.findByRole("article", { name: "Ana Exemplo CRM" });
  expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ origin: "package", list: "purchased" }));
  expect(within(card).queryByText(/Influenza/)).toBeNull();
  await userEvent.click(screen.getAllByText(/Prévia do contato/)[0]!);
  const preview = screen.getAllByText(/Podemos combinar um horário/)[0]!;
  expect(preview).toBeVisible();
  expect(preview.textContent).not.toMatch(/hepatite|ana|exemplo|vacina|dose/i);
  expect(register).not.toHaveBeenCalled();
  await open();
  change("Resultado", "will_come");
  await userEvent.click(screen.getByRole("button", { name: "Salvar contato" }));
  await screen.findByText("Contato registrado. Sai das listas por 30 dias.");
  await waitFor(() => expect(screen.queryByRole("article", { name: "Ana Exemplo CRM" })).toBeNull());
  expect(register).toHaveBeenCalledTimes(1);
  expect(register).toHaveBeenCalledWith(
    expect.objectContaining({ origin: "package", list: "purchased", groups: ["hepatitis_b"] }),
  );
});
