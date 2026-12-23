// ADR-0074 (T-0111): a sala de vacinação por atendimento. O que não pode falhar na tela: a unidade fora da lista continua com a
// Central anterior; a falha não apaga a fila nem vira zero; a resposta velha não troca a lista; iniciar e assumir são do
// servidor; a gravação sem resposta é conferida antes de repetir; e nenhum nome vai para o endereço ou para o navegador.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { VaccinationCenterEntry } from "@/features/applications/center/center";
import type { VaccinationCenterData } from "@/features/applications/center/data";
import { CenterUnitsProvider } from "@/features/applications/center/rollout";
import { vaccinationRoomUnits } from "@/features/applications/center/units";
import { RoomUnitsProvider } from "@/features/applications/room/rollout";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { SessionProvider } from "@/lib/session/session-provider";
import { centerStore, createVaccinationCenterMock, resetCenterStore } from "@/mocks/vaccination-center/data";
import { CENTER, centerId, HERE, SISTER } from "@/mocks/vaccination-center/store";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";

type Api = VaccinationCenterData;
const spy = vi.hoisted(() => ({
  room: vi.fn(),
  attendance: vi.fn(),
  apply: vi.fn(),
  start: vi.fn(),
  changeUnit: vi.fn(),
  /** Troca o que uma chamada faz neste teste. */
  over: {} as Record<string, ((next: () => Promise<unknown>, ...args: never[]) => Promise<unknown>) | undefined>,
}));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: spy.changeUnit }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/aplicacoes",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/applications/center/data", () => ({
  createVaccinationCenterData: (session: C.SessionContext) => {
    const api = createVaccinationCenterMock(session);
    const wrap =
      (name: string, seen?: (...args: unknown[]) => void) =>
      (...args: unknown[]) => {
        seen?.(...args);
        const next = () => (api as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]!(...args);
        return spy.over[name]?.(next, ...(args as never[])) ?? next();
      };
    return {
      ...api,
      room: wrap("room", spy.room),
      attendance: wrap("attendance", spy.attendance),
      apply: wrap("apply", spy.apply),
      start: wrap("start", spy.start),
      outcome: wrap("outcome"),
      overview: wrap("overview"),
      complete: wrap("complete"),
      history: wrap("history"),
      summary: wrap("summary"),
    } as Api;
  },
}));
vi.mock("@/features/applications/center/official", () => ({
  OFFICIAL_HREF: "/aplicacoes/envios",
  useOfficialPending: () => ({
    allowed: true,
    data: { pending: 3, errors: 1, late: 0, off: true },
    loading: false,
    error: null,
    reload: () => undefined,
  }),
}));

beforeAll(installBrowserMocks);
let network = 0;
beforeEach(async () => {
  await new Promise((done) => setTimeout(done, 10));
  vi.unstubAllEnvs();
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/aplicacoes");
  resetCenterStore({ room: true });
  for (const f of [spy.room, spy.attendance, spy.apply, spy.start]) f.mockClear();
  spy.changeUnit.mockReset();
  spy.over = {};
  network++;
});
const session = (profile: MockProfile = "admin", more: Partial<C.SessionContext> = {}): C.SessionContext => {
  const s = getMockSession(profile);
  return { ...s, tenant: { ...s.tenant, id: centerId(910_000 + network) }, ...more };
};
const tree = (s: C.SessionContext, room: readonly string[] = s.units.map((u) => u.id)) => (
  <CenterUnitsProvider units={s.units.map((u) => u.id)}>
    <RoomUnitsProvider units={room}>
      <SessionProvider session={s}>
        <VaccinationCenterEntry />
      </SessionProvider>
    </RoomUnitsProvider>
  </CenterUnitsProvider>
);
function open(address = "/aplicacoes", s: C.SessionContext = session(), room?: readonly string[]) {
  window.history.replaceState(null, "", address);
  return render(tree(s, room));
}
const user = () => userEvent.setup({ delay: null });
const list = async (name: string) =>
  within(await screen.findByRole("table", { name }))
    .getAllByRole("row")
    .slice(1);
const counter = async (name: RegExp) =>
  within(await screen.findByRole("region", { name: "Situação da sala", hidden: true })).getByRole("button", {
    name,
    hidden: true,
  });
const search = () => screen.getByRole("searchbox", { name: "Buscar na sala" });
/** A volta para a aba: o mesmo caminho da atualização automática, sem esperar o intervalo. */
const wake = () => act(() => void document.dispatchEvent(new Event("visibilitychange")));
const visit = (id: string) => centerStore.attendances.find((a) => a.id === id)!;
const panel = (name = "Ana Exemplo") => screen.findByRole("dialog", { name });
async function begin(u: ReturnType<typeof user>, p: HTMLElement) {
  await u.click(await within(p).findByRole("checkbox", { name: /Confirmei o nome e o nascimento/ }));
  await u.click(within(p).getByRole("button", { name: "Iniciar atendimento" }));
}
/** Da triagem à última marca, sem confirmar. A identidade já foi conferida ao iniciar. */
async function conference(u: ReturnType<typeof user>, el: HTMLElement) {
  const p = within(el);
  const sure = await p.findByRole("checkbox", { name: /Confirmei o nome e o nascimento/ });
  if (!(sure as HTMLInputElement).checked) await u.click(sure);
  for (const radio of p.getAllByRole("radio", { name: "Não" })) await u.click(radio);
  await u.click(p.getByRole("button", { name: "Continuar" }));
  await u.click(await p.findByRole("checkbox", { name: /Conferi no frasco/ }));
  await u.click(p.getByRole("button", { name: "Continuar" }));
  await u.selectOptions(await p.findByLabelText("Local da aplicação"), "left_deltoid");
  await u.click(p.getByRole("button", { name: "Continuar" }));
  await u.click(await p.findByRole("checkbox", { name: /A dose já foi administrada/ }));
}

describe("ativação por unidade", () => {
  it("vazia não liga nada; a lista liga só unidades da pessoa, e só onde a Central está ligada", () => {
    const s = session();
    vi.stubEnv("VACCINATION_CENTER_UNITS", "*");
    vi.stubEnv("VACCINATION_ROOM_REDESIGN_UNITS", "");
    expect(vaccinationRoomUnits(s)).toEqual([]);
    vi.stubEnv("VACCINATION_ROOM_REDESIGN_UNITS", `${HERE.id}, ${centerId(999)}`);
    expect(vaccinationRoomUnits(s)).toEqual([HERE.id]);
    vi.stubEnv("VACCINATION_ROOM_REDESIGN_UNITS", "*");
    expect(vaccinationRoomUnits(s)).toEqual(s.units.map((u) => u.id));
    vi.stubEnv("VACCINATION_CENTER_UNITS", SISTER.id);
    expect(vaccinationRoomUnits(s)).toEqual([SISTER.id]);
  });
  it("fora da lista, a Central anterior continua igual, sem convite para a sala nova", async () => {
    open("/aplicacoes", session(), [SISTER.id]);
    expect(await screen.findByRole("table", { name: "Fila de doses" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Situação da sala" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sala nova|Central nova/i })).not.toBeInTheDocument();
    expect(spy.room).not.toHaveBeenCalled();
  });
  it("a volta à Central anterior vale na aba, mostra o que foi feito na sala nova e tem caminho de volta", async () => {
    const u = user();
    open();
    await begin(
      u,
      (await u.click(await screen.findByRole("button", { name: "Conferir: Bia Menor Exemplo" })),
      await panel("Bia Menor Exemplo")),
    );
    await waitFor(() => expect(visit(CENTER.biaVisit).status).toBe("in_service"));
    await u.click(within(await panel("Bia Menor Exemplo")).getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await u.click(screen.getByRole("button", { name: "Usar a Central anterior" }));
    const rows = within(await screen.findByRole("table", { name: "Fila de doses" }));
    expect((await rows.findAllByText("Em atendimento")).length).toBe(4);
    await u.click(screen.getByRole("button", { name: /Usar a sala nova|Voltar à sala nova|Central nova/ }));
    expect(await counter(/Em atendimento/)).toHaveTextContent("3");
  });
});

describe("a fila por atendimento", () => {
  it("junta as doses da pessoa numa linha, em ordem de chegada, com a espera do servidor", async () => {
    const u = user();
    open();
    const rows = await list("Na fila");
    expect(rows.map((r) => within(r).getAllByRole("cell")[1]!.textContent)).toEqual([
      expect.stringContaining("Ana Exemplo"),
      expect.stringContaining("Bia Menor Exemplo"),
      expect.stringContaining("Davi Menor Exemplo"),
      expect.stringContaining("Maria Aparecida"),
    ]);
    expect(rows[0]).toHaveTextContent(/19\smin/);
    expect(await counter(/Na fila/)).toHaveTextContent("4");
    // A segunda dose não é outra linha nem outro número: abre na própria linha.
    const more = within(rows[0]!).getByRole("button", { name: "Mostrar as 2 doses de Ana Exemplo" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await u.click(more);
    expect(within(screen.getByRole("list", { name: "Doses de Ana Exemplo" })).getAllByRole("listitem")).toHaveLength(2);
  });
  it("cada indicador abre a lista com o mesmo número, contando todas as páginas", async () => {
    resetCenterStore({ room: true, queue: 40 });
    const u = user();
    open();
    expect(await counter(/Na fila/)).toHaveTextContent("44");
    expect(await list("Na fila")).toHaveLength(25);
    expect(screen.getByText(/25 de 44/)).toBeVisible();
    for (const [name, caption, n] of [
      [/Em atendimento/, "Em atendimento", 2],
      [/A chegar/, "A chegar", 4],
    ] as const) {
      await u.click(await counter(name));
      expect(await list(caption)).toHaveLength(n);
      expect(await counter(name)).toHaveTextContent(String(n));
      expect(await counter(name)).toHaveAttribute("aria-pressed", "true");
    }
  });
  it("quem está depois da primeira página é encontrado pela busca, sem o nome no endereço", async () => {
    resetCenterStore({ room: true, queue: 40 });
    const u = user();
    open();
    await list("Na fila");
    await u.type(search(), "fila 40{Enter}");
    await waitFor(async () => expect(await list("Na fila")).toHaveLength(1));
    expect((await list("Na fila"))[0]).toHaveTextContent("Pessoa na Fila 40 Exemplo");
    // O total da unidade não muda com a busca: ela aparece ao lado.
    expect(await counter(/Na fila/)).toHaveTextContent("44");
    expect(await counter(/Na fila/)).toHaveTextContent("1 na busca");
    expect(window.location.href).not.toMatch(/fila\+?40|Pessoa/i);
    expect(JSON.stringify({ ...sessionStorage })).not.toMatch(/Pessoa|fila 40/i);
  });
  it("a pessoa de outra etapa é apontada pela busca, com a saída para ela", async () => {
    const u = user();
    open();
    await list("Na fila");
    await u.type(search(), "heitor{Enter}");
    expect(await screen.findByText("Ninguém encontrado com esta busca")).toBeVisible();
    await u.click(screen.getByRole("button", { name: "Em atendimento (1)" }));
    expect((await list("Em atendimento"))[0]).toHaveTextContent("Heitor Exemplo");
  });
  it("a mesma pessoa em dois horários se distingue pelo código do atendimento", async () => {
    open("/aplicacoes?etapa=chegar");
    const rows = (await list("A chegar")).filter((r) => r.textContent!.includes("Ana Exemplo"));
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => /Atendimento (\d{6})/.exec(r.textContent!)?.[1])).toEqual([
      C.attendanceCode(centerId(170)),
      C.attendanceCode(centerId(171)),
    ]);
  });
  it("a consulta de doses por data continua a um filtro de distância, com links salvos", async () => {
    open("/aplicacoes?periodo=today");
    expect(await screen.findByRole("table", { name: "Fila de doses" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Período" })).toBeVisible();
    await user().click(screen.getByRole("button", { name: "Voltar à fila de hoje" }));
    expect(await list("Na fila")).toHaveLength(4);
  });
});

describe("atualização automática e falhas", () => {
  it("quem chega aparece sozinho, sem perder a busca, o foco nem o painel aberto", async () => {
    const u = user();
    open();
    await list("Na fila");
    await u.type(search(), "exemplo{Enter}");
    await waitFor(async () => expect(await counter(/Na fila/)).toHaveTextContent("3 na busca"));
    Object.assign(visit(CENTER.ritaVisit), {
      status: "arrived",
      arrived: { at: new Date().toISOString(), userId: centerId(92), name: "Recepção Exemplo" },
    });
    await wake();
    await waitFor(async () => expect(await list("Na fila")).toHaveLength(4));
    expect(search()).toHaveValue("exemplo");
    expect(search()).toHaveFocus();
  });
  it("se a atualização falha, a fila fica na tela com a hora dela e o aviso; nada vira zero", async () => {
    open();
    await list("Na fila");
    spy.over.room = () => Promise.reject(new TypeError("sem conexão"));
    await wake();
    expect(await screen.findByText(/Sem conexão com o sistema/)).toBeVisible();
    expect(await list("Na fila")).toHaveLength(4);
    expect(await counter(/Na fila/)).toHaveTextContent("4");
    spy.over.room = undefined;
    await user().click(screen.getByRole("button", { name: "Tentar agora" }));
    await waitFor(() => expect(screen.queryByText(/Sem conexão/)).not.toBeInTheDocument());
  });
  it("sem a primeira resposta, a falha não é uma fila vazia nem um zero", async () => {
    spy.over.room = () => Promise.reject(new ProblemError(problemFromCode("internal_error")));
    open();
    await waitFor(async () => expect(await counter(/Na fila/)).toHaveTextContent("indisponível"));
    expect(await counter(/Na fila/)).toHaveTextContent("–");
    expect(screen.queryByText("Ninguém está esperando agora")).not.toBeInTheDocument();
  });
  it("a resposta da lista anterior, que chega depois, não troca a lista de agora", async () => {
    const u = user();
    open();
    await list("Na fila");
    let release: () => void = () => undefined;
    spy.over.room = async (next, input: C.VaccinationRoomRequest) => {
      const page = await next();
      if (input.stage === "expected") await new Promise<void>((go) => (release = go));
      return page;
    };
    await u.click(await counter(/A chegar/));
    await u.click(await counter(/Em atendimento/));
    expect(await list("Em atendimento")).toHaveLength(2);
    await act(async () => release());
    expect(await list("Em atendimento")).toHaveLength(2);
    expect(screen.queryByRole("table", { name: "A chegar" })).not.toBeInTheDocument();
  });
  it("ao trocar a unidade consultada, os números da anterior não ficam sob o nome da nova", async () => {
    open();
    await waitFor(async () => expect(await counter(/Na fila/)).toHaveTextContent("4"));
    spy.over.room = () => new Promise(() => undefined);
    act(() => {
      window.history.replaceState(null, "", `/aplicacoes?aba=sala&escopo=${SISTER.id}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(async () => expect(await counter(/Na fila/)).toHaveTextContent("carregando"));
    expect(await counter(/Na fila/)).toHaveTextContent("–");
  });
  it("se só as doses aplicadas deixam de se atualizar, a lista fica e a tela avisa", async () => {
    centerStore.records[0]!.application.applied.at = new Date().toISOString();
    open("/aplicacoes?etapa=aplicadas");
    await list("Doses aplicadas hoje");
    spy.over.history = () => Promise.reject(new TypeError("sem conexão"));
    await wake();
    expect(await screen.findByText(/pode faltar uma dose registrada há pouco/)).toBeVisible();
    expect((await list("Doses aplicadas hoje")).length).toBeGreaterThan(0);
  });
  it("com o CPF na busca, a lista não se repete sozinha", async () => {
    const u = user();
    open();
    await list("Na fila");
    await u.type(search(), "529.982.247-25{Enter}");
    expect(await screen.findByText(/a lista não se atualiza sozinha/)).toBeVisible();
    await screen.findByText("Ninguém encontrado com esta busca");
    const before = spy.room.mock.calls.length;
    await wake();
    await wake();
    expect(spy.room.mock.calls.length).toBe(before);
    expect(window.location.href).not.toContain("529");
  });
});

describe("ver o próximo", () => {
  it("abre a conferência do primeiro da fila sem iniciar nem registrar", async () => {
    const u = user();
    open();
    await list("Na fila");
    await u.click(screen.getByRole("button", { name: "Ver próximo" }));
    expect(await panel()).toHaveTextContent("Confira quem é a pessoa");
    expect(visit(CENTER.anaVisit).status).toBe("arrived");
    expect(spy.start).not.toHaveBeenCalled();
  });
  it("com uma busca que não o inclui, pergunta antes de abrir outra pessoa", async () => {
    const u = user();
    open();
    await list("Na fila");
    await u.type(search(), "davi{Enter}");
    await waitFor(async () => expect(await list("Na fila")).toHaveLength(1));
    await u.click(screen.getByRole("button", { name: "Ver próximo" }));
    const ask = await screen.findByRole("dialog", { name: "O próximo da fila não está na sua busca" });
    expect(ask).toHaveTextContent("Ana Exemplo");
    await u.click(within(ask).getByRole("button", { name: "Continuar na busca" }));
    expect(search()).toHaveValue("davi");
    expect(new URLSearchParams(window.location.search).has("atendimento")).toBe(false);
  });
  it("vale o que está escrito, mesmo antes de a lista responder: outra pessoa nunca abre sem pergunta", async () => {
    const u = user();
    for (const text of ["davi", "529.982.247-25"]) {
      const { unmount } = open();
      await list("Na fila");
      // A busca ainda não respondeu quando a pessoa clica.
      spy.over.room = (next, input: C.VaccinationRoomRequest) =>
        input.limit === 1 ? next() : new Promise(() => undefined);
      await u.clear(search());
      await u.type(search(), text);
      await u.click(screen.getByRole("button", { name: "Ver próximo" }));
      expect(await screen.findByRole("dialog", { name: "O próximo da fila não está na sua busca" })).toBeVisible();
      expect(new URLSearchParams(window.location.search).has("atendimento")).toBe(false);
      spy.over.room = undefined;
      await u.click(screen.getByRole("button", { name: "Continuar na busca" }));
      await u.clear(search());
      unmount();
    }
  });
  it("sem ninguém esperando, a ação principal é a agenda, e só uma vez", async () => {
    for (const a of centerStore.attendances) if (a.status === "arrived") a.status = "left";
    open();
    expect(await screen.findByText("Ninguém está esperando agora")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Ver próximo" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Ver agenda" })).toHaveLength(1);
  });
});

describe("o atendimento", () => {
  it("inicia só com a pessoa conferida; as duas doses continuam em aberto e nada sai do estoque", async () => {
    const u = user();
    open(`/aplicacoes?atendimento=${CENTER.anaVisit}`);
    const p = await panel();
    await u.click(await within(p).findByRole("button", { name: "Iniciar atendimento" }));
    expect(await within(p).findByText("Confirme a pessoa antes de iniciar.")).toBeVisible();
    expect(spy.start).not.toHaveBeenCalled();
    await begin(u, p);
    expect(await within(p).findByText("Falta conferir 2 doses")).toBeVisible();
    expect(await counter(/Em atendimento/)).toHaveTextContent("3");
    expect(spy.apply).not.toHaveBeenCalled();
  });
  it("se outra pessoa iniciou antes, diz quem está com o atendimento e pede o motivo para assumir", async () => {
    const u = user();
    open(`/aplicacoes?atendimento=${CENTER.anaVisit}`);
    const p = await panel();
    await within(p).findByRole("button", { name: "Iniciar atendimento" });
    const a = visit(CENTER.anaVisit);
    Object.assign(a, {
      status: "in_service",
      version: a.version + 1,
      started: { at: new Date().toISOString(), userId: CENTER.colleague, name: "Enfermagem Exemplo" },
    });
    await begin(u, p);
    expect(await within(p).findByText(/Enfermagem Exemplo está com este atendimento/)).toBeVisible();
    expect(within(p).queryByRole("button", { name: /^Conferir/ })).not.toBeInTheDocument();
    await u.click(within(p).getByRole("button", { name: "Assumir atendimento" }));
    await u.click(within(p).getByRole("button", { name: "Confirmar a troca" }));
    expect(await within(p).findByText("Escolha o motivo.")).toBeVisible();
    expect(a.transfers).toHaveLength(0);
    await u.selectOptions(within(p).getByLabelText("Motivo da troca"), C.ATTENDANCE_TRANSFER_REASONS[0]);
    await u.click(within(p).getByRole("button", { name: "Confirmar a troca" }));
    expect((await within(p).findAllByRole("button", { name: /^Conferir/ })).length).toBe(2);
    expect(a.transfers).toHaveLength(1);
  });
  it("a chegada iniciada cuja resposta se perdeu não é repetida", async () => {
    const u = user();
    spy.over.start = async (next) => {
      await next();
      throw new TypeError("sem conexão");
    };
    open(`/aplicacoes?atendimento=${CENTER.anaVisit}`);
    const p = await panel();
    await begin(u, p);
    expect(await within(p).findByText("Falta conferir 2 doses")).toBeVisible();
    expect(spy.start).toHaveBeenCalledTimes(1);
  });
  it("encerrar com dose em aberto diz para onde ela vai e não a consome", async () => {
    const u = user();
    open(`/aplicacoes?atendimento=${CENTER.heitorVisit}`);
    const p = await panel("Heitor Exemplo");
    await u.click(await within(p).findByRole("button", { name: "Encerrar atendimento" }));
    const ask = await screen.findByRole("dialog", { name: "Encerrar o atendimento?" });
    expect(ask).toHaveTextContent(/continuam contratadas.*sem consumir o\s+pacote nem o estoque/);
    await u.click(within(ask).getByRole("button", { name: "Encerrar atendimento" }));
    expect(await screen.findByText(/Atendimento encerrado: 0 doses aplicadas/)).toBeVisible();
    for (const id of [CENTER.heitorFlu, CENTER.heitorHexa])
      expect(centerStore.doses.find((d) => d.entitlementId === id)!.status).toBe("open");
  });
  it("a compra nova de quem está na sala abre o atendimento dela e é conferida à parte", async () => {
    const u = user();
    const bought = centerId(990);
    const base = centerStore.doses.find((d) => d.entitlementId === CENTER.joseNow)!;
    centerStore.doses.push({ ...base, entitlementId: bought, personId: CENTER.heitor });
    open("/aplicacoes?etapa=compras");
    const rows = await list("Compras fora da fila");
    const row = rows.find((r) => r.textContent!.includes("Heitor Exemplo"))!;
    expect(row).toHaveTextContent("Na sala");
    // Outra chegada seria recusada: a linha não a oferece.
    expect(within(row).queryByRole("button", { name: /Registrar chegada/ })).not.toBeInTheDocument();
    await u.click(within(row).getByRole("button", { name: /^Abrir atendimento: Heitor/ }));
    const p = await panel("Heitor Exemplo");
    const loose = within(await within(p).findByRole("region", { name: "Comprou hoje, fora deste atendimento" }));
    await u.click(loose.getByRole("button", { name: /^Conferir/ }));
    await conference(u, p);
    await u.click(within(p).getByRole("button", { name: "Confirmar aplicação" }));
    expect(await within(p).findByText(/A aplicação foi registrada, e uma dose/)).toBeVisible();
    expect(spy.apply.mock.calls[0]![0]).toMatchObject({ entitlementId: bought });
    expect(spy.apply.mock.calls[0]![0]).not.toHaveProperty("appointmentId");
    // As doses do atendimento continuam por aplicar.
    expect(within(p).getByText(/Faltam 2 doses/)).toBeVisible();
    expect(visit(CENTER.heitorVisit).status).toBe("in_service");
  });
  it("se o atendimento foi cancelado por outra pessoa, encerrar não vira sucesso", async () => {
    const u = user();
    open(`/aplicacoes?atendimento=${CENTER.heitorVisit}`);
    const p = await panel("Heitor Exemplo");
    await u.click(await within(p).findByRole("button", { name: "Encerrar atendimento" }));
    const ask = await screen.findByRole("dialog", { name: "Encerrar o atendimento?" });
    spy.over.complete = () => {
      Object.assign(visit(CENTER.heitorVisit), {
        status: "cancelled",
        version: 99,
        finishedAt: new Date().toISOString(),
      });
      return Promise.reject(new ProblemError(problemFromCode("appointment.invalid_transition")));
    };
    await u.click(within(ask).getByRole("button", { name: "Encerrar atendimento" }));
    expect(await within(ask).findByRole("alert")).toBeVisible();
    await waitFor(() => expect(within(ask).getByRole("button", { name: "Encerrar atendimento" })).toBeDisabled());
    await u.click(within(ask).getAllByRole("button", { name: "Fechar" })[0]!);
    expect(await within(p).findByText("Este atendimento não está mais aberto")).toBeVisible();
  });
  it("com uma dose marcada e ainda não vendida, não diz que o atendimento está concluído", async () => {
    const u = user();
    spy.over.attendance = async (next) => {
      const d = (await next()) as C.VaccinationAttendanceDetail;
      const [, second] = d.attendance.doses;
      const missing = { ...second!, entitlementId: null, saleNumber: null, status: "open" as const };
      return { ...d, attendance: { ...d.attendance, doses: [d.attendance.doses[0]!, missing] } };
    };
    open(`/aplicacoes?atendimento=${CENTER.heitorVisit}&entitlementId=${CENTER.heitorFlu}`);
    const p = await panel("Heitor Exemplo");
    await conference(u, p);
    await u.click(within(p).getByRole("button", { name: "Confirmar aplicação" }));
    expect(await within(p).findByText("Uma dose marcada ainda não foi vendida.")).toBeVisible();
    expect(within(p).queryByText(/Ele está concluído/)).not.toBeInTheDocument();
    await u.click(within(p).getByRole("button", { name: "Ver o atendimento" }));
    expect(await within(p).findByRole("button", { name: "Encerrar atendimento" })).toBeVisible();
  });
  it("a recepção registra a chegada, mas não inicia nem vê o responsável clínico", async () => {
    const u = user();
    open("/aplicacoes?etapa=chegar", session("recepcao"));
    await u.click(await screen.findByRole("button", { name: "Registrar chegada: Rita Convênio Exemplo" }));
    await waitFor(() => expect(visit(CENTER.ritaVisit).status).toBe("arrived"));
    await u.click(await counter(/Na fila/));
    await u.click(await screen.findByRole("button", { name: "Ver: Bia Menor Exemplo" }));
    const p = await panel("Bia Menor Exemplo");
    expect(await within(p).findByText("Só quem aplica vê")).toBeVisible();
    expect(within(p).queryByRole("button", { name: "Iniciar atendimento" })).not.toBeInTheDocument();
  });
});

describe("a gravação sem resposta", () => {
  const start = async (u: ReturnType<typeof user>) => {
    open(`/aplicacoes?atendimento=${CENTER.heitorVisit}&entitlementId=${CENTER.heitorFlu}`);
    const p = await panel("Heitor Exemplo");
    await conference(u, p);
    return p;
  };
  it("se entrou, mostra o registro e não oferece repetir", async () => {
    const u = user();
    const p = await start(u);
    spy.over.apply = async (next) => {
      await next();
      throw new TypeError("sem conexão");
    };
    await u.click(within(p).getByRole("button", { name: "Confirmar aplicação" }));
    expect(await screen.findByText(/A aplicação foi registrada, e uma dose/)).toBeVisible();
    expect(spy.apply).toHaveBeenCalledTimes(1);
    expect(centerStore.records.filter((r) => r.application.entitlementId === CENTER.heitorFlu)).toHaveLength(1);
    // A outra dose continua não aplicada, e a tela diz isso.
    expect(screen.getByText(/Falta 1 dose deste atendimento/)).toBeVisible();
    expect(sessionStorage.length).toBe(0);
  });
  it("enquanto não dá para saber, não orienta nova dose; a dúvida sobrevive ao recarregar, sem nome guardado", async () => {
    const u = user();
    const p = await start(u);
    spy.over.apply = () => Promise.reject(new TypeError("sem conexão"));
    spy.over.outcome = () => Promise.reject(new TypeError("sem conexão"));
    await u.click(within(p).getByRole("button", { name: "Confirmar aplicação" }));
    expect(await within(p).findByRole("button", { name: "Conferir a gravação" })).toBeVisible();
    expect(p).toHaveTextContent(/não aplique outra dose/i);
    const saved = JSON.stringify(Object.values({ ...sessionStorage }));
    expect(saved).toContain(CENTER.heitorFlu);
    expect(saved).not.toMatch(/Heitor|Influenza|FLU-/i);
  });
  it("se não entrou, grava de novo com a hora do primeiro envio e registra uma vez", async () => {
    const u = user();
    const p = await start(u);
    spy.over.apply = () => Promise.reject(new TypeError("sem conexão"));
    await u.click(within(p).getByRole("button", { name: "Confirmar aplicação" }));
    const again = await within(p).findByRole("button", { name: "Gravar este registro de novo" });
    spy.over.apply = undefined;
    const before = new Date().toISOString();
    await u.click(again);
    expect(await screen.findByText(/A aplicação foi registrada, e uma dose/)).toBeVisible();
    const [first, second] = spy.apply.mock.calls.map(([input]) => input as C.ApplicationCreateRequest);
    expect(second).toEqual({ ...first, appliedAt: expect.any(String) as string });
    // A dose foi aplicada antes do primeiro envio: a hora não é a da repetição.
    expect(second!.appliedAt! < before).toBe(true);
    expect(centerStore.records.filter((r) => r.application.entitlementId === CENTER.heitorFlu)).toHaveLength(1);
  });
});

describe("a gravação sem resposta que não é de quem enviou", () => {
  it("se outra pessoa registrou a dose, não vira sucesso: diz quem foi e pede para avisar", async () => {
    const u = user();
    open(`/aplicacoes?atendimento=${CENTER.heitorVisit}&entitlementId=${CENTER.heitorFlu}`);
    const p = await panel("Heitor Exemplo");
    await conference(u, p);
    spy.over.apply = () => Promise.reject(new TypeError("sem conexão"));
    spy.over.outcome = () =>
      Promise.resolve({
        entitlementId: CENTER.heitorFlu,
        state: "applied",
        application: {
          id: centerId(991),
          appliedAt: new Date().toISOString(),
          recordedAt: new Date().toISOString(),
          vaccinatorName: "Enfermagem Exemplo",
          lotNumber: "OUTRO-1",
          mine: false,
        },
      } satisfies C.VaccinationDoseOutcome);
    await u.click(within(p).getByRole("button", { name: "Confirmar aplicação" }));
    expect(await within(p).findByText(/Enfermagem Exemplo já registrou esta dose/)).toBeVisible();
    expect(p).toHaveTextContent(/pode ter recebido duas: avise a gerência/);
    expect(within(p).queryByText(/A aplicação foi registrada/)).not.toBeInTheDocument();
    expect(within(p).queryByRole("button", { name: /Gravar|Confirmar aplicação/ })).not.toBeInTheDocument();
  });
  it("o aviso leva à conferência a partir de outra visão e só some quando a dose tem resposta nova", async () => {
    const u = user();
    const s = session();
    const at = "2026-12-23T12:00:00.000Z";
    sessionStorage.setItem(
      `vaccination-room-pending.${s.tenant.id}.${s.user.id}`,
      JSON.stringify([{ entitlementId: CENTER.joseNow, unitId: HERE.id, at }]),
    );
    open("/aplicacoes?aba=historico", s);
    await u.click(await screen.findByRole("button", { name: "Conferir a gravação" }));
    await u.click(await screen.findByRole("button", { name: "Abrir a conferência" }));
    const p = await screen.findByRole("dialog");
    expect(new URLSearchParams(window.location.search).get("aba")).toBe("sala");
    await u.click((await within(p).findAllByRole("button", { name: "Fechar" }))[0]!);
    expect(await screen.findByRole("list", { name: "Gravações sem resposta" })).toBeVisible();
  });
});

describe("a Visão geral da gestão", () => {
  it("cada número abre a lista com o mesmo total, na mesma unidade", async () => {
    const u = user();
    open("/aplicacoes?aba=visao");
    const now = within(await screen.findByRole("region", { name: "Agora" }));
    const tile = now.getByRole("button", { name: /Vendidas em aberto/ });
    const total = /Vendidas em aberto(\d+)/.exec(tile.textContent!)![1]!;
    expect(now.getByRole("link", { name: /DATASUS/ })).toHaveTextContent("Envio desligado");
    await u.click(tile);
    expect(await screen.findByRole("table", { name: "Fila de doses" })).toBeVisible();
    expect(
      within(screen.getByRole("group", { name: "Situação" })).getByRole("button", { name: /Todas em aberto/ }),
    ).toHaveTextContent(total);
  });
  it("diz quando o filtro em uso não muda o número, e não mostra zero sem acesso", async () => {
    spy.over.overview = async (next) => {
      const d = (await next()) as C.VaccinationOverview;
      const units = d.units.map((v) => ({ ...v, paidNotApplied: null }));
      return { ...d, units, total: { ...d.total, paidNotApplied: null, revenue: null } };
    };
    open(`/aplicacoes?aba=visao&profissional=${CENTER.colleague}`);
    const now = within(await screen.findByRole("region", { name: "Agora" }));
    expect(now.getByText("Aguardando agora").closest(":is(button,div)")).toHaveTextContent(
      "Não muda com o filtro de profissional",
    );
    expect(now.getByText("Pagas sem aplicação").parentElement).toHaveTextContent("Sem acesso");
    // Com acesso a parte das unidades, o total não aparece como se fosse de todas.
    const revenue = within(screen.getByRole("region", { name: "No período" })).getByText(/Faturamento/).parentElement;
    expect(revenue).toHaveTextContent("Só por unidade");
    expect(revenue!.closest("button")).toBeNull();
  });
  it("se o que pede atenção não carrega, a tela diz, em vez de parecer que não há nada", async () => {
    spy.over.summary = () => Promise.reject(new ProblemError(problemFromCode("internal_error")));
    open("/aplicacoes?aba=visao");
    await screen.findByRole("region", { name: "Agora" });
    expect(await screen.findByRole("heading", { name: "Pede atenção" })).toBeVisible();
    expect(await screen.findByRole("alert")).toBeVisible();
  });
  it("quem não é da gestão vê a Visão geral do dia, sem faturamento", async () => {
    const s = session();
    open(
      "/aplicacoes?aba=visao",
      session("admin", { permissions: s.permissions.filter((p) => p !== "dashboard.management.read") }),
    );
    expect(await screen.findByText("Pede atenção")).toBeVisible();
    expect(screen.queryByText(/Faturamento/)).not.toBeInTheDocument();
  });
});
