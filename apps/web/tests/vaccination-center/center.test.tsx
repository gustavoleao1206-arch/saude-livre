// ADR-0068 (T-0105): a Central de Vacinação. O que não pode falhar na tela: a unidade fora da lista continua como antes; o
// número do indicador é o da lista que ele abre; conferir, voltar e fechar não registram nada; o duplo clique registra uma
// aplicação; o vazio, a falha e a falta de acesso dizem coisas diferentes; e nenhum nome vai para o endereço.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { visibleNavigation } from "@/config/navigation";
import { VaccinationCenterEntry } from "@/features/applications/center/center";
import { CenterUnitsProvider } from "@/features/applications/center/rollout";
import { vaccinationCenterUnits } from "@/features/applications/center/units";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { SessionProvider } from "@/lib/session/session-provider";
import { centerStore, createVaccinationCenterMock, resetCenterStore } from "@/mocks/vaccination-center/data";
import { CENTER, centerId, HERE, plusDays, SISTER } from "@/mocks/vaccination-center/store";
import { pendingOfficialRecord } from "@/mocks/applications/data";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";

const spy = vi.hoisted(() => ({
  apply: vi.fn(),
  queue: vi.fn(),
  suggest: vi.fn(),
  push: vi.fn(),
  classic: vi.fn(),
  changeUnit: vi.fn(),
  failQueue: undefined as unknown,
  failSummary: undefined as unknown,
  /** Segura a resposta de uma consulta da fila, para ela chegar depois da seguinte. */
  holdQueue: undefined as ((input: C.VaccinationQueueRequest) => Promise<void> | undefined) | undefined,
  elsewhereLimited: false,
  /** O que a API diz que o envio ao DATASUS precisa perguntar nesta dose (ADR-0066). */
  ria: undefined as C.ApplicationOptions["ria"],
  beforeApply: undefined as (() => void) | undefined,
}));
vi.mock("@/features/applications/queue", async (original) => {
  const { ApplicationsPage } = await original<typeof import("@/features/applications/queue")>();
  return {
    ApplicationsPage: (props: { entitlementId?: string }) => {
      spy.classic(props.entitlementId);
      return <ApplicationsPage {...props} />;
    },
  };
});
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: spy.changeUnit }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: spy.push, replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/aplicacoes",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/applications/center/data", () => ({
  createVaccinationCenterData: (session: C.SessionContext) => {
    const api = createVaccinationCenterMock(session);
    return {
      ...api,
      queue: async (input: C.VaccinationQueueRequest) => {
        spy.queue(input);
        if (spy.failQueue) throw spy.failQueue;
        const page = await api.queue(input);
        await spy.holdQueue?.(input);
        return { ...page, elsewhereLimited: spy.elsewhereLimited };
      },
      summary: async (input: C.VaccinationSummaryRequest) => {
        if (spy.failSummary) throw spy.failSummary;
        return api.summary(input);
      },
      options: async (entitlementId: string, unitId: string) => ({
        ...(await api.options(entitlementId, unitId)),
        ria: spy.ria,
      }),
      suggestForecast: async (input: C.VaccinationForecastSuggestionRequest) => {
        spy.suggest(input);
        return api.suggestForecast(input);
      },
      apply: async (input: C.ApplicationCreateRequest, key: string) => {
        spy.apply(input, key);
        spy.beforeApply?.();
        return api.apply(input, key);
      },
    };
  },
}));
vi.mock("@/features/applications/center/official", () => ({
  OFFICIAL_HREF: "/aplicacoes/envios",
  useOfficialPending: () => ({
    allowed: true,
    data: { pending: 3, errors: 1, late: 0, off: false },
    loading: false,
    error: null,
    reload: () => undefined,
  }),
}));

beforeAll(installBrowserMocks);
beforeEach(async () => {
  // O passo do histórico que o teste anterior desfez ao fechar um formulário termina antes de este começar.
  await new Promise((done) => setTimeout(done, 10));
  vi.unstubAllEnvs();
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/aplicacoes");
  resetCenterStore();
  spy.apply.mockClear();
  spy.queue.mockClear();
  spy.suggest.mockClear();
  spy.push.mockClear();
  spy.changeUnit.mockReset();
  spy.failQueue = undefined;
  spy.failSummary = undefined;
  spy.holdQueue = undefined;
  spy.elsewhereLimited = false;
  spy.ria = undefined;
  spy.beforeApply = undefined;
});

const today = C.localDateTimeOf(new Date(), HERE.timezone).date;
/** Uma rede por teste: a busca digitada fica na memória da página, por rede, pessoa e unidade. */
let network = 0;
beforeEach(() => void network++);
const session = (profile: MockProfile = "admin"): C.SessionContext => {
  const s = getMockSession(profile);
  return { ...s, tenant: { ...s.tenant, id: centerId(900_000 + network) } };
};
const tree = (s: C.SessionContext, units: readonly string[] = s.units.map((u) => u.id)) => (
  <CenterUnitsProvider units={units}>
    <SessionProvider session={s}>
      <VaccinationCenterEntry />
    </SessionProvider>
  </CenterUnitsProvider>
);
function open(address = "/aplicacoes", s: C.SessionContext = session()) {
  window.history.replaceState(null, "", address);
  return render(tree(s));
}
const user = () => userEvent.setup({ delay: null });
const shortDay = (iso: string) => iso.split("-").reverse().join("/");
const queue = () => screen.findByRole("table", { name: "Fila de doses" });
const rows = async () =>
  within(await queue())
    .getAllByRole("row")
    .slice(1);
const indicator = async (name: RegExp) =>
  within(await screen.findByRole("region", { name: "Indicadores" })).getByRole("button", { name });
const tab = (group: string, name: RegExp) =>
  within(screen.getByRole("group", { name: group })).getByRole("button", { name });
/** Percorre as etapas da conferência aberta até a confirmação, sem confirmar. */
async function conference(u: ReturnType<typeof user>, panel: HTMLElement, record?: () => Promise<void>) {
  const p = within(panel);
  await u.click(await p.findByRole("checkbox", { name: /Confirmei o nome e o nascimento/ }));
  for (const radio of p.getAllByRole("radio", { name: "Não" })) await u.click(radio);
  await u.click(p.getByRole("button", { name: "Continuar" }));
  await u.click(await p.findByRole("checkbox", { name: /Conferi no frasco/ }));
  await u.click(p.getByRole("button", { name: "Continuar" }));
  await u.selectOptions(await p.findByLabelText("Local da aplicação"), "left_deltoid");
  await record?.();
  await u.click(p.getByRole("button", { name: "Continuar" }));
  await u.click(await p.findByRole("checkbox", { name: /A dose já foi administrada/ }));
}

describe("ativação por unidade", () => {
  it("vazia não liga nada; a lista liga só unidades da pessoa; o asterisco liga todas", () => {
    const ids = session().units.map((u) => u.id);
    vi.stubEnv("VACCINATION_CENTER_UNITS", "");
    expect(vaccinationCenterUnits(session())).toEqual([]);
    vi.stubEnv("VACCINATION_CENTER_UNITS", ` ${ids[1]!} , 90000000-0000-4000-8000-00000000ffff`);
    expect(vaccinationCenterUnits(session())).toEqual([ids[1]]);
    vi.stubEnv("VACCINATION_CENTER_UNITS", "*");
    expect(vaccinationCenterUnits(session())).toEqual(ids);
  });
  it("a unidade fora da lista continua em Aplicações, sem convite; ao trocar para a ligada, a Central abre", async () => {
    const s = session();
    const view = render(tree(s, [SISTER.id]));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Aplicações");
    expect(screen.queryByRole("button", { name: "Usar a Central de Vacinação" })).not.toBeInTheDocument();
    view.rerender(tree({ ...s, activeUnitId: SISTER.id }, [SISTER.id]));
    expect(await screen.findByRole("heading", { level: 1, name: "Central de Vacinação" })).toBeVisible();
  });
  it("a volta à tela anterior vale na aba e tem caminho de volta", async () => {
    const u = user();
    open();
    await u.click(await screen.findByRole("button", { name: "Usar a tela anterior de Aplicações" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Aplicações");
    await u.click(screen.getByRole("button", { name: "Usar a Central de Vacinação" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Central de Vacinação" })).toBeVisible();
  });
  it("de volta à tela anterior, vale a dose que está no endereço agora, e não a do carregamento", async () => {
    const u = user();
    const s = session();
    window.history.replaceState(null, "", `/aplicacoes?entitlementId=${CENTER.anaFirst}`);
    render(
      <CenterUnitsProvider units={[HERE.id]}>
        <SessionProvider session={s}>
          <VaccinationCenterEntry entitlementId={CENTER.anaFirst} />
        </SessionProvider>
      </CenterUnitsProvider>,
    );
    const panel = await screen.findByRole("dialog", { name: "Ana Exemplo" });
    await within(panel).findByRole("checkbox", { name: /Confirmei o nome/ });
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await u.click(await screen.findByRole("button", { name: "Usar a tela anterior de Aplicações" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Aplicações");
    expect(spy.classic).toHaveBeenLastCalledWith(undefined);
  });
  it("o menu troca só o nome, no mesmo endereço; a recepção ganha a entrada só com a Central ligada", () => {
    const find = (profile: MockProfile, center: boolean) => {
      const s = session(profile);
      return visibleNavigation(s.permissions, s.networkPermissions, { center })
        .flatMap((g) => g.items)
        .find((i) => i.id === "applications");
    };
    expect(find("admin", false)).toMatchObject({ label: "Aplicações", href: "/aplicacoes" });
    expect(find("admin", true)).toMatchObject({ label: "Central de Vacinação", href: "/aplicacoes" });
    expect(find("recepcao", false)).toBeUndefined();
    expect(find("recepcao", true)).toMatchObject({ label: "Central de Vacinação" });
    expect(find("caixa", true)).toBeUndefined();
  });
});

describe("a sala e a fila", () => {
  it("abre na sala, com a unidade, o dia e as doses de hoje, e quem espera vem primeiro", async () => {
    open();
    const list = await rows();
    expect(screen.getByRole("link", { name: "Sala de vacinação" })).toHaveAttribute("aria-current", "page");
    expect(list).toHaveLength(3);
    expect(list[0]).toHaveTextContent("Ana Exemplo");
    expect(tab("Período", /^Hoje/)).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Atender próximo" })).toBeEnabled();
  });
  it("cada indicador abre a lista com o mesmo número", async () => {
    const u = user();
    open();
    const waiting = await indicator(/Aguardando agora/);
    expect(waiting).toHaveTextContent(/2/);
    await u.click(waiting);
    await waitFor(async () => expect(await rows()).toHaveLength(2));
    const paid = await indicator(/Pagas sem aplicação/);
    const total = Number(/\d+/.exec(paid.textContent ?? "")![0]);
    await u.click(paid);
    await waitFor(async () => expect(await rows()).toHaveLength(total));
    await u.click(await indicator(/Retornos em atraso/));
    expect(await screen.findByRole("link", { name: "Aprazamentos" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByText(/Maria Aparecida Fictícia/)).toBeVisible();
    expect(new URLSearchParams(window.location.search).get("ver")).toBe("overdue");
  });
  it("agendadas mais pendentes dão todas em aberto, e a reservada não é contada duas vezes", async () => {
    const u = user();
    open("/aplicacoes?periodo=all");
    await rows();
    const count = (name: RegExp) => Number(/\d+$/.exec(tab("Situação", name).textContent ?? "")![0]);
    const [all, reserved, scheduled, pending] = [/^Todas/, /^Reservadas/, /^Agendadas/, /^Pendentes/].map(count);
    expect(scheduled! + pending!).toBe(all);
    expect(reserved).toBe(1);
    const ids = new Set<string>();
    for (const row of await rows()) ids.add(row.textContent ?? "");
    expect(ids.size).toBe(all);
    await u.click(tab("Situação", /^Reservadas/));
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    expect((await rows())[0]).toHaveTextContent("Ana Exemplo");
  });
  it("a busca procura no servidor em todas as datas, sem acento, e separa homônimos pelo nascimento", async () => {
    const u = user();
    resetCenterStore({ many: 60 });
    open();
    expect(await rows()).toHaveLength(25);
    expect(screen.queryByText(/2001/)).not.toBeInTheDocument();
    await u.type(screen.getByLabelText("Buscar na fila"), "jose exemplo");
    await waitFor(async () => expect(await rows()).toHaveLength(2));
    const table = await queue();
    expect(within(table).getByText(/06\/05\/1971/)).toBeVisible();
    expect(within(table).getByText(/06\/05\/2001/)).toBeVisible();
    expect(spy.queue).toHaveBeenLastCalledWith(expect.objectContaining({ search: "jose exemplo", period: "all" }));
    expect(window.location.href).not.toMatch(/jose/i);
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/jose/i);
  });
  it("busca sem resultado, fila vazia e falha têm textos e saídas diferentes", async () => {
    const u = user();
    const view = open();
    await rows();
    await u.type(screen.getByLabelText("Buscar na fila"), "Ninguem com este nome");
    expect(await screen.findByText("Nenhuma dose encontrada para estes filtros")).toBeVisible();
    expect(screen.getByText(/Confira a escrita do nome/)).toBeVisible();
    await u.click(screen.getAllByRole("button", { name: "Limpar filtros" })[0]!);
    expect(await rows()).toHaveLength(3);
    view.unmount();

    resetCenterStore({ empty: true });
    const empty = open();
    expect(await screen.findByText("Nenhuma dose encontrada para estes filtros")).toBeVisible();
    expect(screen.getByText(/Quando houver uma dose contratada/)).toBeVisible();
    expect(screen.getAllByRole("link", { name: "Ver agenda" })[0]).toHaveAttribute("href", "/agendamentos");
    expect(screen.getByRole("button", { name: "Ninguém aguardando" })).toBeDisabled();
    empty.unmount();

    resetCenterStore();
    spy.failQueue = new ProblemError(problemFromCode("internal_error"));
    open();
    const retry = await screen.findByRole("button", { name: "Recarregar" });
    expect(screen.queryByText("Nenhuma dose encontrada para estes filtros")).not.toBeInTheDocument();
    spy.failQueue = undefined;
    await u.click(retry);
    expect(await rows()).toHaveLength(3);
  });
  it("mostra a dose que está na fila de outra unidade, e diz por que a de outro CNPJ não pode", async () => {
    const u = user();
    open();
    await rows();
    await u.type(screen.getByLabelText("Buscar na fila"), "Ana Exemplo");
    const other = (await screen.findByText("Também em outras unidades")).closest("section")!;
    expect(within(other).getByText("Pode ser aplicada aqui")).toBeVisible();
    expect(within(other).getAllByRole("button", { name: "Conferir nesta unidade" })).toHaveLength(1);
    expect(within(other).getByText(new RegExp(C.VACCINATION_BLOCKS.other_company.title))).toBeVisible();
  });
  it("no consolidado, conferir pede a unidade antes de abrir", async () => {
    const u = user();
    open("/aplicacoes?escopo=rede&periodo=all");
    await rows();
    expect(screen.getByText(/Você está vendo todas as unidades/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Atender próximo" })).not.toBeInTheDocument();
    const row = (await rows()).find((r) => r.textContent?.includes(SISTER.name))!;
    await u.click(within(row).getByRole("button", { name: /^Conferir dose/ }));
    expect(await screen.findByRole("dialog", { name: `Trocar para ${SISTER.name}?` })).toBeVisible();
    expect(new URLSearchParams(window.location.search).get("entitlementId")).toBeNull();

    // A troca falhou: a dose da outra unidade não abre na unidade de agora.
    spy.changeUnit.mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")));
    await u.click(screen.getByRole("button", { name: "Trocar e conferir" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/A unidade não foi trocada, e a dose não foi aberta/);
    expect(new URLSearchParams(window.location.search).get("entitlementId")).toBeNull();
    // A troca deu certo: a conferência abre na unidade nova.
    spy.changeUnit.mockImplementationOnce(async (id: string) => ({ ...session(), activeUnitId: id }));
    await u.click(screen.getByRole("button", { name: "Trocar e conferir" }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("entitlementId")).toBe(CENTER.sister));
    expect(spy.changeUnit).toHaveBeenLastCalledWith(SISTER.id);
  });
  it("a resposta atrasada da busca anterior não troca os números nem as outras unidades da busca atual", async () => {
    const u = user();
    open("/aplicacoes?periodo=all");
    await rows();
    const all = tab("Situação", /^Todas/).textContent;
    let release = () => undefined as void;
    spy.holdQueue = (input) =>
      input.search ? new Promise<void>((resolve) => void (release = () => resolve())) : undefined;
    await u.type(screen.getByLabelText("Buscar na fila"), "Ana Exemplo");
    await waitFor(() => expect(spy.queue).toHaveBeenLastCalledWith(expect.objectContaining({ search: "Ana Exemplo" })));
    await u.clear(screen.getByLabelText("Buscar na fila"));
    await waitFor(async () => expect((await rows()).length).toBeGreaterThan(5));
    await act(async () => release());
    expect(screen.queryByText("Também em outras unidades")).not.toBeInTheDocument();
    expect(tab("Situação", /^Todas/).textContent).toBe(all);
    // A consulta nova falhou: a contagem da anterior não fica à vista como se fosse dela.
    spy.holdQueue = undefined;
    spy.failQueue = new ProblemError(problemFromCode("internal_error"));
    await u.click(tab("Situação", /^Reservadas/));
    await screen.findByRole("button", { name: "Recarregar" });
    expect(tab("Situação", /^Todas/).textContent).not.toMatch(/\d/);
  });
  it("o indicador abre a lista que ele conta, mesmo com uma busca que tinha ficado na visão", async () => {
    const u = user();
    open();
    await rows();
    await u.type(screen.getByLabelText("Buscar na fila"), "jose exemplo");
    await waitFor(async () => expect(await rows()).toHaveLength(2));
    await u.click(await indicator(/Aguardando agora/));
    await waitFor(async () => expect(await rows()).toHaveLength(2));
    expect(screen.getByLabelText("Buscar na fila")).toHaveValue("");
    expect((await rows())[0]).toHaveTextContent("Ana Exemplo");
    expect(spy.queue).toHaveBeenLastCalledWith(expect.objectContaining({ search: "", focus: "waiting" }));
    // Só mudar de aba, sem filtro, guarda a busca para a volta.
    await u.type(screen.getByLabelText("Buscar na fila"), "ana");
    await u.click(screen.getByRole("link", { name: "Aprazamentos" }));
    await u.click(await screen.findByRole("link", { name: "Sala de vacinação" }));
    expect(await screen.findByLabelText("Buscar na fila")).toHaveValue("ana");
  });
  it("sem o número de quem espera, atender continua valendo; e a resposta tardia não troca a dose aberta", async () => {
    const u = user();
    spy.failSummary = new ProblemError(problemFromCode("internal_error"));
    open();
    await rows();
    let release = () => undefined as void;
    spy.holdQueue = (input) =>
      input.limit === 1 ? new Promise<void>((resolve) => void (release = () => resolve())) : undefined;
    const next = screen.getByRole("button", { name: "Atender próximo" });
    expect(next).toBeEnabled();
    await u.click(next);
    await u.click((await screen.findAllByRole("button", { name: /^Conferir dose: .*José Exemplo/ }))[0]!);
    const opened = new URLSearchParams(window.location.search).get("entitlementId");
    expect(opened).not.toBeNull();
    await act(async () => release());
    expect(new URLSearchParams(window.location.search).get("entitlementId")).toBe(opened);
  });
  it("no limite de buscas, diz que as outras unidades não foram procuradas", async () => {
    const u = user();
    spy.elsewhereLimited = true;
    open();
    await rows();
    await u.type(screen.getByLabelText("Buscar na fila"), "Ana Exemplo");
    expect(await screen.findByText(/as outras unidades não foram procuradas/)).toBeVisible();
  });
  it("os atalhos da linha andam pelo sistema, sem recarregar a página", async () => {
    const u = user();
    open();
    await u.click(within((await rows())[0]!).getByRole("button", { name: /^Mais:/ }));
    await u.click(await screen.findByRole("menuitem", { name: "Abrir o cadastro" }));
    expect(spy.push).toHaveBeenCalledWith(`/pacientes/${CENTER.ana}`);
  });
});

describe("quem vê o quê", () => {
  it("a visão geral não mostra um zero no lugar do número que a pessoa não pode ver", async () => {
    const view = open("/aplicacoes?aba=visao");
    expect(await screen.findByText("reações com contato para hoje ou atrasado")).toBeVisible();
    view.unmount();
    open("/aplicacoes?aba=visao", session("recepcao"));
    expect(await screen.findByText("doses contratadas sem data")).toBeVisible();
    expect(screen.queryByText("reações com contato para hoje ou atrasado")).not.toBeInTheDocument();
  });
  it("a recepção vê a fila e os retornos, sem dado clínico e sem registrar", async () => {
    open("/aplicacoes?aba=historico", session("recepcao"));
    const nav = await screen.findByRole("navigation", { name: "Áreas da Central de Vacinação" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["Visão geral", "Sala de vacinação", "Aprazamentos", "Doses pendentes"]);
    await rows();
    expect(screen.queryByRole("button", { name: /^Conferir dose/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Aplicadas hoje/ })).not.toBeInTheDocument();
    expect(screen.getAllByText("Paga").length).toBeGreaterThan(0);
  });
  it("sem permissão, a tela diz que falta acesso, e não que a fila está vazia", async () => {
    open("/aplicacoes", session("caixa"));
    expect(await screen.findByText("Você não tem acesso a esta área")).toBeVisible();
    expect(screen.queryByText("Nenhuma dose encontrada para estes filtros")).not.toBeInTheDocument();
    expect(spy.queue).not.toHaveBeenCalled();
  });
  it("quem não vende não vê pagamento na fila nem no filtro", async () => {
    const s = session();
    open("/aplicacoes", {
      ...s,
      permissions: ["applications.read", "applications.write"],
      networkPermissions: [],
      units: [HERE],
    });
    await rows();
    expect(screen.queryByText("Paga")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Pagas sem aplicação/ })).not.toBeInTheDocument();
  });
});

describe("a conferência", () => {
  it("abrir, avançar e sair no meio não registra nada", async () => {
    const u = user();
    open();
    await u.click((await screen.findAllByRole("button", { name: /^Conferir dose: .*Ana Exemplo/ }))[0]!);
    const panel = await screen.findByRole("dialog", { name: "Ana Exemplo" });
    expect(panel).toHaveTextContent("Nascimento 12/03/1990");
    await conference(u, panel);
    // Escape com a conferência em andamento pergunta antes de perder o que foi preenchido.
    await u.keyboard("{Escape}");
    await u.click(await screen.findByRole("button", { name: "Sair sem registrar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(spy.apply).not.toHaveBeenCalled();
    expect(centerStore.doses.find((d) => d.entitlementId === CENTER.anaFirst)!.status).toBe("open");
  });
  it("a confirmação que perdeu a resposta não é tratada como dose não registrada", async () => {
    const u = user();
    open(`/aplicacoes?entitlementId=${CENTER.anaFirst}`);
    const panel = await screen.findByRole("dialog", { name: "Ana Exemplo" });
    await conference(u, panel);
    spy.beforeApply = () => {
      throw new TypeError("sem conexão");
    };
    await u.click(within(panel).getByRole("button", { name: "Confirmar aplicação" }));
    expect(await within(panel).findByText(/pode ter sido gravado/)).toBeVisible();
    // Voltar limpa o erro, e a dúvida continua dita.
    await u.click(within(panel).getByRole("button", { name: "Voltar" }));
    expect(within(panel).getByText(/a aplicação pode ter sido registrada/)).toBeVisible();
    await u.keyboard("{Escape}");
    const leave = await screen.findByRole("dialog", { name: "Sair sem saber se registrou?" });
    expect(leave).not.toHaveTextContent(/Nenhuma aplicação foi registrada/);
    await u.click(within(leave).getByRole("button", { name: "Continuar a conferência" }));
    // Reenviar sem mudar nada usa a mesma chave, e o sistema reconhece o pedido.
    spy.beforeApply = undefined;
    await u.click(within(panel).getByRole("button", { name: "Continuar" }));
    await u.click(await within(panel).findByRole("checkbox", { name: /A dose já foi administrada/ }));
    await u.click(within(panel).getByRole("button", { name: "Confirmar aplicação" }));
    expect(await screen.findByRole("dialog", { name: "Aplicação registrada" })).toBeVisible();
    expect(spy.apply.mock.calls[1]).toEqual(spy.apply.mock.calls[0]);
  });
  it("ao voltar para mudar um dado, “os dados acima estão certos” pede nova marca", async () => {
    const u = user();
    open(`/aplicacoes?entitlementId=${CENTER.anaFirst}`);
    const panel = await screen.findByRole("dialog", { name: "Ana Exemplo" });
    await conference(u, panel);
    const p = within(panel);
    await u.click(p.getByRole("button", { name: "Voltar" }));
    await u.selectOptions(p.getByLabelText("Local da aplicação"), "right_deltoid");
    await u.click(p.getByRole("button", { name: "Continuar" }));
    expect(await p.findByRole("checkbox", { name: /A dose já foi administrada/ })).not.toBeChecked();
    await u.click(p.getByRole("button", { name: "Confirmar aplicação" }));
    expect(p.getByText("Marque que a dose foi administrada.")).toBeVisible();
    expect(spy.apply).not.toHaveBeenCalled();
  });
  it("o “voltar” do navegador e o recarregar perguntam antes de perder a conferência", async () => {
    const u = user();
    window.history.pushState(null, "", "/dashboard");
    window.history.pushState(null, "", `/aplicacoes?entitlementId=${CENTER.anaFirst}`);
    render(tree(session()));
    const panel = await screen.findByRole("dialog", { name: "Ana Exemplo" });
    const reload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(reload()).toBe(false);
    await u.click(await within(panel).findByRole("checkbox", { name: /Confirmei o nome/ }));
    expect(reload()).toBe(true);
    act(() => window.history.back());
    const leave = await screen.findByRole("dialog", { name: "Sair sem registrar?" });
    expect(window.location.search).toContain(CENTER.anaFirst);
    await u.click(within(leave).getByRole("button", { name: "Continuar a conferência" }));
    expect(within(panel).getByRole("checkbox", { name: /Confirmei o nome/ })).toBeChecked();
    act(() => window.history.back());
    await u.click(await screen.findByRole("button", { name: "Sair sem registrar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(reload()).toBe(false);
  });
  it("o filtro mudado logo depois de sair da conferência não se perde", async () => {
    const u = user();
    open();
    await u.click((await screen.findAllByRole("button", { name: /^Conferir dose: .*Ana Exemplo/ }))[0]!);
    const panel = await screen.findByRole("dialog", { name: "Ana Exemplo" });
    await u.click(await within(panel).findByRole("checkbox", { name: /Confirmei o nome/ }));
    await u.keyboard("{Escape}");
    // O navegador demora a desfazer o passo da guarda, e a pessoa já está mexendo na fila.
    const back = window.history.back.bind(window.history);
    const late = vi.spyOn(window.history, "back").mockImplementationOnce(() => void setTimeout(back, 60));
    await u.click(await screen.findByRole("button", { name: "Sair sem registrar" }));
    await waitFor(() => expect(late).toHaveBeenCalled());
    await u.click(screen.getByRole("button", { name: /^Todas as datas/ }));
    await waitFor(() => expect(window.location.search).toContain("periodo=all"));
    await new Promise((done) => setTimeout(done, 120));
    expect(window.location.search).toContain("periodo=all");
    expect(screen.getByRole("button", { name: /^Todas as datas/ })).toHaveAttribute("aria-pressed", "true");
    late.mockRestore();
  });
  it("programar o retorno propõe a próxima dose da mesma compra, e não a de outra venda da mesma vacina", async () => {
    const u = user();
    const other = { ...centerStore.doses.find((d) => d.entitlementId === CENTER.anaSecond)! };
    centerStore.doses.unshift({ ...other, entitlementId: centerId(990), saleNumber: 999 });
    open(`/aplicacoes?entitlementId=${CENTER.anaFirst}`);
    const panel = await screen.findByRole("dialog", { name: "Ana Exemplo" });
    await conference(u, panel);
    await u.click(within(panel).getByRole("button", { name: "Confirmar aplicação" }));
    await u.click(await screen.findByRole("button", { name: "Programar retorno" }));
    await waitFor(() =>
      expect(spy.suggest).toHaveBeenCalledWith(expect.objectContaining({ entitlementId: CENTER.anaSecond })),
    );
  });
  it("não avança sem a pessoa, a triagem, o frasco e o local conferidos", async () => {
    const u = user();
    open(`/aplicacoes?entitlementId=${CENTER.anaFirst}`);
    const panel = within(await screen.findByRole("dialog", { name: "Ana Exemplo" }));
    const next = async () => u.click(await panel.findByRole("button", { name: "Continuar" }));
    await next();
    expect(panel.getByText("Confirme a pessoa antes de continuar.")).toBeVisible();
    expect(panel.getByText("Responda a todas as perguntas da triagem.")).toBeVisible();
    await u.click(panel.getByRole("checkbox", { name: /Confirmei o nome/ }));
    for (const radio of panel.getAllByRole("radio", { name: "Não" })) await u.click(radio);
    await next();
    expect(await panel.findByText("Use primeiro: está separado para esta dose")).toBeVisible();
    await next();
    expect(panel.getByText("Confira o lote e a validade no frasco antes de continuar.")).toBeVisible();
    // Outro lote: pede o motivo.
    await u.click(panel.getByRole("radio", { name: /HEXA-B2/ }));
    await u.click(panel.getByRole("checkbox", { name: /Conferi no frasco: lote HEXA-B2/ }));
    await next();
    expect(panel.getByText(/Escreva por que usar outro lote/)).toBeVisible();
    await u.type(panel.getByLabelText("Por que usar outro lote"), "Frasco danificado");
    await next();
    await next();
    expect(panel.getByText("Selecione o local da aplicação.")).toBeVisible();
    expect(spy.apply).not.toHaveBeenCalled();
  });
  it("a triagem impeditiva para o atendimento", async () => {
    const u = user();
    open(`/aplicacoes?entitlementId=${CENTER.anaFirst}`);
    const panel = within(await screen.findByRole("dialog", { name: "Ana Exemplo" }));
    await u.click((await panel.findAllByRole("radio", { name: "Sim" }))[0]!);
    expect(panel.getByRole("button", { name: "Continuar" })).toBeDisabled();
  });
  it("o duplo clique registra uma aplicação, baixa uma dose e oferece os próximos passos", async () => {
    const u = user();
    open(`/aplicacoes?entitlementId=${CENTER.anaFirst}`);
    const panel = await screen.findByRole("dialog", { name: "Ana Exemplo" });
    await conference(u, panel);
    const before = centerStore.lots[0]!.availableDoses;
    await u.dblClick(within(panel).getByRole("button", { name: "Confirmar aplicação" }));
    const done = await screen.findByRole("dialog", { name: "Aplicação registrada" });
    for (const name of ["Emitir comprovante", "Imprimir etiqueta", "Programar retorno", "Voltar à fila"])
      expect(within(done).getByRole("button", { name })).toBeVisible();
    expect(within(done).getByRole("button", { name: /Ver carteira/ })).toBeVisible();
    expect(spy.apply).toHaveBeenCalledTimes(1);
    expect(centerStore.lots[0]!.availableDoses).toBe(before - 1);
    expect(centerStore.records).toHaveLength(2);
    await u.click(within(done).getByRole("button", { name: "Voltar à fila" }));
    await waitFor(async () => expect(await rows()).toHaveLength(2));
  });
  it("na BCG, pergunta o contato com hanseníase, e a condição maternal que não se aplica já vem respondida", async () => {
    const u = user();
    spy.ria = { leprosyContact: true, maternalNotApplicable: true };
    open(`/aplicacoes?entitlementId=${CENTER.anaFirst}`);
    const panel = await screen.findByRole("dialog", { name: "Ana Exemplo" });
    const p = within(panel);
    await conference(u, panel, async () => {
      expect(p.getByLabelText("Condição maternal na aplicação")).toHaveValue("1");
      await u.type(p.getByLabelText("Grupo de atendimento do PNI"), "000210");
      expect(p.getByText(/Sem as três respostas/)).toBeVisible();
      await u.selectOptions(p.getByLabelText("A pessoa tem contato com hanseníase?"), "nao");
      expect(p.getByText("Tudo informado. Confira antes de salvar.")).toBeVisible();
    });
    await u.click(p.getByRole("button", { name: "Confirmar aplicação" }));
    await screen.findByRole("dialog", { name: "Aplicação registrada" });
    expect(spy.apply.mock.calls[0]![0]).toMatchObject({
      ria: { group: "000210", maternal: "1", leprosyContact: false },
    });
  });
  it("sem a resposta da BCG, a dose é registrada e o envio fica pendente, sem contexto pela metade", async () => {
    const u = user();
    spy.ria = { leprosyContact: true, maternalNotApplicable: true };
    open(`/aplicacoes?entitlementId=${CENTER.anaFirst}`);
    const panel = await screen.findByRole("dialog", { name: "Ana Exemplo" });
    await conference(u, panel, () => u.type(within(panel).getByLabelText("Grupo de atendimento do PNI"), "000210"));
    await u.click(within(panel).getByRole("button", { name: "Confirmar aplicação" }));
    await screen.findByRole("dialog", { name: "Aplicação registrada" });
    expect(spy.apply.mock.calls[0]![0]).not.toHaveProperty("ria");
  });
  it("registrada a dose, o “voltar” do navegador traz a fila já sem ela", async () => {
    const u = user();
    open();
    const before = (await rows()).length;
    await u.click((await screen.findAllByRole("button", { name: /^Conferir dose: .*Ana Exemplo/ }))[0]!);
    const panel = await screen.findByRole("dialog", { name: "Ana Exemplo" });
    await conference(u, panel);
    await u.click(within(panel).getByRole("button", { name: "Confirmar aplicação" }));
    await screen.findByRole("dialog", { name: "Aplicação registrada" });
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(async () => expect(await rows()).toHaveLength(before - 1));
  });
  it("a página revalidada com a mesma sessão não apaga o que já foi conferido", async () => {
    const u = user();
    const s = session();
    window.history.replaceState(null, "", `/aplicacoes?entitlementId=${CENTER.anaFirst}`);
    const view = render(tree(s));
    const panel = await screen.findByRole("dialog", { name: "Ana Exemplo" });
    const check = await within(panel).findByRole("checkbox", { name: /Confirmei o nome/ });
    await u.click(check);
    view.rerender(tree(structuredClone(s)));
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(check).toBeInTheDocument();
    expect(check).toBeChecked();
  });
  it("o lote do frasco que venceu só registra a dose aplicada antes disso", async () => {
    const u = user();
    const lot = centerStore.lots.find((l) => l.lotNumber === "GRIPE-A1")!;
    const closed = new Date(Date.now() - 5 * 60_000).toISOString();
    lot.openVial = { remainingDoses: 3, expiresAt: closed };
    open(`/aplicacoes?entitlementId=${CENTER.joseNow}`);
    const panel = await screen.findByRole("dialog", { name: "José Exemplo Homônimo" });
    const p = within(panel);
    await u.click(await p.findByRole("checkbox", { name: /Confirmei o nome e o nascimento/ }));
    for (const radio of p.getAllByRole("radio", { name: "Não" })) await u.click(radio);
    await u.click(p.getByRole("button", { name: "Continuar" }));
    expect(await p.findByText(/Nenhum lote pode ser aplicado agora: o frasco aberto venceu/)).toBeVisible();
    const card = p.getByRole("radio", { name: /GRIPE-A1.*doses no frasco/ });
    expect(card).not.toBeChecked();
    await u.click(card);
    expect(p.queryByLabelText("Por que usar outro lote")).not.toBeInTheDocument();
    await u.click(p.getByRole("checkbox", { name: /Conferi no frasco/ }));
    await u.click(p.getByRole("button", { name: "Continuar" }));
    await u.selectOptions(await p.findByLabelText("Local da aplicação"), "left_deltoid");
    // Agora, ou depois de o frasco vencer, não passa.
    await u.click(p.getByRole("radio", { name: /^Agora/ }));
    await u.click(p.getByRole("button", { name: "Continuar" }));
    expect(await p.findByText(/Escolha “Outra hora” e informe quando a dose foi aplicada/)).toBeVisible();
    await u.click(p.getByRole("radio", { name: /^Outra hora/ }));
    const local = (minutes: number) => {
      const { date, time } = C.localDateTimeOf(new Date(Date.now() - minutes * 60_000), HERE.timezone);
      return `${date}T${time}`;
    };
    const field = await p.findByLabelText("Dia e hora em que a dose foi aplicada");
    fireEvent.change(field, { target: { value: local(1) } });
    await u.click(p.getByRole("button", { name: "Continuar" }));
    expect(await p.findByText(/Informe uma hora anterior/)).toBeVisible();
    fireEvent.change(field, { target: { value: local(10) } });
    await u.click(p.getByRole("button", { name: "Continuar" }));
    await u.click(await p.findByRole("checkbox", { name: /A dose já foi administrada/ }));
    await u.click(p.getByRole("button", { name: "Confirmar aplicação" }));
    expect(await screen.findByRole("dialog", { name: "Aplicação registrada" })).toBeVisible();
    expect(spy.apply.mock.calls[0]![0]).toMatchObject({ lotId: lot.lotId, lotReason: null });
  });
  it("se o lote acabou enquanto conferia, volta à etapa do lote e nada é registrado", async () => {
    const u = user();
    open(`/aplicacoes?entitlementId=${CENTER.joseNow}`);
    const panel = await screen.findByRole("dialog", { name: "José Exemplo Homônimo" });
    await conference(u, panel);
    spy.beforeApply = () => {
      centerStore.lots.find((l) => l.lotNumber === "GRIPE-A1")!.availableDoses = 0;
    };
    await u.click(within(panel).getByRole("button", { name: "Confirmar aplicação" }));
    expect(await within(panel).findByText(/O lote escolhido não tem mais dose livre/)).toBeVisible();
    expect(await within(panel).findByText(C.VACCINATION_BLOCKS.lot_empty.title)).toBeVisible();
    expect(centerStore.records).toHaveLength(1);
  });
  it("menor de idade pede o responsável; dose de pacote sem pagamento explica o bloqueio", async () => {
    const u = user();
    const view = open(`/aplicacoes?entitlementId=${CENTER.bia1}`);
    const panel = within(await screen.findByRole("dialog", { name: "Bia Menor Exemplo" }));
    await u.click(await panel.findByRole("checkbox", { name: /com o responsável/ }));
    for (const radio of panel.getAllByRole("radio", { name: "Não" })) await u.click(radio);
    await u.click(panel.getByRole("button", { name: "Continuar" }));
    expect(panel.getByText("Selecione o responsável presente.")).toBeVisible();
    view.unmount();
    open(`/aplicacoes?entitlementId=${CENTER.unpaidPackage}`);
    const blocked = within(await screen.findByRole("dialog", { name: "Clara Modelo" }));
    expect(await blocked.findByText(C.VACCINATION_BLOCKS.package_unpaid.title)).toBeVisible();
    expect(blocked.queryByRole("button", { name: "Continuar" })).not.toBeInTheDocument();
  });
  it("a dose que já saiu da fila não parece uma falha do sistema", async () => {
    centerStore.doses.find((d) => d.entitlementId === CENTER.anaFirst)!.status = "applied";
    open(`/aplicacoes?entitlementId=${CENTER.anaFirst}`);
    expect(await screen.findByText(/Esta dose não está mais em aberto nesta unidade/)).toBeVisible();
  });
});

describe("registro, retorno, reação e carteira", () => {
  const RECORD = centerStoreRecordId();
  it("quem registrou não corrige nem estorna; outra pessoa corrige, e o registro novo mostra o antes e o depois", async () => {
    const u = user();
    const view = open(`/aplicacoes?aba=historico&registro=${RECORD}`);
    const drawer = await screen.findByRole("dialog", { name: /Maria Aparecida/ });
    await u.click(await within(drawer).findByRole("button", { name: /^Mais:/ }));
    await u.click(await screen.findByRole("menuitem", { name: "Corrigir registro" }));
    await u.selectOptions(await screen.findByLabelText("Local da aplicação"), "right_deltoid");
    const form = within(screen.getByRole("dialog", { name: "Corrigir registro" }));
    await u.type(form.getByLabelText("O que estava errado"), "Local anotado errado");
    await u.click(form.getByRole("button", { name: "Gravar a correção" }));
    await screen.findByText(/Local anotado errado/);
    expect(centerStore.records).toHaveLength(2);
    expect(centerStore.lots.find((l) => l.lotNumber === "ZOSTER-A1")!.availableDoses).toBe(1);
    view.unmount();

    centerStore.records[0]!.application.applied.userId = session().user.id;
    open(`/aplicacoes?aba=historico&registro=${centerStore.records[0]!.application.id}`);
    const own = await screen.findByRole("dialog", { name: /Maria Aparecida/ });
    await u.click(await within(own).findByRole("button", { name: /^Mais:/ }));
    expect(await screen.findByRole("menuitem", { name: /Estornar aplicação/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
  it("antes de gravar, a correção diz o que acontece no DATASUS; só a hora do mesmo dia não vai para lá", async () => {
    const u = user();
    const correct = async () => {
      open(`/aplicacoes?aba=historico&registro=${RECORD}`);
      const drawer = await screen.findByRole("dialog", { name: /Maria Aparecida/ });
      await u.click(await within(drawer).findByRole("button", { name: /^Mais:/ }));
      await u.click(await screen.findByRole("menuitem", { name: "Corrigir registro" }));
      await screen.findByLabelText("Local da aplicação");
      return screen.getByRole("dialog", { name: "Corrigir registro" });
    };
    // Sem envio, nenhum aviso.
    expect(await correct()).not.toHaveTextContent("Envio ao DATASUS");
    cleanup();
    const record = centerStore.records.find((r) => r.application.id === RECORD)!.application;
    record.officialRecord = pendingOfficialRecord(record.applied.at);
    const waiting = await correct();
    expect(waiting).toHaveTextContent(C.RECTIFICATION_OFFICIAL_EFFECT_MESSAGES.first_send);
    expect(within(waiting).getByRole("button", { name: "Gravar a correção" })).toBeVisible();
    cleanup();

    record.officialRecord = { ...record.officialRecord, status: "confirmed", environment: "homologation" };
    const form = await correct();
    expect(form).toHaveTextContent(C.RECTIFICATION_OFFICIAL_EFFECT_MESSAGES.replace);
    const at = within(form).getByLabelText<HTMLInputElement>("Dia e hora em que a dose foi aplicada");
    const [day, hour] = at.value.split("T") as [string, string];
    fireEvent.change(at, { target: { value: `${day}T${hour === "00:01" ? "00:02" : "00:01"}` } });
    expect(form).toHaveTextContent("nada será enviado");
    expect(within(form).getByRole("button", { name: "Gravar a correção" })).toBeVisible();
    await u.selectOptions(within(form).getByLabelText("Local da aplicação"), "right_deltoid");
    fireEvent.change(at, { target: { value: `${day}T${hour}` } });
    await u.type(within(form).getByLabelText("O que estava errado"), "Local anotado errado");
    expect(centerStore.records).toHaveLength(1);
    await u.click(within(form).getByRole("button", { name: "Gravar e retificar na RNDS" }));
    await screen.findByText(/Local anotado errado/);
    expect(centerStore.records).toHaveLength(2);
  });
  it("depois de corrigir, o “voltar” não reabre o registro que foi substituído", async () => {
    const u = user();
    window.history.pushState(null, "", "/aplicacoes?aba=historico");
    window.history.pushState(null, "", `/aplicacoes?aba=historico&registro=${RECORD}`);
    render(tree(session()));
    const drawer = await screen.findByRole("dialog", { name: /Maria Aparecida/ });
    await u.click(await within(drawer).findByRole("button", { name: /^Mais:/ }));
    await u.click(await screen.findByRole("menuitem", { name: "Corrigir registro" }));
    await u.selectOptions(await screen.findByLabelText("Local da aplicação"), "right_deltoid");
    const form = within(screen.getByRole("dialog", { name: "Corrigir registro" }));
    await u.type(form.getByLabelText("O que estava errado"), "Local anotado errado");
    await u.click(form.getByRole("button", { name: "Gravar a correção" }));
    const fresh = await waitFor(() => {
      const id = new URLSearchParams(window.location.search).get("registro")!;
      expect(id).not.toBe(RECORD);
      return id;
    });
    expect(centerStore.records.map((r) => r.application.id)).toContain(fresh);
    act(() => window.history.back());
    await waitFor(() => expect(window.location.search).toBe("?aba=historico"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
  it("se outra pessoa mudou o retorno, o que foi preenchido continua ali; desistir de cancelar também não apaga", async () => {
    const u = user();
    open("/aplicacoes?aba=retornos&ver=review");
    await u.click(await screen.findByRole("button", { name: /^Validar data: .*Clara Modelo/ }));
    const form = () => within(screen.getByRole("dialog", { name: /^Retorno de/ }));
    await u.type(await screen.findByLabelText("Data"), plusDays(today, 20));
    await u.type(form().getByLabelText("Observação (opcional)"), "Combinado por telefone");
    // Abrir o cancelamento e desistir traz de volta o que estava escrito, e a pergunta antes de fechar.
    await u.click(form().getByRole("button", { name: "Cancelar este retorno" }));
    await u.click(
      within(await screen.findByRole("dialog", { name: "Cancelar o retorno" })).getByRole("button", {
        name: "Cancelar",
      }),
    );
    expect(await screen.findByLabelText("Data")).toHaveValue(plusDays(today, 20));
    await u.keyboard("{Escape}");
    await u.click(await screen.findByRole("button", { name: "Continuar preenchendo" }));
    // Outra pessoa grava antes: a data dela aparece no alto, e a escrita aqui fica.
    const waiting = centerStore.forecasts.find((f) => f.entitlementId === CENTER.review)!;
    centerStore.forecasts.unshift({
      ...waiting,
      id: centerId(7_777),
      dueOn: plusDays(today, 50),
      note: "De outra pessoa",
    });
    Object.assign(waiting, { status: "superseded" });
    await u.click(form().getByRole("button", { name: "Validar a data" }));
    expect(await form().findByText(new RegExp(shortDay(plusDays(today, 50))))).toBeVisible();
    expect(form().getByLabelText("Data")).toHaveValue(plusDays(today, 20));
    expect(form().getByLabelText("Observação (opcional)")).toHaveValue("Combinado por telefone");
    await u.click(form().getByRole("button", { name: "Validar a data" }));
    expect(await screen.findByRole("dialog", { name: "Retorno definido" })).toBeVisible();
    expect(centerStore.forecasts[0]).toMatchObject({ dueOn: plusDays(today, 20), note: "Combinado por telefone" });
  });
  it("o retorno validado entra em Aprazamentos sem marcar horário nem criar dose", async () => {
    const u = user();
    const doses = centerStore.doses.length;
    open("/aplicacoes?aba=retornos&ver=review");
    await u.click(await screen.findByRole("button", { name: /^Validar data: .*Clara Modelo/ }));
    const form = within(await screen.findByRole("dialog", { name: /^Retorno de/ }));
    await u.type(await form.findByLabelText("Data"), plusDays(today, 20));
    await u.click(form.getByRole("radio", { name: /Validar agora/ }));
    await u.click(form.getByRole("button", { name: "Validar a data" }));
    expect(await screen.findByRole("dialog", { name: "Retorno definido" })).toHaveTextContent(
      /O horário ainda não foi marcado/,
    );
    expect(screen.getByRole("link", { name: "Agendar retorno" }).getAttribute("href")).toContain(
      `dia=${plusDays(today, 20)}`,
    );
    expect(centerStore.doses).toHaveLength(doses);
    expect(centerStore.forecasts.filter((f) => f.entitlementId === CENTER.review).map((f) => f.status)).toEqual([
      "confirmed",
      "superseded",
    ]);
  });
  it("validar começa na data que está esperando, e não na primeira que o sistema calculou", async () => {
    const u = user();
    const waiting = centerStore.forecasts.find((f) => f.entitlementId === CENTER.review)!;
    Object.assign(waiting, { entitlementId: CENTER.anaSecond, personId: CENTER.ana, dueOn: plusDays(today, 45) });
    Object.assign(waiting, { vaccine: { id: CENTER.hexa, name: "Hexavalente de demonstração" }, note: "Combinado" });
    open("/aplicacoes?aba=retornos&ver=review");
    await u.click(await screen.findByRole("button", { name: /^Validar data: .*Ana Exemplo/ }));
    const form = within(await screen.findByRole("dialog", { name: /^Retorno de/ }));
    // O pacote calcula outra data, que continua à vista para escolher.
    expect(await form.findByRole("radio", { name: /como no pacote contratado/ })).not.toBeChecked();
    expect(form.getByLabelText("Data")).toHaveValue(plusDays(today, 45));
    await u.click(form.getByRole("button", { name: "Validar a data" }));
    expect(await screen.findByRole("dialog", { name: "Retorno definido" })).toBeVisible();
    expect(centerStore.forecasts[0]).toMatchObject({
      status: "confirmed",
      dueOn: plusDays(today, 45),
      note: "Combinado",
    });
  });
  it("o formulário preenchido pergunta antes de fechar; o vazio fecha direto", async () => {
    const u = user();
    open(`/aplicacoes?aba=historico&registro=${RECORD}`);
    const drawer = await screen.findByRole("dialog", { name: /Maria Aparecida/ });
    const start = async () => {
      await u.click(await within(drawer).findByRole("button", { name: /^Mais:/ }));
      await u.click(await screen.findByRole("menuitem", { name: "Registrar reação" }));
      return within(await screen.findByRole("dialog", { name: "Registrar reação" }));
    };
    await u.click((await start()).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Registrar reação" })).not.toBeInTheDocument());
    const form = await start();
    await u.type(form.getByLabelText("O que a pessoa relatou"), "Relato comprido");
    await u.keyboard("{Escape}");
    const ask = within(await screen.findByRole("dialog", { name: "Fechar sem gravar?" }));
    await u.click(ask.getByRole("button", { name: "Continuar preenchendo" }));
    expect(form.getByLabelText("O que a pessoa relatou")).toHaveValue("Relato comprido");
    await u.click(form.getByRole("button", { name: "Cancelar" }));
    await u.click(await screen.findByRole("button", { name: "Fechar sem gravar" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Registrar reação" })).not.toBeInTheDocument());
    expect(centerStore.reactions).toHaveLength(0);
  });
  it("se outra pessoa anotou antes, o relato escrito continua ali, ao lado da anotação nova", async () => {
    const u = user();
    const api = createVaccinationCenterMock(session());
    const state = {
      onsetAt: centerStore.records[0]!.application.applied.at,
      severity: "not_serious",
      followUpOn: null,
      notification: "not_applicable",
      notifiedOn: null,
      notificationProtocol: null,
      conduct: null,
    } as const;
    const { id } = await api.createReaction(
      { applicationId: RECORD, ...state, description: "Primeiro relato" },
      "chave-da-criacao",
    );
    open(`/aplicacoes?aba=reacoes&reacao=${id}`);
    await u.click(await screen.findByRole("button", { name: "Registrar acompanhamento" }));
    const form = within(await screen.findByRole("dialog", { name: "Registrar acompanhamento" }));
    await u.type(form.getByLabelText("O que mudou"), "Meu relato comprido");
    await api.addReactionEntry(
      id,
      { ...state, kind: "follow_up", lastSeq: 1, severity: "serious", description: "Anotação de outra pessoa" },
      "chave-de-outra-pessoa",
    );
    await u.click(form.getByRole("button", { name: "Gravar acompanhamento" }));
    expect(await form.findByText("Anotação de outra pessoa")).toBeVisible();
    expect(form.getByLabelText("O que mudou")).toHaveValue("Meu relato comprido");
    // O que não foi mexido acompanha a anotação nova, em vez de desfazê-la.
    expect(form.getByLabelText("Gravidade")).toHaveValue("serious");
    await u.click(form.getByRole("button", { name: "Gravar acompanhamento" }));
    expect(await screen.findByText("Meu relato comprido")).toBeVisible();
    expect(centerStore.reactions[0]!.entries.map((e) => e.seq)).toEqual([3, 2, 1]);
  });
  it("a reação aparece no registro e na lista, sem o relato na lista e sem mexer no estoque", async () => {
    const u = user();
    const stock = JSON.stringify(centerStore.lots);
    open(`/aplicacoes?aba=historico&registro=${RECORD}`);
    const drawer = await screen.findByRole("dialog", { name: /Maria Aparecida/ });
    expect(await within(drawer).findByText("Nenhuma reação registrada para esta dose.")).toBeVisible();
    await u.click(within(drawer).getByRole("button", { name: /^Mais:/ }));
    await u.click(await screen.findByRole("menuitem", { name: "Registrar reação" }));
    const form = within(await screen.findByRole("dialog", { name: "Registrar reação" }));
    await u.type(form.getByLabelText("Quando começou"), `${plusDays(today, -69)}T10:00`);
    await u.selectOptions(form.getByLabelText("Gravidade"), "not_serious");
    await u.type(form.getByLabelText("O que a pessoa relatou"), "Relato sintético");
    await u.click(form.getAllByRole("radio")[0]!);
    await u.click(form.getByRole("button", { name: "Registrar reação" }));
    await waitFor(() =>
      expect(within(drawer).queryByText("Nenhuma reação registrada para esta dose.")).not.toBeInTheDocument(),
    );
    await u.click(within(drawer).getByRole("button", { name: "Abrir caso" }));
    expect(await screen.findByText("Relato sintético")).toBeVisible();
    act(() => window.history.replaceState(null, "", "/aplicacoes?aba=reacoes"));
    expect(JSON.stringify(centerStore.lots)).toBe(stock);
  });
  it("a carteira separa confirmadas, retornos previstos e contratadas", async () => {
    const u = user();
    open("/aplicacoes?aba=carteira");
    await u.type(await screen.findByLabelText("Procurar pessoa"), "maria aparecida");
    await u.click(await screen.findByRole("button", { name: /Abrir carteira de Maria/ }));
    const region = async (name: string) => within(await screen.findByRole("region", { name }));
    expect((await region("Confirmadas na rede")).getAllByRole("listitem")).toHaveLength(1);
    expect((await region("Contratadas e ainda não aplicadas")).getAllByRole("listitem")).toHaveLength(1);
    expect((await region("Retornos previstos")).getAllByRole("listitem")).toHaveLength(1);
    expect(window.location.search).not.toMatch(/maria/i);
  });
});

function centerStoreRecordId() {
  return centerStore.records[0]!.application.id;
}
