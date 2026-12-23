// ADR-0066 (T-0103): a tela nova do Envio ao DATASUS. O que o navegador não prova sozinho: a ativação por unidade, os totais
// iguais às linhas, o caminho de cada correção, uma ação por clique, quem pode o quê e a leitura auditada só quando muda.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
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
    ).toMatch(/^\/catalogo\?voltar=envio&ficha=[0-9a-f-]+&item=[0-9a-f-]+$/);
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
    expect(send).toBeEnabled();
    expect(calls.decide).not.toHaveBeenCalled();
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
    await user.click(within(unit).getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(calls.saveSettings).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ requesterId: "DEMO-0002", enabled: false, version: 3 }),
      ),
    );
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
