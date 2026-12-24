// T-0113: as Doses pendentes na Central nova. É a mesma consulta da lista anterior com outro desenho. O que não pode falhar: a
// unidade fora da lista continua com a tela de antes; cada número abre a lista com o mesmo total; os endereços antigos valem;
// não haver dose, o filtro não achar e a falha são respostas diferentes; e cada perfil só recebe o que já podia fazer.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { VaccinationCenterEntry } from "@/features/applications/center/center";
import type { VaccinationCenterData } from "@/features/applications/center/data";
import { CenterUnitsProvider } from "@/features/applications/center/rollout";
import { RoomUnitsProvider } from "@/features/applications/room/rollout";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { SessionProvider } from "@/lib/session/session-provider";
import { createVaccinationCenterMock, resetCenterStore } from "@/mocks/vaccination-center/data";
import { CENTER, centerId, HERE, plusDays, SISTER } from "@/mocks/vaccination-center/store";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";

type Queue = VaccinationCenterData["queue"];
const spy = vi.hoisted(() => ({
  queue: vi.fn(),
  /** Troca o que a consulta faz neste teste. */
  over: undefined as ((next: () => Promise<unknown>) => Promise<unknown>) | undefined,
}));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/aplicacoes",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/applications/center/data", () => ({
  createVaccinationCenterData: (session: C.SessionContext): VaccinationCenterData => {
    const api = createVaccinationCenterMock(session);
    const queue: Queue = async (...args) => {
      spy.queue(...args);
      return (await (spy.over ? spy.over(() => api.queue(...args)) : api.queue(...args))) as Awaited<ReturnType<Queue>>;
    };
    return { ...api, queue };
  },
}));

beforeAll(installBrowserMocks);
let network = 0;
beforeEach(async () => {
  await new Promise((done) => setTimeout(done, 10));
  sessionStorage.clear();
  localStorage.clear();
  resetCenterStore();
  spy.queue.mockClear();
  spy.over = undefined;
  network++;
});
const session = (profile: MockProfile = "admin", more: Partial<C.SessionContext> = {}): C.SessionContext => {
  const s = getMockSession(profile);
  return { ...s, tenant: { ...s.tenant, id: centerId(920_000 + network) }, ...more };
};
const PENDING = "/aplicacoes?aba=pendentes";
function open(address = PENDING, s: C.SessionContext = session(), room: readonly string[] = s.units.map((u) => u.id)) {
  window.history.replaceState(null, "", address);
  return render(
    <CenterUnitsProvider units={s.units.map((u) => u.id)}>
      <RoomUnitsProvider units={room}>
        <SessionProvider session={s}>
          <VaccinationCenterEntry />
        </SessionProvider>
      </RoomUnitsProvider>
    </CenterUnitsProvider>,
  );
}
const user = () => userEvent.setup({ delay: null });
const table = () => screen.findByRole("table", { name: "Fila de doses" });
/** As doses, sem os títulos dos grupos. */
const doses = async () =>
  within(await table())
    .getAllByRole("row")
    .filter((r) => within(r).queryAllByRole("cell").length > 0);
const groups = async () =>
  within(await table())
    .queryAllByRole("rowheader")
    .map((h) => h.textContent);
const day = (name: string) =>
  within(screen.getByRole("group", { name: "Período" })).getByRole("button", { name: new RegExp(name) });
const situation = (name: string) =>
  within(screen.getByRole("group", { name: "Situação" })).getByRole("button", { name: new RegExp(`^${name}`) });
const reserved = () => screen.getByRole("checkbox", { name: /Só com lote reservado/ });
const value = (el: HTMLElement) => Number(/\d+/.exec(el.textContent)![0]);
const param = (name: string) => new URLSearchParams(window.location.search).get(name);
/** Espera a primeira resposta. */
const ready = async () => waitFor(() => expect(day("Todas as datas")).toHaveTextContent(/^\d/));
/** A volta para a aba: o mesmo caminho da atualização automática, sem esperar o intervalo. */
const wake = () => act(() => void document.dispatchEvent(new Event("visibilitychange")));

describe("onde a tela nova vale", () => {
  it("fora da lista de unidades, a aba continua a de antes: mesmos botões, mesma frase e mesma tabela", async () => {
    open(PENDING, session(), [SISTER.id]);
    expect(await doses()).toHaveLength(6);
    expect(screen.getByText(/Agendadas mais pendentes dão/)).toBeVisible();
    expect(within(screen.getByRole("group", { name: "Período" })).getAllByRole("button")[0]).toHaveTextContent(/^Hoje/);
    expect(situation("Pendentes")).toHaveAttribute("aria-pressed", "true");
    expect(await groups()).toEqual([]);
    expect(screen.queryByRole("checkbox", { name: /Só com lote reservado/ })).not.toBeInTheDocument();
  });
  it("na unidade ligada, consulta o mesmo que a de antes; a volta à Central anterior continua no fim da página", async () => {
    const before = open(PENDING, session(), []);
    await doses();
    const asked = spy.queue.mock.calls[0];
    before.unmount();
    spy.queue.mockClear();
    const u = user();
    open();
    expect(await doses()).toHaveLength(6);
    expect(spy.queue.mock.calls[0]).toEqual(asked);
    await u.click(screen.getByRole("button", { name: "Usar a Central anterior" }));
    expect(await screen.findByText(/Agendadas mais pendentes dão/)).toBeVisible();
  });
});

describe("os recortes", () => {
  it("cada data abre a lista com o mesmo número, e as quatro partes somam o total", async () => {
    const u = user();
    resetCenterStore({ pending: 14 });
    open();
    await ready();
    const parts = ["Dias anteriores", "Hoje", "Próximos dias", "Sem data"];
    const total = value(day("Todas as datas"));
    expect(parts.reduce((sum, p) => sum + value(day(p)), 0)).toBe(total);
    expect(await doses()).toHaveLength(total);
    for (const [name, periodo] of [
      ["Dias anteriores", "previous"],
      ["Hoje", "today"],
      ["Próximos dias", "next"],
      ["Sem data", "undated"],
    ] as const) {
      const n = value(day(name));
      expect(n).toBeGreaterThan(0);
      await u.click(day(name));
      expect(day(name)).toHaveAttribute("aria-pressed", "true");
      expect(param("periodo")).toBe(periodo);
      await waitFor(async () => expect(await doses()).toHaveLength(n));
    }
  });
  it("sem horário mais agendadas dão todas em aberto; o lote reservado é um pedaço das agendadas", async () => {
    const u = user();
    open();
    await ready();
    expect(situation("Sem horário")).toHaveAttribute("aria-pressed", "true");
    expect(value(situation("Sem horário")) + value(situation("Agendadas"))).toBe(value(situation("Todas")));
    await u.click(reserved());
    expect(param("situacao")).toBe("reserved");
    expect(situation("Agendadas")).toHaveAttribute("aria-pressed", "true");
    await waitFor(async () => expect(await doses()).toHaveLength(1));
    expect((await doses())[0]).toHaveTextContent("Lote HEXA-A1 reservado");
    // Desmarcar volta às agendadas, e não à lista inicial.
    await u.click(reserved());
    expect(param("situacao")).toBe("scheduled");
    await waitFor(async () => expect(await doses()).toHaveLength(3));
    // O número grande diz o que está contando.
    expect(day("Todas as datas")).toHaveTextContent("doses agendadas");
  });
  it("o endereço salvo de antes abre o mesmo recorte", async () => {
    open(`${PENDING}&situacao=open&periodo=previous`);
    expect(await doses()).toHaveLength(1);
    expect(day("Dias anteriores")).toHaveAttribute("aria-pressed", "true");
    expect(situation("Todas")).toHaveAttribute("aria-pressed", "true");
    expect(spy.queue).toHaveBeenLastCalledWith(expect.objectContaining({ status: "open", period: "previous" }));
  });
  it("o intervalo de datas continua em Mais filtros e aparece como filtro aplicado", async () => {
    const u = user();
    const today = C.localDateTimeOf(new Date(), HERE.timezone).date;
    open(`${PENDING}&situacao=open&periodo=range&de=${plusDays(today, -30)}&ate=${plusDays(today, 1)}`);
    expect((await doses()).length).toBeGreaterThan(1);
    for (const b of within(screen.getByRole("group", { name: "Período" })).getAllByRole("button"))
      expect(b).toHaveAttribute("aria-pressed", "false");
    await u.click(screen.getByRole("button", { name: /^Remover.*De |^De .* a / }));
    await waitFor(() => expect(param("periodo")).toBeNull());
  });
});

describe("a lista", () => {
  it("agrupa por quando, na ordem da fila; num recorte de um dia só, sem título repetido", async () => {
    const u = user();
    resetCenterStore({ pending: 8 });
    open(`${PENDING}&situacao=open`);
    await doses();
    expect(await groups()).toEqual([
      expect.stringMatching(/^Aguardando agora/),
      expect.stringMatching(/^Dias anteriores/),
      "Hoje",
      "Próximos dias",
      expect.stringMatching(/^Sem data/),
    ]);
    await u.click(day("Sem data"));
    await waitFor(async () => expect(await groups()).toEqual([]));
  });
  it("cada dose mostra o próximo passo: conferir, agendar ou definir a data; o resto fica no menu", async () => {
    const u = user();
    open(`${PENDING}&situacao=open`);
    const row = async (text: RegExp) => (await doses()).find((r) => text.test(r.textContent))!;
    // Chegou, com horário e lote: é para conferir agora, e a venda não vem antes disso.
    const ana = within(await row(/Lote HEXA-A1 reservado/));
    expect(ana.getByRole("button", { name: /^Conferir dose: Hexavalente/ })).toHaveTextContent("Conferir dose");
    // Atrasada e sem horário.
    const late = within(await row(/Atrasada/));
    expect(late.getByText("há 10 dias")).toBeVisible();
    expect(late.getByRole("link", { name: /^Agendar: Herpes/ })).toHaveAttribute(
      "href",
      expect.stringContaining("/agendamentos/novo"),
    );
    expect(late.getByRole("link", { name: /^Maria Aparecida/ })).toHaveAttribute(
      "href",
      `/pacientes/${CENTER.longName}`,
    );
    await u.click(late.getByRole("button", { name: /^Mais: Herpes/ }));
    const menu = within(await screen.findByRole("menu"));
    expect(menu.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Conferir dose",
      "Rever a data do retorno",
      "Ver carteira",
      "Abrir o cadastro",
    ]);
    await u.keyboard("{Escape}");
    // O profissional ainda não definiu a data.
    expect(
      within(await row(/Data para o profissional definir/)).getByRole("button", { name: /^Definir data/ }),
    ).toBeVisible();
    // O pacote sem pagamento explica o que falta.
    expect(await row(/Pacote Exemplo sem pagamento/)).toHaveTextContent(C.VACCINATION_BLOCKS.package_unpaid.how);
  });
  it("a vacina abre a dose, sem nome no endereço", async () => {
    const u = user();
    open();
    await doses();
    await u.click(screen.getByRole("button", { name: /^Abrir a dose: Herpes-zóster de demonstração, Maria/ }));
    await waitFor(() => expect(param("entitlementId")).toBe(CENTER.late));
    expect(window.location.href).not.toMatch(/maria/i);
    expect(await screen.findByRole("dialog")).toBeVisible();
  });
  it("carrega o resto em páginas, sem repetir o título do grupo que continua", async () => {
    const u = user();
    resetCenterStore({ pending: 40 });
    open();
    expect(await doses()).toHaveLength(25);
    await u.click(screen.getByRole("button", { name: "Mostrar mais" }));
    await waitFor(async () => expect((await doses()).length).toBeGreaterThan(25));
    const titles = await groups();
    expect(new Set(titles).size).toBe(titles.length);
  });
  it("na consulta de todas as unidades, diz a unidade de cada dose e pede a troca antes de abrir", async () => {
    const u = user();
    open(`${PENDING}&escopo=rede&situacao=open`);
    const row = (await doses()).find((r) => r.textContent.includes(SISTER.name))!;
    await u.click(within(row).getByRole("button", { name: /^Abrir a dose/ }));
    expect(await screen.findByRole("dialog", { name: `Trocar para ${SISTER.name}?` })).toBeVisible();
    expect(param("entitlementId")).toBeNull();
  });
});

describe("sem doses na lista", () => {
  it("sem nenhuma dose vendida, diz isso, explica como uma dose entra na lista e leva a Vendas", async () => {
    resetCenterStore({ empty: true });
    open();
    expect(await screen.findByText("Nenhuma dose em aberto")).toBeVisible();
    expect(screen.getByRole("region", { name: "Como uma dose entra nesta lista" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Ir para Vendas" })).toHaveAttribute("href", "/vendas");
    expect(screen.queryByRole("button", { name: "Limpar filtros" })).not.toBeInTheDocument();
  });
  it("com tudo agendado, não parece que falta dose: mostra quantas têm horário e leva a elas", async () => {
    const u = user();
    resetCenterStore({ empty: true, many: 3 });
    open();
    expect(await screen.findByText("Tudo com horário marcado")).toBeVisible();
    await u.click(screen.getByRole("button", { name: "Ver as agendadas (3)" }));
    expect(await doses()).toHaveLength(3);
  });
  it("num recorte vazio, mostra onde há doses e quantas; nunca diz que não há nenhuma sem saber", async () => {
    const u = user();
    open(`${PENDING}&periodo=next`);
    expect(await screen.findByText("Nenhuma dose sem horário para os próximos dias")).toBeVisible();
    expect(screen.queryByText("Nenhuma dose em aberto")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ver as agendadas (1)" })).toBeVisible();
    await u.click(screen.getByRole("button", { name: "Ver todas as datas (6)" }));
    expect(await doses()).toHaveLength(6);
  });
  it("todas agendadas para outro dia não viram “nenhuma dose em aberto” no recorte de dias anteriores", async () => {
    resetCenterStore({ empty: true, many: 3 });
    open(`${PENDING}&periodo=previous`);
    expect(await screen.findByText("Nenhuma dose sem horário de dias anteriores")).toBeVisible();
    expect(screen.queryByText("Nenhuma dose em aberto")).not.toBeInTheDocument();
  });
  it("a busca que não acha dá outra saída, e limpar traz a lista de volta", async () => {
    const u = user();
    open();
    await doses();
    await u.type(screen.getByRole("searchbox", { name: "Buscar na fila" }), "Ninguem com este nome");
    expect(await screen.findByText(/Confira a escrita do nome/)).toBeVisible();
    expect(window.location.href).not.toMatch(/ninguem/i);
    await u.click(screen.getAllByRole("button", { name: "Limpar filtros" }).at(-1)!);
    expect(await doses()).toHaveLength(6);
  });
  it("a dose achada só em outra unidade é apontada, e não parece que a pessoa não tem nada", async () => {
    const u = user();
    open(`${PENDING}&periodo=today`);
    await doses();
    await u.type(screen.getByRole("searchbox", { name: "Buscar na fila" }), "Ana Exemplo");
    expect(await screen.findByText("Há doses desta busca em outra unidade, logo abaixo.")).toBeVisible();
    expect(screen.getByText("Também em outras unidades")).toBeVisible();
  });
});

describe("falhas e atualização", () => {
  const broken = () => Promise.reject(new ProblemError(problemFromCode("internal_error")));
  it("sem a primeira resposta, os números são traços e a lista não parece vazia", async () => {
    const u = user();
    spy.over = broken;
    open();
    const retry = await screen.findByRole("button", { name: "Recarregar" });
    expect(day("Todas as datas")).toHaveTextContent(/^–/);
    expect(day("Hoje")).toHaveTextContent("indisponível");
    expect(situation("Sem horário")).toHaveTextContent("–");
    expect(screen.queryByText(/Nenhuma dose/)).not.toBeInTheDocument();
    spy.over = undefined;
    await u.click(retry);
    expect(await doses()).toHaveLength(6);
  });
  it("se a atualização falha, a lista e os números ficam, com a hora deles e o aviso", async () => {
    open();
    await doses();
    spy.over = broken;
    wake();
    expect(await screen.findByRole("alert")).toHaveTextContent(/O que está na tela é das \d/);
    expect(await doses()).toHaveLength(6);
    expect(day("Todas as datas")).toHaveTextContent(/^6/);
  });
  it("com o CPF na busca, a lista não se repete sozinha e diz por quê", async () => {
    const u = user();
    open();
    await doses();
    await u.type(screen.getByRole("searchbox", { name: "Buscar na fila" }), "529.982.247-25");
    expect(await screen.findByText(/a lista não se atualiza sozinha/)).toBeVisible();
    await waitFor(() =>
      expect(spy.queue).toHaveBeenLastCalledWith(expect.objectContaining({ search: "529.982.247-25" })),
    );
    await new Promise((done) => setTimeout(done, 50));
    const n = spy.queue.mock.calls.length;
    wake();
    await new Promise((done) => setTimeout(done, 50));
    expect(spy.queue).toHaveBeenCalledTimes(n);
    expect(window.location.href).not.toMatch(/529/);
  });
});

describe("quem vê o quê", () => {
  it("a recepção agenda e abre o cadastro, sem conferir dose", async () => {
    open(PENDING, session("recepcao"));
    await doses();
    expect(
      screen.queryByRole("button", { name: /^(Conferir dose|Abrir a dose|Definir data)/ }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /^Agendar: / }).length).toBeGreaterThan(0);
  });
  it("quem não vende não vê pagamento nem o caminho para Vendas", async () => {
    const s = session("admin", {
      permissions: ["applications.read", "applications.write"],
      networkPermissions: [],
      units: [HERE],
    });
    const view = open(PENDING, s);
    await doses();
    expect(screen.queryByText(/Paga\b/)).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /pagamento/ })).not.toBeInTheDocument();
    // Sem acesso ao cadastro nem à agenda, o nome é texto, e o próximo passo é a dose.
    expect(screen.queryByRole("link", { name: "Ana Exemplo" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Agendar/ })).not.toBeInTheDocument();
    view.unmount();
    resetCenterStore({ empty: true });
    open(PENDING, s);
    expect(await screen.findByText("Nenhuma dose em aberto")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Ir para Vendas" })).not.toBeInTheDocument();
  });
  it("sem permissão, diz que falta acesso e não consulta nada", async () => {
    open(PENDING, session("caixa"));
    expect(await screen.findByText("Você não tem acesso a esta área")).toBeVisible();
    expect(spy.queue).not.toHaveBeenCalled();
  });
});
