// ADR-0075 (T-0112): o Envio ao DATASUS da matriz. O que o navegador não prova sozinho: quem é matriz, a filial igual à de
// hoje, o que cada estado pode afirmar, a falha que não vira zero, as leituras sem repetição e as mesmas travas de sempre.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { forgetRemembered } from "@/features/finance/workspace/url";
import { OfficialRecordsEntry } from "@/features/official-records/entry";
import {
  beforeEnabling,
  beforeTest,
  connectionText,
  EXPLAINED,
  lastAcceptance,
  openLabel,
  situation,
} from "@/features/official-records/matrix/model";
import { MatrixProvider } from "@/features/official-records/matrix/rollout";
import { OfficialRecordsSettingsEntry } from "@/features/official-records/matrix/settings-entry";
import { officialRecordMatrixUnits } from "@/features/official-records/matrix/units";
import { OfficialRecordsProvider } from "@/features/official-records/rollout";
import { canRetryTogether } from "@/features/official-records/view";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { SessionProvider } from "@/lib/session/session-provider";
import {
  createOfficialRecordsMock,
  officialRecordsMockControls,
  officialRecordsStore,
  officialRecordsWorlds,
  resetOfficialRecordsStore,
} from "@/mocks/official-records/data";
import { getMatrixSession, seedMatrix, type MatrixScenario } from "@/mocks/official-records/matrix";
import type { MockProfile } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";

const calls = vi.hoisted(() => ({
  overview: vi.fn(),
  search: vi.fn(),
  detail: vi.fn(),
  resume: vi.fn(),
  resumeBatch: vi.fn(),
  decide: vi.fn(),
  markExternal: vi.fn(),
  settings: vi.fn(),
  saveSettings: vi.fn(),
  testConnection: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/aplicacoes/envios",
  useSearchParams: () => new URLSearchParams(""),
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

const WRITES = ["resume", "resumeBatch", "decide", "markExternal", "saveSettings", "testConnection"] as const;
const session = (profile: MockProfile = "admin", extra: Partial<C.SessionContext> = {}): C.SessionContext => ({
  ...getMatrixSession(profile),
  ...extra,
});
const [MATRIX, BRANCH] = session().units as [C.SessionContext["units"][number], C.SessionContext["units"][number]];
const world = (scenario: MatrixScenario) => {
  resetOfficialRecordsStore();
  officialRecordsWorlds.set(session().tenant.id, () => seedMatrix(scenario));
};

beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  installBrowserMocks();
  sessionStorage.clear();
  // O texto da busca fica na memória da página, por unidade: cada caso começa sem o do anterior.
  forgetRemembered("envio-datasus");
  officialRecordsMockControls.now = null;
  world("movimento");
  window.history.replaceState(null, "", "/aplicacoes/envios");
});

/** Como o layout monta: a chave da matriz passa pela função do servidor. `null` é a chave vazia. */
const tree = (s: C.SessionContext, key: string | null = "*", page: ReactNode = <OfficialRecordsEntry />) => {
  vi.stubEnv("OFFICIAL_RECORDS_MATRIX_UNITS", key ?? "");
  return (
    <OfficialRecordsProvider units={s.units.map((u) => u.id)}>
      <MatrixProvider units={officialRecordMatrixUnits(s)}>
        <SessionProvider session={s}>{page}</SessionProvider>
      </MatrixProvider>
    </OfficialRecordsProvider>
  );
};
const queue = () => screen.findByRole("table", { name: "Fila de aplicações do envio ao DATASUS" });
const rows = async () =>
  within(await queue())
    .getAllByRole("row")
    .slice(1);
const block = () => screen.getByRole("region", { name: "Situação do envio" });
const card = (name: string) =>
  within(screen.getByRole("region", { name: "Aplicações por situação do envio" })).getByRole("button", {
    name: new RegExp(name),
  });
const fail = (code: C.ProblemCode = "internal_error") => new ProblemError(problemFromCode(code));

describe("quem vê a tela da matriz", () => {
  it("só a unidade que está na chave e é matriz pelo CNPJ, mesmo com asterisco", () => {
    const units = (key: string, s = session()) => {
      vi.stubEnv("OFFICIAL_RECORDS_MATRIX_UNITS", key);
      return officialRecordMatrixUnits(s);
    };
    expect(units("")).toEqual([]);
    expect(units("*")).toEqual([MATRIX.id]);
    expect(units(` ${MATRIX.id} ,${BRANCH.id}, 90000000-0000-4000-8000-00000000ffff`)).toEqual([MATRIX.id]);
    expect(units(BRANCH.id)).toEqual([]);
    // Nem o nome nem a posição na lista decidem.
    const renamed = session("admin", {
      units: [
        { ...BRANCH, name: "Matriz" },
        { ...MATRIX, name: "Filial" },
      ],
    });
    expect(units("*", renamed)).toEqual([MATRIX.id]);
  });

  it("na filial, a lista e a configuração saem iguais às de hoje, sem nenhuma gravação", async () => {
    const branch = session("admin", { activeUnitId: BRANCH.id });
    officialRecordsMockControls.now = "2026-12-23T15:00:00Z";
    const html = async (key: string | null, page: ReactNode, ready: () => Promise<unknown>) => {
      world("movimento");
      const view = render(tree(branch, key, page));
      await ready();
      const out = view.container.innerHTML.replace(/_r_\w+_|radix-[\w:«»-]+/g, "");
      view.unmount();
      return out;
    };
    const list = () => screen.findByRole("table", { name: "Doses aplicadas e a situação do envio" });
    const settings = () => screen.findByRole("heading", { level: 2, name: BRANCH.name });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T15:00:00Z") });
    expect(await html("*", <OfficialRecordsEntry />, list)).toBe(await html(null, <OfficialRecordsEntry />, list));
    expect(await html("*", <OfficialRecordsSettingsEntry />, settings)).toBe(
      await html(null, <OfficialRecordsSettingsEntry />, settings),
    );
    for (const name of WRITES) expect(calls[name]).not.toHaveBeenCalled();
  });

  it("com a chave vazia, a matriz continua na tela de hoje, sem atalho para a nova", async () => {
    render(tree(session(), null));
    expect(await screen.findByRole("table", { name: "Doses aplicadas e a situação do envio" })).toBeVisible();
    expect(screen.queryByText(/Matriz responsável pelo envio/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /tela da matriz/ })).not.toBeInTheDocument();
  });

  it("trocar para a filial recomeça a tela: nada da matriz fica para trás", async () => {
    const view = render(tree(session()));
    await queue();
    expect(screen.getByText("Alice Exemplo")).toBeVisible();
    view.rerender(tree(session("admin", { activeUnitId: BRANCH.id })));
    await screen.findByRole("table", { name: "Doses aplicadas e a situação do envio" });
    expect(screen.queryByText("Alice Exemplo")).not.toBeInTheDocument();
    expect(screen.queryByText(MATRIX.name)).not.toBeInTheDocument();
    expect(calls.search).toHaveBeenLastCalledWith(expect.objectContaining({ unitId: BRANCH.id }));
  });

  it("vai à tela anterior e volta, também pela configuração, sem mexer na preferência da outra tela", async () => {
    const user = userEvent.setup();
    const view = render(tree(session()));
    await queue();
    await user.click(screen.getByRole("button", { name: "Usar a tela anterior dos envios" }));
    expect(await screen.findByRole("table", { name: "Doses aplicadas e a situação do envio" })).toBeVisible();
    view.rerender(tree(session(), "*", <OfficialRecordsSettingsEntry />));
    expect(await screen.findByRole("heading", { level: 2, name: BRANCH.name })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Voltar para a tela da matriz" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Configuração da matriz" })).toBeVisible();
    expect(sessionStorage).toHaveLength(0);
  });
});

describe("o que cada estado pode afirmar", () => {
  const CHANNELS = Object.keys(C.OFFICIAL_RECORD_CHANNEL_MESSAGES) as C.OfficialRecordChannelState[];
  const at = "2026-12-21T17:00:00.000Z";

  it("'Envio ativo' só com produção, canal pronto e uma confirmação oficial", () => {
    for (const environment of [null, "simulated", "homologation", "production"] as const)
      for (const channel of CHANNELS)
        for (const lastConfirmedAt of [null, at]) {
          const said = situation({ environment, lastConfirmedAt }, channel, null);
          const proven = environment === "production" && channel === "ready" && lastConfirmedAt !== null;
          expect(said.title === "Envio ativo", `${String(environment)} ${channel}`).toBe(proven);
          expect(said.tone === "success").toBe(proven);
          if (environment === "homologation" && !["disabled", "simulated"].includes(channel))
            expect(said.text).toContain("não valem como confirmação oficial");
        }
  });

  it("a data de um aceite só é 'oficial' quando o ambiente é a produção", () => {
    const of = (environment: C.OfficialRecordEnvironment | null, lastConfirmedAt: string | null) =>
      lastAcceptance({ environment, lastConfirmedAt }, "America/Maceio");
    expect(of("production", at)).toEqual({ label: "Última confirmação oficial", value: "21/12/2026, 14:00" });
    expect(of("homologation", at).label).toBe("Último aceite de teste");
    expect(of("simulated", at).label).toBe("Último aceite de teste");
    expect(of(null, at).label).toContain("sem ambiente informado");
    expect(of(null, null)).toEqual({ label: "Última confirmação oficial", value: null });
  });

  it("'ainda não testada' não vira falha, e o que falta segue a ordem das etapas", () => {
    const [blocked] = seedMatrix("bloqueada").settings as [C.OfficialRecordUnitSettings];
    const [ready] = seedMatrix("movimento").settings as [C.OfficialRecordUnitSettings];
    expect(connectionText("disabled", blocked, "America/Maceio")).toEqual({
      text: "Ainda não testada",
      tone: "neutral",
    });
    const broken = { ...ready, connection: { at, ok: false, message: "Recusada." } };
    expect(connectionText("ready", broken, "America/Maceio").text).toBe("Falha em 21/12/2026, 14:00");
    expect(connectionText("disabled", undefined, "America/Maceio").text).toBe("Aguarda a liberação");
    expect(beforeTest(blocked.checks)).toEqual(["resolver a credencial da RNDS", "liberar o envio no servidor"]);
    expect(beforeEnabling(blocked).at(-1)).toBe("testar a conexão com sucesso");
    expect(beforeEnabling(ready)).toEqual([]);
  });

  it("o botão da linha só diz 'confirmação' no aceite de produção, e o retorno incerto leva ao histórico", () => {
    for (const state of C.OFFICIAL_RECORD_STATES) {
      const label = openLabel({ state, group: C.OFFICIAL_RECORD_STATE_GROUP[state] });
      expect(label === "Ver confirmação", state).toBe(state === "confirmed");
      expect(EXPLAINED[state].what.length, state).toBeGreaterThan(10);
    }
    expect(openLabel({ state: "uncertain", group: "review" })).toBe("Ver histórico");
    expect(EXPLAINED.homologated.what).toContain("Não vale como confirmação oficial");
    expect(EXPLAINED.uncertain.next).not.toMatch(/reenvi|enviar de novo/i);
  });
});

describe("leitura da fila", () => {
  it("lê cada coisa uma vez, e a atualização automática não repete a lista nem o diagnóstico sem mudança", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(tree(session()));
    await queue();
    await waitFor(() => expect(calls.settings).toHaveBeenCalledTimes(1));
    expect(calls.overview).toHaveBeenCalledTimes(1);
    expect(calls.search).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(calls.overview).toHaveBeenCalledTimes(2);
    expect(calls.search).toHaveBeenCalledTimes(1);
    expect(calls.settings).toHaveBeenCalledTimes(1);
  });

  it("o botão Atualizar só acende na leitura que a pessoa pediu", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(tree(session()));
    await queue();
    const button = () => screen.getByRole("button", { name: /^Atualizar/ });
    let answer!: () => void;
    const hold = () =>
      calls.overview.mockImplementationOnce(async (filter: C.OfficialRecordOverviewRequest) => {
        await new Promise<void>((r) => (answer = r));
        return createOfficialRecordsMock(session()).overview(filter);
      });
    hold();
    await user.click(button());
    expect(button()).toHaveAttribute("aria-busy", "true");
    await act(async () => answer());
    await waitFor(() => expect(button()).not.toHaveAttribute("aria-busy", "true"));
    // A automática, 30 segundos depois, lê sem acender nada.
    hold();
    const before = calls.overview.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(calls.overview.mock.calls.length).toBe(before + 1);
    expect(button()).not.toHaveAttribute("aria-busy", "true");
    await act(async () => answer());
  });

  it("carregando, reserva o lugar dos números sem mostrar zero", async () => {
    let answer!: (v: C.OfficialRecordOverview) => void;
    calls.overview.mockReturnValueOnce(new Promise<C.OfficialRecordOverview>((r) => (answer = r)));
    const s = session();
    render(tree(s));
    await queue();
    expect(card("Exigem ação")).toHaveTextContent("Carregando");
    expect(card("Exigem ação")).not.toHaveTextContent("0");
    await act(async () => answer(await createOfficialRecordsMock(s).overview({ unitId: MATRIX.id })));
    expect(card("Exigem ação")).toHaveTextContent("6");
  });

  it("a falha fica à vista até uma leitura dar certo, com os números antigos marcados", async () => {
    const user = userEvent.setup();
    render(tree(session()));
    const total = (await rows()).length;
    calls.overview.mockImplementation(() => Promise.reject(fail()));
    calls.search.mockImplementation(() => Promise.reject(fail()));
    await user.click(screen.getByRole("button", { name: /^Atualizar/ }));
    expect(await screen.findByText("Não foi possível atualizar")).toBeVisible();
    expect(block()).toHaveTextContent("podem estar desatualizados");
    expect(block()).not.toHaveTextContent("Envio ativo");
    expect(card("Exigem ação")).toHaveTextContent("6");
    expect(await rows()).toHaveLength(total);
    expect(screen.getByText(/desatualizados$/)).toBeVisible();
    calls.overview.mockReset();
    calls.search.mockReset();
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(block()).toHaveTextContent("Envio ativo"));
  });

  it("quem perde o acesso não continua vendo o que já tinha lido", async () => {
    const user = userEvent.setup();
    render(tree(session()));
    await queue();
    calls.overview.mockImplementation(() => Promise.reject(fail("access.forbidden")));
    await user.click(screen.getByRole("button", { name: /^Atualizar/ }));
    expect(await screen.findByText("Não foi possível atualizar")).toBeVisible();
    expect(card("Exigem ação")).not.toHaveTextContent("6");
    expect(block()).not.toHaveTextContent("Última confirmação oficial");
  });

  it("todas as unidades juntas: os totais são da rede; a situação continua sendo só a da matriz", async () => {
    window.history.replaceState(null, "", "/aplicacoes/envios?escopo=rede");
    // A filial vem primeiro na resposta e está sem credencial: não pode virar a situação da matriz.
    const s = session();
    calls.overview.mockImplementation(async (filter: C.OfficialRecordOverviewRequest) => {
      const real = await createOfficialRecordsMock(s).overview(filter);
      return { ...real, units: [...real.units].reverse() };
    });
    render(tree(s));
    expect(await rows()).toHaveLength(18);
    expect(block()).toHaveTextContent("Envio ativo");
    expect(calls.overview).toHaveBeenCalledWith({ unitId: MATRIX.id });
    expect(calls.overview).toHaveBeenCalledWith({});
    // Em lote, só com a unidade sozinha.
    expect(screen.queryByRole("button", { name: /Tentar todas de novo/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Já foram registradas/ })).not.toBeInTheDocument();
  });

  it("um endereço com a rede inteira não abre nada a mais para quem é só da unidade", async () => {
    window.history.replaceState(null, "", "/aplicacoes/envios?escopo=rede&ver=pendencias");
    render(tree(session("aplicador")));
    await queue();
    for (const [filter] of calls.search.mock.calls) expect(filter).toMatchObject({ unitId: MATRIX.id });
    expect(calls.settings).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Configuração da matriz" })).not.toBeInTheDocument();
  });

  it("o que a pessoa busca não vai para o endereço, o título nem o armazenamento", async () => {
    const user = userEvent.setup();
    render(tree(session()));
    await queue();
    await user.type(screen.getByRole("searchbox"), "Alice Exemplo");
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    const kept = [window.location.href, document.title, JSON.stringify({ ...sessionStorage, ...localStorage })].join();
    expect(kept).not.toMatch(/Alice/i);
  });
});

describe("três vazios diferentes", () => {
  it("nada aplicado, nada a resolver e nada com esses filtros", async () => {
    const user = userEvent.setup();
    world("bloqueada");
    const first = render(tree(session()));
    expect(await screen.findByText("Ainda não há doses registradas neste período")).toBeVisible();
    // A pendência do catálogo não conta como dose.
    expect(card("Exigem ação")).toHaveTextContent("0");
    first.unmount();

    world("movimento");
    const store = officialRecordsStore(session());
    store.rows = store.rows.filter((r) => r.detail.item.group !== "action");
    window.history.replaceState(null, "", "/aplicacoes/envios?grupo=acao");
    render(tree(session()));
    expect(await screen.findByText("Nenhuma dose exige ação")).toBeVisible();
    await user.click(screen.getByRole("button", { name: /^Ver os outros/ }));
    expect((await rows()).length).toBeGreaterThan(1);
    await user.type(screen.getByRole("searchbox"), "ninguém com este nome");
    expect(await screen.findByText("Nenhum registro encontrado")).toBeVisible();
  });
});

describe("configuração da matriz", () => {
  const open = (s = session()) => render(tree(s, "*", <OfficialRecordsSettingsEntry />));

  it("mostra só a matriz, com os três grupos e o motivo que veio do servidor", async () => {
    world("bloqueada");
    open();
    const team = await screen.findByRole("region", { name: "O que a equipe pode resolver" });
    expect(team).toHaveTextContent("7 apresentações em estoque estão sem o código oficial");
    expect(within(team).getByRole("link", { name: /^Cadastrar/ })).toHaveAttribute(
      "href",
      "/aplicacoes/envios/configuracao#credencial",
    );
    const release = screen.getByRole("region", { name: "O que depende de liberação" });
    expect(release).toHaveTextContent("vale para todas as unidades");
    expect(release).toHaveTextContent("Ainda não testada");
    expect(release).not.toHaveTextContent("Falha na conexão");
    expect(screen.getByText("Itens em ordem")).toBeVisible();
    expect(document.body).not.toHaveTextContent(BRANCH.name);
    expect(document.body).not.toHaveTextContent("Falta o CNES no cadastro da unidade");
  });

  it("uma falha de conexão de verdade é dita como falha", async () => {
    const store = officialRecordsStore(session());
    const [matrix] = store.settings as [C.OfficialRecordUnitSettings];
    matrix.connection = { at: new Date().toISOString(), ok: false, message: "A RNDS recusou a credencial." };
    matrix.checks = matrix.checks.map((c) =>
      c.key === "connection" ? { ...c, status: "pending", message: "A RNDS recusou a credencial." } : c,
    );
    open();
    const release = await screen.findByRole("region", { name: "O que depende de liberação" });
    expect(release).toHaveTextContent("Falha na conexão");
    expect(release).toHaveTextContent("A RNDS recusou a credencial.");
  });

  it("sem a matriz na resposta, não mostra a filial no lugar", async () => {
    const real = await createOfficialRecordsMock(session()).settings();
    calls.settings.mockResolvedValue({ ...real, units: real.units.filter((u) => u.unit.id === BRANCH.id) });
    open();
    expect(await screen.findByText("A configuração da matriz não veio na consulta")).toBeVisible();
    expect(document.body).not.toHaveTextContent(BRANCH.name);
    expect(screen.queryByRole("button", { name: "Testar conexão" })).not.toBeInTheDocument();
  });

  it("testar e pausar usam as mesmas travas e vão só para a matriz", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "Testar conexão" }));
    await waitFor(() => expect(calls.testConnection).toHaveBeenCalledWith(MATRIX.id));
    await user.click(await screen.findByRole("button", { name: "Alterar ou pausar" }));
    await user.click(screen.getByRole("checkbox", { name: "Enviar as doses desta unidade" }));
    await user.click(screen.getByRole("button", { name: "Salvar e pausar" }));
    await waitFor(() => expect(calls.saveSettings).toHaveBeenCalledTimes(1));
    expect(calls.saveSettings).toHaveBeenCalledWith(MATRIX.id, expect.objectContaining({ enabled: false }));
  });

  it("com etapa anterior pendente, o teste espera e o motivo fica junto do botão", async () => {
    const store = officialRecordsStore(session());
    const [matrix] = store.settings as [C.OfficialRecordUnitSettings];
    matrix.checks = matrix.checks.map((c) => (c.key === "certificate" ? { ...c, status: "pending" } : c));
    open();
    const button = await screen.findByRole("button", { name: "Testar conexão" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription("Para testar, falta resolver o certificado A1.");
    expect(calls.testConnection).not.toHaveBeenCalled();
  });

  it("a falha de leitura não vira configuração vazia, e quem não administra não lê nada", async () => {
    calls.settings.mockImplementation(() => Promise.reject(fail()));
    const first = open();
    expect(await screen.findByRole("alert")).toHaveTextContent("Nenhuma configuração foi alterada");
    expect(screen.queryByLabelText("Identificador do solicitante")).not.toBeInTheDocument();
    first.unmount();
    calls.settings.mockClear();
    open(session("aplicador"));
    expect(await screen.findByText("Você não tem acesso a esta área")).toBeVisible();
    expect(calls.settings).not.toHaveBeenCalled();
  });
});

describe("ações da fila", () => {
  it("o lote não leva o retorno incerto, e cada gravação sai uma vez só", async () => {
    const user = userEvent.setup();
    render(tree(session()));
    await user.click(await screen.findByRole("button", { name: /^Tentar todas de novo \(2\)/ }));
    await waitFor(() => expect(calls.resumeBatch).toHaveBeenCalledTimes(1));
    const [{ unitId, applicationIds }] = calls.resumeBatch.mock.calls[0] as [
      { unitId: string; applicationIds: string[] },
    ];
    expect(unitId).toBe(MATRIX.id);
    const { items } = await createOfficialRecordsMock(session()).search({ unitId: MATRIX.id, limit: 100 });
    // A mesma regra da tela de hoje: só o que o servidor já deixa tentar, e nunca o que pode ter sido aceito.
    const before = seedMatrix("movimento").rows.map((r) => r.detail.item);
    const sent = before.filter((i) => applicationIds.includes(i.applicationId));
    expect(sent.map((i) => i.applicationId).sort()).toEqual(
      before
        .filter((i) => i.unit.id === MATRIX.id && canRetryTogether(i))
        .map((i) => i.applicationId)
        .sort(),
    );
    expect(sent.map((i) => i.state)).not.toContain("uncertain");
    expect(items.find((i) => i.state === "uncertain")?.patient.name).toBe("Iara Exemplo");
  });

  it("numa dose da filial, a configuração de lá não é oferecida; na matriz, o aviso continua", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/aplicacoes/envios?escopo=rede");
    render(tree(session()));
    const row = (await rows()).find((r) => r.textContent?.includes("Nicolas Teste"))!;
    expect(row).toHaveTextContent(BRANCH.name);
    await user.click(within(row).getByRole("button", { name: /^Mais ações/ }));
    expect(screen.queryByRole("menuitem", { name: /configuração/i })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(within(row).getByRole("button", { name: /^Ver / }));
    const panel = await screen.findByRole("dialog");
    expect(await within(panel).findByText(/Dose aplicada em/)).toHaveTextContent(BRANCH.name);
    expect(within(panel).queryByRole("link", { name: /configuração/i })).not.toBeInTheDocument();
  });
});
