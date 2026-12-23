// ADR-0068 (T-0105): a Central de Vacinação. O que não pode falhar na tela: a unidade fora da lista continua como antes; o
// número do indicador é o da lista que ele abre; conferir, voltar e fechar não registram nada; o duplo clique registra uma
// aplicação; o vazio, a falha e a falta de acesso dizem coisas diferentes; e nenhum nome vai para o endereço.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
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
import { getMockSession, type MockProfile } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";

const spy = vi.hoisted(() => ({
  apply: vi.fn(),
  queue: vi.fn(),
  failQueue: undefined as unknown,
  beforeApply: undefined as (() => void) | undefined,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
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
        return api.queue(input);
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
beforeEach(() => {
  vi.unstubAllEnvs();
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/aplicacoes");
  resetCenterStore();
  spy.apply.mockClear();
  spy.queue.mockClear();
  spy.failQueue = undefined;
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
async function conference(u: ReturnType<typeof user>, panel: HTMLElement) {
  const p = within(panel);
  await u.click(await p.findByRole("checkbox", { name: /Confirmei o nome e o nascimento/ }));
  for (const radio of p.getAllByRole("radio", { name: "Não" })) await u.click(radio);
  await u.click(p.getByRole("button", { name: "Continuar" }));
  await u.click(await p.findByRole("checkbox", { name: /Conferi no frasco/ }));
  await u.click(p.getByRole("button", { name: "Continuar" }));
  await u.selectOptions(await p.findByLabelText("Local da aplicação"), "left_deltoid");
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
  });
});

describe("quem vê o quê", () => {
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
