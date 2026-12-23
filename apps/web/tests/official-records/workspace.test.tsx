// ADR-0066 (T-0103): a tela nova do Envio ao DATASUS. O que o navegador não prova sozinho: a ativação por unidade, os totais
// iguais às linhas, o caminho de cada correção, uma ação por clique, quem pode o quê e a leitura auditada só quando muda.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { NotificationItems } from "@/features/notifications/items";
import { BackToSends } from "@/features/official-records/back";
import { OfficialRecordsEntry } from "@/features/official-records/entry";
import { rememberSends, sendsHref } from "@/features/official-records/return";
import { OfficialRecordsProvider } from "@/features/official-records/rollout";
import { OfficialRecordsSettings } from "@/features/official-records/settings";
import { officialRecordUnits } from "@/features/official-records/units";
import { deadline, fixHref } from "@/features/official-records/view";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { SessionProvider } from "@/lib/session/session-provider";
import {
  createOfficialRecordsMock,
  officialRecordsStore,
  resetOfficialRecordsStore,
  sendId,
} from "@/mocks/official-records/data";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";

const nav = vi.hoisted(() => ({ search: "" }));
const calls = vi.hoisted(() => ({
  overview: vi.fn(),
  search: vi.fn(),
  detail: vi.fn(),
  resume: vi.fn(),
  resumeBatch: vi.fn(),
  decide: vi.fn(),
  markExternal: vi.fn(),
  saveSettings: vi.fn(),
  testConnection: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/aplicacoes/envios",
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock("@/features/official-records/data", async () => {
  const mock = await import("@/mocks/official-records/data");
  return {
    createOfficialRecordsData: (session: C.SessionContext) => {
      const api = mock.createOfficialRecordsMock(session) as unknown as Record<string, (...a: unknown[]) => unknown>;
      return Object.fromEntries(
        Object.entries(api).map(([name, run]) => [
          name,
          (...args: unknown[]) =>
            (calls as Record<string, (...a: unknown[]) => unknown>)[name]?.(...args) ?? run(...args),
        ]),
      );
    },
  };
});
vi.mock("@/features/applications/data", async () => {
  const mock = await import("@/mocks/applications/data");
  return { createApplicationsData: mock.createApplicationsData };
});

beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  installBrowserMocks();
  sessionStorage.clear();
  resetOfficialRecordsStore();
  nav.search = "";
  window.history.replaceState(null, "", "/aplicacoes/envios");
});

const session = (profile: MockProfile = "admin", extra: Partial<C.SessionContext> = {}): C.SessionContext => ({
  ...getMockSession(profile),
  ...extra,
});
const tree = (s: C.SessionContext, units = s.units.map((u) => u.id), page = <OfficialRecordsEntry />) => (
  <OfficialRecordsProvider units={units}>
    <SessionProvider session={s}>{page}</SessionProvider>
  </OfficialRecordsProvider>
);
const mount = (s = session()) => render(tree(s));
const table = () => screen.findByRole("table", { name: "Doses aplicadas e a situação do envio" });
const rows = async () =>
  within(await table())
    .getAllByRole("row")
    .slice(1);
const row = async (name: string) => (await rows()).find((r) => r.textContent?.includes(name))!;
const metric = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

describe("ativação por unidade", () => {
  it("a variável vazia não liga nada; a lista liga só as unidades da pessoa; o asterisco liga todas", () => {
    const s = session();
    const ids = s.units.map((u) => u.id);
    vi.stubEnv("OFFICIAL_RECORDS_REDESIGN_UNITS", "");
    expect(officialRecordUnits(s)).toEqual([]);
    vi.stubEnv("OFFICIAL_RECORDS_REDESIGN_UNITS", ` ${ids[1]!} , 90000000-0000-4000-8000-00000000ffff`);
    expect(officialRecordUnits(s)).toEqual([ids[1]]);
    vi.stubEnv("OFFICIAL_RECORDS_REDESIGN_UNITS", "*");
    expect(officialRecordUnits(s)).toEqual(ids);
  });

  it("a unidade fora da lista fica na tela anterior; ligada, a pessoa pode ir e voltar", async () => {
    const s = session();
    const view = render(tree(s, []));
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("Envios ao DataSUS (RNDS)");
    expect(screen.queryByRole("button", { name: "Voltar para a tela nova" })).not.toBeInTheDocument();
    view.rerender(tree(s));
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("Envio ao DATASUS");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Usar a tela anterior dos envios" }));
    await user.click(await screen.findByRole("button", { name: "Voltar para a tela nova" }));
    expect(await table()).toBeVisible();
  });
});

describe("totais e lista", () => {
  it("cada indicador filtra a mesma lista, e o número é o de linhas", async () => {
    const user = userEvent.setup();
    mount();
    await table();
    for (const [name, group] of [
      ["Exigem ação", "action"],
      ["Em processamento", "processing"],
      ["Em conferência", "review"],
      ["Confirmados", "confirmed"],
    ] as const) {
      const value = Number(within(metric(name)).getByText(/^\d+$/).textContent);
      await user.click(metric(name));
      await waitFor(async () => expect(await rows()).toHaveLength(value));
      expect(metric(name)).toHaveAttribute("aria-pressed", "true");
      expect(calls.search).toHaveBeenLastCalledWith(expect.objectContaining({ group }));
      await user.click(metric(name));
    }
    expect(window.location.search).toBe("");
  });

  it("os atrasados e os perto do prazo vêm primeiro, com uma ação só em cada linha", async () => {
    mount();
    const list = await rows();
    expect(list[0]).toHaveTextContent(/Atrasada há/);
    const texts = list.map((r) => r.textContent ?? "");
    const last = (re: RegExp) => texts.findLastIndex((t) => re.test(t));
    const first = (re: RegExp) => texts.findIndex((t) => re.test(t));
    expect(last(/Atrasada há/)).toBeLessThan(first(/Vence em/));
    expect(last(/Vence em/)).toBeLessThan(first(/Aceito em homologação/));
    for (const r of list) {
      const actions = within(r)
        .queryAllByRole("button")
        .filter((b) => !b.getAttribute("aria-label")?.startsWith("Abrir o envio de"));
      expect(actions.length + within(r).queryAllByRole("link").length).toBeLessThanOrEqual(1);
    }
  });

  it("indicador, situação e prazo valem um por vez: o número clicado é sempre o de linhas", async () => {
    const user = userEvent.setup();
    mount();
    await table();
    await user.click(metric("Exigem ação"));
    const late = screen.getByRole("button", { name: /atrasadas?$/ });
    const total = Number(/\d+/.exec(late.textContent!)![0]);
    await user.click(late);
    await waitFor(async () => expect(await rows()).toHaveLength(total));
    expect(metric("Exigem ação")).toHaveAttribute("aria-pressed", "false");
    expect(window.location.search).toBe("?prazo=atrasadas");
    expect(calls.search).toHaveBeenLastCalledWith(expect.not.objectContaining({ group: "action" }));
    await user.click(metric("Em conferência"));
    expect(window.location.search).toBe("?grupo=conferencia");
    const value = Number(within(metric("Em conferência")).getByText(/^\d+$/).textContent);
    await waitFor(async () => expect(await rows()).toHaveLength(value));
  });

  it("um endereço com os três filtros juntos usa só um, e a etiqueta mostra o que vale", async () => {
    window.history.replaceState(null, "", "/aplicacoes/envios?grupo=acao&situacao=exhausted&prazo=perto");
    mount();
    expect(await rows()).toHaveLength(1);
    expect(calls.search).toHaveBeenLastCalledWith(expect.objectContaining({ state: "exhausted" }));
    expect(calls.search).toHaveBeenLastCalledWith(expect.not.objectContaining({ deadline: "soon" }));
    expect(screen.queryByRole("button", { name: /Remover.*Exigem ação/ })).not.toBeInTheDocument();
  });

  it("sem ambiente liberado, os confirmados não aparecem como teste", async () => {
    const s = session();
    const real = await createOfficialRecordsMock(s).overview({ unitId: s.activeUnitId! });
    calls.overview.mockResolvedValue({ ...real, environment: null });
    mount(s);
    await table();
    expect(within(metric("Confirmados")).getByText("Aceitas pela RNDS")).toBeVisible();
    expect(screen.queryByText("Sem valor oficial")).not.toBeInTheDocument();
    expect(screen.getByText("Não liberado")).toBeVisible();
  });

  it("o botão de atualizar diz a hora da leitura e só gira quando a pessoa clica", async () => {
    const user = userEvent.setup();
    mount();
    await table();
    const button = screen.getByRole("button", { name: /^Atualizar agora\. Última leitura às \d{2}:\d{2}$/ });
    const reads = calls.search.mock.calls.length;
    await user.click(button);
    await waitFor(() => expect(calls.search.mock.calls.length).toBeGreaterThan(reads));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Atualizar agora/ })).toBeEnabled());
  });

  it("a homologação aparece em destaque, e o aceite dela não é verde nem 'confirmado'", async () => {
    mount();
    await table();
    expect(screen.getAllByText(/Homologação/i).length).toBeGreaterThan(0);
    expect(within(metric("Confirmados")).getByText("Sem valor oficial")).toBeVisible();
    expect(screen.queryByText("Confirmado pela RNDS")).not.toBeInTheDocument();
  });

  it("o nome digitado filtra a lista e os totais e nunca vai para o endereço", async () => {
    const user = userEvent.setup();
    mount();
    await table();
    await user.type(screen.getByRole("searchbox"), "Alice");
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    expect(calls.overview).toHaveBeenLastCalledWith(expect.objectContaining({ search: "Alice" }));
    expect(window.location.search).toBe("");
  });

  it("sem resultado, oferece limpar os filtros, inclusive a busca", async () => {
    window.history.replaceState(null, "", "/aplicacoes/envios?situacao=confirmed");
    const user = userEvent.setup();
    mount();
    await user.click((await screen.findAllByRole("button", { name: /Limpar/ }))[0]!);
    await waitFor(async () => expect((await rows()).length).toBeGreaterThan(5));
    expect(window.location.search).toBe("");
  });

  it("com falha na leitura, mostra o erro e deixa tentar de novo", async () => {
    calls.search.mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")));
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Recarregar" }));
    expect((await rows()).length).toBeGreaterThan(5);
  });

  it("consulta só os totais de tempo em tempo; a lista auditada volta a ser lida apenas quando algo mudou", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const s = session();
      mount(s);
      await table();
      const reads = calls.search.mock.calls.length;
      const totals = calls.overview.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(31_000));
      expect(calls.overview.mock.calls.length).toBeGreaterThan(totals);
      expect(calls.search).toHaveBeenCalledTimes(reads);
      await createOfficialRecordsMock(s).resume(sendId(4), "retry");
      await act(() => vi.advanceTimersByTimeAsync(31_000));
      await waitFor(() => expect(calls.search.mock.calls.length).toBeGreaterThan(reads));
      expect(await row("Davi Exemplo")).toHaveTextContent("Na fila");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("correção e ação", () => {
  it("leva ao cadastro certo com o campo aberto e guarda o caminho de volta", async () => {
    mount();
    const professional = within(await row("Alice Exemplo")).getByRole("link", { name: /Corrigir cadastro/ });
    expect(professional.getAttribute("href")).toMatch(/^\/usuarios\/[0-9a-f-]+\?voltar=envio&abrir=cns$/);
    const patient = within(await row("Bento Modelo")).getByRole("link", { name: /Corrigir cadastro/ });
    expect(patient.getAttribute("href")).toMatch(/^\/pacientes\/[0-9a-f-]+\/editar\?voltar=envio&abrir=cpf$/);
    expect(
      within(await row("Cecília Teste"))
        .getByRole("link", { name: /Abrir o catálogo/ })
        .getAttribute("href"),
    ).toMatch(/^\/catalogo\?voltar=envio&ficha=[0-9a-f-]+&item=[0-9a-f-]+&secao=integracoes&abrir=datasus$/);
  });

  it("a volta mantém os filtros e a dose aberta, e só aparece para quem saiu daqui", () => {
    window.history.replaceState(null, "", `/aplicacoes/envios?grupo=acao&dose=${sendId(1)}`);
    rememberSends();
    window.history.replaceState(null, "", "/usuarios/x?voltar=envio");
    expect(sendsHref()).toBe(`/aplicacoes/envios?grupo=acao&dose=${sendId(1)}`);
    const { rerender } = render(<BackToSends />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    nav.search = "voltar=envio";
    rerender(<BackToSends key="2" />);
    expect(screen.getByRole("link")).toHaveAttribute("href", sendsHref());
  });

  it("o clique duplo em 'Tentar de novo' pede uma vez só, e a linha acompanha", async () => {
    const user = userEvent.setup();
    mount();
    const button = within(await row("Davi Exemplo")).getByRole("button", { name: /Tentar de novo/ });
    await user.dblClick(button);
    await waitFor(async () => expect(await row("Davi Exemplo")).toHaveTextContent("Na fila"));
    expect(calls.resume).toHaveBeenCalledTimes(1);
    expect(calls.resume).toHaveBeenCalledWith(sendId(4), "retry");
  });

  it("a espera de uma dose não trava as outras", async () => {
    const user = userEvent.setup();
    let release = () => {};
    calls.resume.mockImplementationOnce(() => new Promise((_, reject) => (release = () => reject(new Error("x")))));
    mount();
    await user.click(within(await row("Davi Exemplo")).getByRole("button", { name: /Tentar de novo/ }));
    await user.click(within(await row("Iara Exemplo")).getByRole("button", { name: /Consultar agora/ }));
    await waitFor(() => expect(calls.resume).toHaveBeenCalledTimes(2));
    await waitFor(async () => expect(await row("Iara Exemplo")).toHaveTextContent("Aceito em homologação"));
    act(() => release());
    await waitFor(async () =>
      expect(within(await row("Davi Exemplo")).getByRole("button", { name: /Tentar de novo/ })).toBeEnabled(),
    );
  });

  it("várias paradas voltam juntas à fila; a que precisa de correção fica de fora", async () => {
    const user = userEvent.setup();
    mount();
    await table();
    const all = screen.getByRole("button", { name: "Tentar todas de novo (2)" });
    await user.dblClick(all);
    await waitFor(async () => expect(await row("Davi Exemplo")).toHaveTextContent("Na fila"));
    expect(calls.resumeBatch).toHaveBeenCalledTimes(1);
    expect(calls.resumeBatch).toHaveBeenCalledWith({
      unitId: session().activeUnitId,
      applicationIds: expect.not.arrayContaining([sendId(3)]) as string[],
    });
    expect(await row("Cecília Teste")).toHaveTextContent("Recusado pela RNDS");
    expect(screen.queryByRole("button", { name: /Tentar todas de novo/ })).not.toBeInTheDocument();
  });

  it("a retificação recusada pode ser deixada como está, com aviso, motivo e confirmação", async () => {
    const user = userEvent.setup();
    mount();
    // Na linha, só a ação principal: desistir fica no painel.
    expect(within(await row("Tereza Modelo")).queryByRole("button", { name: /Manter como está/ })).toBeNull();
    await user.click(within(await row("Tereza Modelo")).getByRole("button", { name: /Abrir o envio/ }));
    await user.click(await screen.findByRole("button", { name: "Manter como está" }));
    const dialog = await screen.findByRole("dialog", { name: "Manter como está na RNDS" });
    expect(within(dialog).getByText(/não pode mais ser retificada por aqui/)).toBeVisible();
    await user.type(within(dialog).getByRole("textbox"), "O registro aceito está certo");
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "Manter como está" }));
    await waitFor(() =>
      expect(calls.decide).toHaveBeenCalledWith(sendId(17), {
        decision: "keep",
        reason: "O registro aceito está certo",
        confirm: true,
      }),
    );
    await user.keyboard("{Escape}");
    await waitFor(async () => expect(await row("Tereza Modelo")).toHaveTextContent("Aceito em homologação"));
  });

  it("o confirmado não oferece reenvio nem consulta", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(within(await row("Rafaela Teste")).getByRole("button", { name: /Abrir o envio/ }));
    const panel = await screen.findByRole("dialog", { name: "Rafaela Teste" });
    await within(panel).findByText("O que aconteceu");
    expect(within(panel).queryByRole("button", { name: /Tentar de novo|Consultar agora/ })).not.toBeInTheDocument();
  });

  it("o painel conta o que aconteceu e fecha sem perder os filtros", async () => {
    window.history.replaceState(null, "", "/aplicacoes/envios?grupo=conferencia");
    const user = userEvent.setup();
    mount();
    await user.click(within(await row("Iara Exemplo")).getByRole("button", { name: /Abrir o envio/ }));
    const panel = await screen.findByRole("dialog", { name: "Iara Exemplo" });
    expect(await within(panel).findByText("Sem resposta da RNDS")).toBeVisible();
    expect(within(panel).getByText(/Próxima tentativa automática/)).toBeVisible();
    expect(window.location.search).toContain(`dose=${sendId(7)}`);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(window.location.search).toBe("?grupo=conferencia");
  });

  it("retificar mostra o que muda e só segue com motivo e confirmação", async () => {
    const user = userEvent.setup();
    mount();
    // Numa dose aceita, a linha não pede nada: retificar fica no painel.
    expect(within(await row("Olívia Exemplo")).queryByRole("button", { name: /Retificar/ })).not.toBeInTheDocument();
    await user.click(within(await row("Olívia Exemplo")).getByRole("button", { name: /Abrir o envio/ }));
    await user.click(await screen.findByRole("button", { name: /^Retificar/ }));
    const dialog = await screen.findByRole("dialog", { name: "Retificar o registro oficial" });
    expect(within(dialog).getByText("Código do fabricante")).toBeVisible();
    const send = within(dialog).getByRole("button", { name: "Enviar a retificação" });
    expect(send).toBeDisabled();
    await user.type(within(dialog).getByRole("textbox"), "Fabricante conferido na embalagem");
    expect(send).toBeDisabled();
    await user.click(within(dialog).getByRole("checkbox", { name: /Conferi os dados/ }));
    await user.click(send);
    await waitFor(() =>
      expect(calls.decide).toHaveBeenCalledWith(sendId(13), {
        decision: "replace",
        reason: "Fabricante conferido na embalagem",
        confirm: true,
      }),
    );
    // O painel continua aberto, já com a nova situação; ao fechar, a linha acompanha.
    expect(await screen.findByText("Retificação pedida")).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(async () => expect(await row("Olívia Exemplo")).toHaveTextContent("Retificação em envio"));
  });

  it("a exclusão remota exige a causa oficial; nada sai sozinho", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/aplicacoes/envios?situacao=exclusion_decision");
    mount();
    await user.click(within(await row("Elisa Modelo")).getByRole("button", { name: /Decidir/ }));
    const dialog = await screen.findByRole("dialog", { name: /A aplicação foi estornada/ });
    await user.click(within(dialog).getByRole("radio", { name: /Excluir da RNDS/ }));
    await user.type(within(dialog).getByRole("textbox"), "Registro lançado para a pessoa errada");
    await user.click(within(dialog).getByRole("checkbox"));
    const send = within(dialog).getByRole("button", { name: "Excluir da RNDS" });
    expect(send).toBeDisabled();
    await user.click(
      within(dialog).getByRole("radio", { name: C.OFFICIAL_RECORD_EXCLUSION_CAUSE_LABELS.wrong_patient }),
    );
    // Trocar a escolha ou a causa pede a confirmação de novo.
    expect(send).toBeDisabled();
    await user.click(within(dialog).getByRole("checkbox"));
    expect(send).toBeEnabled();
    await user.click(within(dialog).getByRole("radio", { name: /Manter na RNDS/ }));
    expect(within(dialog).getByRole("checkbox")).not.toBeChecked();
    expect(within(dialog).getByRole("button", { name: "Confirmar" })).toBeDisabled();
    expect(calls.decide).not.toHaveBeenCalled();
  });

  it("a dose aplicada de novo espera o registro anterior, e o painel leva até ele", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/aplicacoes/envios?situacao=previous_record");
    mount();
    const line = await row("Elisa Modelo");
    expect(line).toHaveTextContent("Espera o registro anterior");
    expect(within(line).queryByRole("button", { name: /Já foi registrada|Tentar|Liberar/ })).toBeNull();
    await user.click(within(line).getByRole("button", { name: /Abrir o envio/ }));
    const panel = await screen.findByRole("dialog", { name: "Elisa Modelo" });
    // Mandar as duas é exceção: a pergunta diz o risco e pede motivo.
    await user.click(await within(panel).findByRole("button", { name: "Liberar para envio" }));
    const dialog = await screen.findByRole("dialog", { name: "Enviar mesmo com o anterior na RNDS" });
    expect(dialog).toHaveTextContent("pode ficar com dois registros");
    expect(within(dialog).getByRole("button", { name: "Enviar mesmo assim" })).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    await user.click(await screen.findByRole("button", { name: "Abrir o registro anterior" }));
    expect(await screen.findByText("Estornada depois do envio")).toBeVisible();
    expect(await screen.findByRole("button", { name: "Decidir" })).toBeVisible();
    expect(calls.decide).not.toHaveBeenCalled();
  });

  it("o registro corrigido na Central leva ao novo, que mostra as duas versões e não fala em exclusão (ADR-0072)", async () => {
    const user = userEvent.setup();
    const api = createOfficialRecordsMock(session());
    const index = officialRecordsStore(session()).rows.findIndex(
      (r) => r.detail.item.patient.name === "Olívia Exemplo",
    );
    const fresh = await api.detail(sendId(index + 1));
    const old = sendId(index + 2);
    calls.detail.mockImplementation((id: string) =>
      id === old
        ? Promise.resolve(
            C.OfficialRecordDetailSchema.parse({
              ...fresh,
              item: { ...fresh.item, applicationId: old, state: "corrected", group: null, action: null, issue: null },
              actions: [],
              changes: [],
              correctedById: fresh.item.applicationId,
              events: [
                ...fresh.events,
                { ...fresh.events[0]!, kind: "unchanged", title: "Nada a enviar", detail: null, actor: null },
              ],
            }),
          )
        : undefined,
    );
    window.history.replaceState(null, "", `/aplicacoes/envios?dose=${old}`);
    mount();
    const panel = await screen.findByRole("dialog", { name: "Olívia Exemplo" });
    expect(await within(panel).findByText("Corrigida por outro registro")).toBeVisible();
    expect(within(panel).getByText("Nada a enviar")).toBeVisible();
    expect(within(panel).queryByRole("button", { name: /Decidir|Retificar|Tentar/ })).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "Abrir o registro corrigido" }));
    await waitFor(() => expect(window.location.search).toBe(`?dose=${fresh.item.applicationId}`));
    await waitFor(() => expect(screen.queryByText("Corrigida por outro registro")).not.toBeInTheDocument());
  });

  it("o aviso do sino abre as atrasadas inteiras, sem a busca que ficou da última visita (ADR-0072)", async () => {
    const user = userEvent.setup();
    const view = mount();
    await table();
    await user.type(screen.getByRole("searchbox"), "Alice");
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    view.unmount();
    const notice = C.NotificationSchema.parse({
      source: "official_records",
      kind: "send_late",
      entityType: null,
      key: "official_records:send_late:20261223-t8a1b2-0123456789ab",
      severity: "critical",
      unitId: session().activeUnitId,
      unitName: "Unidade Fictícia",
      message: "2 registros fora do prazo de envio ao DATASUS",
      refId: null,
      at: "2026-12-23T12:00:00.000Z",
      seen: false,
    });
    const bell = render(<NotificationItems items={[notice]} />);
    const link = screen.getByRole("link", { name: notice.message });
    expect(link).toHaveAttribute("href", "/aplicacoes/envios?prazo=atrasadas");
    link.addEventListener("click", (e) => e.preventDefault());
    await user.click(link);
    bell.unmount();
    window.history.replaceState(null, "", link.getAttribute("href"));
    calls.overview.mockClear();
    mount();
    const totals = await createOfficialRecordsMock(session()).overview({ unitId: session().activeUnitId! });
    await waitFor(async () => expect(await rows()).toHaveLength(totals.late));
    expect(totals.late).toBeGreaterThan(1);
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(calls.overview.mock.calls.every(([filter]) => !(filter as { search?: string }).search)).toBe(true);
  });

  it("as anteriores ao início são marcadas em lote, com motivo, e saem da conferência", async () => {
    const user = userEvent.setup();
    mount();
    await table();
    await user.click(screen.getByRole("checkbox", { name: /doses anteriores ao início/ }));
    await user.click(screen.getByRole("button", { name: "Já foram registradas (2)" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox"), "Conferidas no SI-PNI em lote");
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "Marcar como registradas" }));
    await waitFor(() => expect(calls.markExternal).toHaveBeenCalledTimes(1));
    await waitFor(async () => expect(await row("João Modelo")).toHaveTextContent("Registrada por outra via"));
  });
});

describe("permissões", () => {
  it("sem ler aplicações, a tela não consulta nada", () => {
    mount(session("financeiro"));
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
    expect(calls.overview).not.toHaveBeenCalled();
  });
  it("quem aplica não vê decisão, configuração, outra unidade nem o cadastro que não pode abrir", async () => {
    mount(session("aplicador"));
    await table();
    expect(screen.queryByRole("link", { name: "Configuração" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: /Unidades/ })).not.toBeInTheDocument();
    expect(within(await row("Alice Exemplo")).queryByRole("link")).not.toBeInTheDocument();
    expect(calls.search).toHaveBeenLastCalledWith(
      expect.objectContaining({ unitId: getMockSession("aplicador").activeUnitId }),
    );
    await userEvent.setup().click(within(await row("Olívia Exemplo")).getByRole("button", { name: /Abrir o envio/ }));
    expect(await screen.findByText("O que aconteceu")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Retificar/ })).not.toBeInTheDocument();
  });
  it("no painel, quem não corrige sabe a quem pedir", async () => {
    const user = userEvent.setup();
    mount(session("aplicador"));
    await user.click(within(await row("Alice Exemplo")).getByRole("button", { name: /Abrir o envio/ }));
    expect(await screen.findByText("Peça ao administrador para completar o cadastro do profissional.")).toBeVisible();
  });
});

describe("prazo e endereços", () => {
  const item = () => officialRecordsStore(session()).rows[0]!.detail.item;
  it("o prazo em palavras: atrasada, perto e folgada; sem prazo correndo, nada", () => {
    const at = new Date("2026-12-22T12:00:00Z");
    const of = (deadlineAt: string | null, extra = {}) =>
      deadline({ ...item(), deadlineAt, late: false, dueSoon: false, ...extra }, at);
    expect(of("2026-12-22T09:00:00Z", { late: true })).toMatchObject({ text: "Atrasada há 3 h", tone: "danger" });
    expect(of("2026-12-22T13:30:00Z", { dueSoon: true })).toMatchObject({
      text: "Vence em 1 h 30 min",
      tone: "warning",
    });
    expect(of("2026-12-23T12:00:00Z")).toMatchObject({ tone: "neutral" });
    expect(of(null)).toBeNull();
  });
  it("nenhum endereço de correção leva nome ou documento", () => {
    const s = session();
    for (const target of C.OFFICIAL_RECORD_TARGETS) {
      const href = fixHref(s, item(), { code: "x", message: "x", target, targetId: sendId(1) });
      if (href) expect(decodeURIComponent(href)).not.toMatch(/Alice|CPF|\*\*\*/);
    }
  });
});

describe("configuração", () => {
  const open = (s = session()) => render(tree(s, [], <OfficialRecordsSettings />));
  const card = async (name: string) => (await screen.findByRole("heading", { level: 2, name })).closest("section")!;
  it("só o administrador das unidades abre", () => {
    open(session("gerente"));
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  });
  it("mostra o que falta em cada unidade e o teste não cria dose", async () => {
    const user = userEvent.setup();
    open();
    const pending = await card("Arapiraca");
    expect(within(pending).getByText("Falta o CNES no cadastro da unidade.")).toBeVisible();
    expect(within(pending).getByRole("link", { name: "Abrir a unidade" }).getAttribute("href")).toMatch(
      /^\/unidades\?voltar=envio&unidade=/,
    );
    const ready = await card("Ponta Verde");
    const before = officialRecordsStore(session()).rows.length;
    await user.click(within(ready).getByRole("button", { name: "Testar conexão" }));
    await waitFor(() => expect(calls.testConnection).toHaveBeenCalledTimes(1));
    expect(officialRecordsStore(session()).rows).toHaveLength(before);
  });
  it("trocar a credencial desliga o envio até um novo teste", async () => {
    const user = userEvent.setup();
    open();
    const unit = await card("Ponta Verde");
    await user.click(within(unit).getByRole("button", { name: "Alterar ou pausar" }));
    const field = within(unit).getByLabelText("Identificador do solicitante");
    await user.clear(field);
    await user.type(field, "DEMO-0002");
    expect(within(unit).getByRole("checkbox", { name: /Enviar as doses/ })).toBeDisabled();
    expect(within(unit).getByRole("status")).toHaveTextContent(/Salvar vai pausar o envio desta unidade/);
    await user.click(within(unit).getByRole("button", { name: "Salvar e pausar" }));
    await waitFor(() =>
      expect(calls.saveSettings).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ requesterId: "DEMO-0002", enabled: false, version: 3 }),
      ),
    );
  });
  it("a unidade ligada continua ligada ao mudar só a validade, mesmo com a RNDS fora do ar", async () => {
    officialRecordsStore(session()).settings[0]!.readyToEnable = false;
    const user = userEvent.setup();
    open();
    const unit = await card("Ponta Verde");
    await user.click(within(unit).getByRole("button", { name: "Alterar ou pausar" }));
    const save = within(unit).getByRole("button", { name: "Salvar" });
    expect(save).toBeDisabled();
    fireEvent.change(within(unit).getByLabelText(/Validade da credencial/), { target: { value: "2028-01-31" } });
    expect(within(unit).queryByText(/Salvar vai pausar/)).not.toBeInTheDocument();
    await user.click(save);
    await waitFor(() =>
      expect(calls.saveSettings).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ validUntil: "2028-01-31", enabled: true }),
      ),
    );
    expect(await within(unit).findByText("Ligado")).toBeVisible();
  });
  it("pausar é um ato declarado, e a unidade volta com o início que já tinha, que está no passado", async () => {
    const user = userEvent.setup();
    open();
    const unit = await card("Ponta Verde");
    const start = officialRecordsStore(session()).settings[0]!.credential!.sendsFrom;
    await user.click(within(unit).getByRole("button", { name: "Alterar ou pausar" }));
    await user.click(within(unit).getByRole("checkbox", { name: /Enviar as doses/ }));
    await user.click(within(unit).getByRole("button", { name: "Salvar e pausar" }));
    await user.click(await within(unit).findByRole("button", { name: "Alterar ou ligar" }));
    await user.click(within(unit).getByRole("checkbox", { name: /Enviar as doses/ }));
    expect(within(unit).getByText(/As doses aplicadas durante a pausa também serão enviadas/)).toBeVisible();
    const field = within(unit).getByLabelText(/Enviar as doses aplicadas a partir de/);
    expect(field).toBeValid();
    expect(field).not.toHaveAttribute("min");
    await user.click(within(unit).getByRole("checkbox", { name: /nenhum outro sistema/ }));
    await user.click(within(unit).getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(calls.saveSettings).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({ enabled: true, sendsFrom: start, soleSender: true }),
      ),
    );
    // Um início novo continua sem poder ficar no passado.
    await user.click(await within(unit).findByRole("button", { name: "Alterar ou pausar" }));
    const again = within(unit).getByLabelText(/Enviar as doses aplicadas a partir de/);
    fireEvent.change(again, { target: { value: "2020-01-01T08:00" } });
    expect(again).toHaveAttribute("min");
    expect(again).toBeInvalid();
  });
  it("com a configuração mudada por outra pessoa, recarregar traz os valores novos", async () => {
    const user = userEvent.setup();
    open();
    const unit = await card("Ponta Verde");
    await user.click(within(unit).getByRole("button", { name: "Alterar ou pausar" }));
    const current = officialRecordsStore(session()).settings[0]!.credential!;
    current.version = 9;
    current.requesterId = "DEMO-0009";
    const field = within(unit).getByLabelText("Identificador do solicitante");
    await user.clear(field);
    await user.type(field, "DEMO-0002");
    await user.click(within(unit).getByRole("button", { name: "Salvar e pausar" }));
    await user.click(await within(unit).findByRole("button", { name: "Recarregar" }));
    await waitFor(async () => {
      const value = within(await card("Ponta Verde"));
      expect(value.queryByLabelText("Identificador do solicitante") ?? value.getByText("DEMO-0009")).toBeVisible();
      expect(value.queryByDisplayValue("DEMO-0002")).not.toBeInTheDocument();
    });
  });
  it("ligar pede a confirmação de que nenhum outro sistema envia", async () => {
    const db = officialRecordsStore(session());
    db.settings[0]!.credential!.enabled = false;
    db.settings[0]!.credential!.sendsFrom = null;
    const user = userEvent.setup();
    open();
    const unit = await card("Ponta Verde");
    await user.click(within(unit).getByRole("button", { name: "Alterar ou ligar" }));
    await user.click(within(unit).getByRole("checkbox", { name: /Enviar as doses/ }));
    await user.click(within(unit).getByRole("button", { name: "Salvar" }));
    expect(await within(unit).findByText("Informe o início do envio")).toBeVisible();
    expect(within(unit).getByText("Confirme que nenhum outro sistema vai enviar")).toBeVisible();
    expect(calls.saveSettings).not.toHaveBeenCalled();
  });
});
