import { createRequire } from "node:module";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import * as facade from "@/features/fiscal/data";
import { FiscalDistributionPage } from "@/features/fiscal/distribution";
import { FiscalListPage } from "@/features/fiscal/list";
import { commerceMockControls } from "@/mocks/commerce/store";
import { createFiscalMock, getFiscalStore } from "@/mocks/fiscal/data";
import { runFiscalDistributionMock } from "@/mocks/fiscal/distribution";
import { installBrowserMocks } from "../browser-mocks";
import { admin, certificateInput, paidSale, setup } from "./fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/fiscal/emitidas-e-recebidas",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
  saveFiscalFile: vi.fn(),
}));

const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run(node: Element, options: unknown): Promise<{ violations: unknown[] }>;
};
const violations = async (node: Element) =>
  (await axe.run(node, { rules: { "color-contrast": { enabled: false } } })).violations;

// Meio do mês: as notas fictícias (de 1 a 4 dias atrás) caem todas no mês que a tela abre.
const TODAY = new Date("2026-12-18T15:00:00Z");
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"], now: TODAY });
  setup();
  commerceMockControls.now = TODAY.toISOString();
});
afterEach(() => vi.useRealTimers());

const store = () => getFiscalStore(admin());
const search = () => runFiscalDistributionMock(admin(), store());
const entityId = () => paidSale().legalEntityId;
const problem = (code: C.ProblemCode) => new ProblemError(problemFromCode(code));
const withNetwork = (...networkPermissions: C.PermissionCode[]): C.SessionContext => ({
  ...admin(),
  networkPermissions,
});

async function certified() {
  const api = createFiscalMock(admin());
  await api.uploadCertificate(entityId(), certificateInput);
  return api;
}
async function searched() {
  const api = await certified();
  await api.updateDistribution(entityId(), { enabled: true, version: 0 });
  search();
  return api;
}
/** A mesma fachada fictícia para a tela e para o teste observar. */
function spied(session = admin()) {
  const api = createFiscalMock(session);
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  return api;
}
function mount(session = admin()) {
  return render(
    <SessionProvider session={session}>
      <FiscalDistributionPage />
    </SessionProvider>,
  );
}
const syncRegion = async () => within(await screen.findByRole("region", { name: "Busca no Ambiente Nacional" }));
const notesRegion = async () => within(await screen.findByRole("region", { name: "Notas do CNPJ" }));
const choose = async () => {
  await syncRegion();
  fireEvent.change(screen.getByLabelText("CNPJ"), { target: { value: entityId() } });
  return syncRegion();
};

describe("acesso", () => {
  it("sem fiscal.read de rede, recusa a página e não oferece o atalho", async () => {
    const session = withNetwork();
    const view = mount(session);
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Notas do CNPJ" })).not.toBeInTheDocument();
    view.unmount();

    const unitOnly = render(
      <SessionProvider session={session}>
        <FiscalListPage />
      </SessionProvider>,
    );
    const navigation = () => within(screen.getByRole("navigation", { name: "Fiscal" }));
    expect(navigation().getByRole("link", { name: "Notas emitidas" })).toBeVisible();
    expect(navigation().queryByRole("link", { name: "Emitidas e recebidas" })).not.toBeInTheDocument();
    unitOnly.unmount();

    render(
      <SessionProvider session={admin()}>
        <FiscalListPage />
      </SessionProvider>,
    );
    expect(navigation().getByRole("link", { name: "Emitidas e recebidas" })).toHaveAttribute(
      "href",
      "/fiscal/emitidas-e-recebidas",
    );
  });

  it("só com a leitura, vê as notas e busca agora, sem o interruptor", async () => {
    await searched();
    mount(withNetwork("fiscal.read"));
    const region = await syncRegion();
    expect(region.getByText("Em dia")).toBeVisible();
    expect(region.getByRole("button", { name: "Buscar agora" })).toBeEnabled();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });
});

describe("ligar e desligar", () => {
  it("sem certificado, o interruptor fica desabilitado com o motivo e o atalho", async () => {
    mount();
    const region = await choose();
    const toggle = region.getByRole("switch", { name: "Buscar as notas deste CNPJ" });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAccessibleDescription(/Este CNPJ ainda não tem o certificado A1/);
    expect(region.getByRole("link", { name: "Enviar o certificado A1" })).toHaveAttribute(
      "href",
      "/fiscal/configuracao",
    );
    expect(region.getByText("Desligada")).toBeVisible();
    expect(screen.getByText("Ligue a busca para trazer as notas deste CNPJ.")).toBeVisible();
  });

  it("ligar pede confirmação, diz o que o sistema faz e muda a situação", async () => {
    await certified();
    const api = spied();
    const update = vi.spyOn(api, "updateDistribution");
    mount();
    const region = await choose();
    await userEvent.click(region.getByRole("switch"));
    const dialog = within(screen.getByRole("dialog", { name: "Ligar a busca das notas?" }));
    expect(dialog.getByText(/uma vez por hora/)).toBeVisible();
    expect(dialog.getByText(/Nada é emitido nem cancelado/)).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Voltar" }));
    expect(update).not.toHaveBeenCalled();

    await userEvent.click(region.getByRole("switch"));
    await userEvent.click(screen.getByRole("button", { name: "Ligar a busca" }));
    expect(update).toHaveBeenCalledExactlyOnceWith(entityId(), { enabled: true, version: 0 });
    expect(await region.findByText("Aguardando a primeira busca")).toBeVisible();
    expect(region.getByText("Busca ligada.")).toBeVisible();
    expect(region.getByRole("switch")).toBeChecked();
    expect(screen.getByText(/A primeira busca está em andamento/)).toBeVisible();
  });

  it("com o certificado vencido não liga, mas ainda desliga", async () => {
    await searched();
    store().certificates[entityId()]!.notAfter = "2026-12-01T12:00:00.000Z";
    mount();
    const region = await syncRegion();
    await userEvent.click(region.getByRole("switch"));
    expect(screen.getByText(/As notas já recebidas continuam aqui/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Desligar a busca" }));
    expect(await region.findByText("Desligada")).toBeVisible();
    expect(region.getByRole("switch")).toBeDisabled();
    expect(region.getByText(/venceu em 01\/12\/2026/)).toBeVisible();
    expect(region.queryByRole("button", { name: "Buscar agora" })).not.toBeInTheDocument();
    // As notas já buscadas continuam na tela.
    expect(await screen.findByRole("button", { name: "Abrir nota 880, Recebida" })).toBeVisible();
  });

  it("desligar não troca o CNPJ que está na tela", async () => {
    await searched();
    mount();
    const region = await syncRegion();
    expect(screen.getByLabelText("CNPJ")).toHaveValue(entityId());
    await userEvent.click(region.getByRole("switch"));
    await userEvent.click(screen.getByRole("button", { name: "Desligar a busca" }));
    await region.findByText("Busca desligada.");
    expect(screen.getByLabelText("CNPJ")).toHaveValue(entityId());
  });

  it("no conflito de versão, mostra a mensagem e recarrega a situação", async () => {
    await certified();
    const api = spied();
    vi.spyOn(api, "updateDistribution").mockRejectedValueOnce(problem("resource.version_conflict"));
    const load = vi.spyOn(api, "distribution");
    mount();
    const region = await choose();
    const before = load.mock.calls.length;
    await userEvent.click(region.getByRole("switch"));
    await userEvent.click(screen.getByRole("button", { name: "Ligar a busca" }));
    expect(await region.findByText(/alterado por outra pessoa/)).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(load.mock.calls.length).toBe(before + 1);
  });
});

describe("buscar agora", () => {
  it("relê a situação a cada 15 s até ficar em dia, atualiza a lista e para", async () => {
    await searched();
    const api = spied();
    const load = vi.spyOn(api, "distribution");
    const notes = vi.spyOn(api, "distributionNotes");
    const totals = vi.spyOn(api, "distributionSummary");
    mount();
    const region = await syncRegion();
    await screen.findByRole("button", { name: "Abrir nota 101, Emitida" });

    vi.useFakeTimers({ now: TODAY });
    const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    fireEvent.click(region.getByRole("button", { name: "Buscar agora" }));
    await tick(0);
    expect(region.getByText("Buscando notas")).toBeVisible();
    expect(region.getByText("Busca pedida.")).toBeVisible();
    expect(region.getByRole("button", { name: "Buscar agora" })).toBeDisabled();

    const reads = load.mock.calls.length;
    await tick(14_999);
    expect(load).toHaveBeenCalledTimes(reads);
    await tick(1);
    expect(load).toHaveBeenCalledTimes(reads + 1);

    // Com a aba do navegador escondida, não consulta.
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await tick(30_000);
    expect(load).toHaveBeenCalledTimes(reads + 1);
    visibility.mockRestore();

    const before = { notes: notes.mock.calls.length, totals: totals.mock.calls.length };
    commerceMockControls.now = new Date().toISOString();
    search();
    await tick(15_000);
    expect(region.getByText("Em dia")).toBeVisible();
    expect(notes).toHaveBeenCalledTimes(before.notes + 1);
    expect(totals).toHaveBeenCalledTimes(before.totals + 1);
    const settled = load.mock.calls.length;
    await tick(60_000);
    expect(load).toHaveBeenCalledTimes(settled);
  });

  it("acompanha o pedido que ainda espera completar um minuto da última busca", async () => {
    await searched();
    const api = spied();
    const current = (await api.distribution()).items;
    const later = (changes: Partial<C.FiscalDistributionSync>) => ({
      items: current.map((s) => (s.legalEntity.id === entityId() ? { ...s, ...changes } : s)),
    });
    // A API marca a busca para daqui a pouco, e a situação continua "Em dia".
    const load = vi.spyOn(api, "distribution").mockResolvedValue({ items: current });
    vi.spyOn(api, "requestDistribution").mockResolvedValue(current.find((s) => s.legalEntity.id === entityId())!);
    const notes = vi.spyOn(api, "distributionNotes");
    mount();
    const region = await syncRegion();
    await screen.findByRole("button", { name: "Abrir nota 101, Emitida" });

    vi.useFakeTimers({ now: TODAY });
    const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    fireEvent.click(region.getByRole("button", { name: "Buscar agora" }));
    await tick(0);
    expect(region.getByText("Em dia")).toBeVisible();
    expect(region.getByRole("button", { name: "Buscar agora" })).toBeDisabled();

    const before = notes.mock.calls.length;
    load.mockResolvedValue(later({ lastRunAt: "2026-12-18T15:01:00.000Z", upToDateAt: "2026-12-18T15:01:02.000Z" }));
    await tick(15_000);
    expect(notes).toHaveBeenCalledTimes(before + 1);
    expect(region.getByRole("button", { name: "Buscar agora" })).toBeEnabled();
    const settled = load.mock.calls.length;
    await tick(60_000);
    expect(load).toHaveBeenCalledTimes(settled);
  });

  it("solta o temporizador ao sair da página", async () => {
    const api = await certified();
    await api.updateDistribution(entityId(), { enabled: true, version: 0 });
    const screenApi = spied();
    const load = vi.spyOn(screenApi, "distribution");
    const view = mount();
    expect(await screen.findByText("Aguardando a primeira busca")).toBeVisible();
    view.unmount();
    const reads = load.mock.calls.length;
    vi.useFakeTimers({ now: TODAY });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(load).toHaveBeenCalledTimes(reads);
  });

  it("mostra o problema da busca com a orientação e o código", async () => {
    await searched();
    store().distribution.problems[entityId()] = {
      status: "blocked",
      code: "E9999",
      message: "O certificado A1 foi recusado. Envie outro certificado.",
    };
    mount();
    const region = await syncRegion();
    expect(region.getByText("Precisa de atenção")).toBeVisible();
    expect(region.getByRole("alert")).toHaveTextContent(
      "O certificado A1 foi recusado. Envie outro certificado. (E9999)",
    );
  });
});

describe("totais e lista", () => {
  it("abre no mês corrente, soma só as válidas e mostra as duas pontas", async () => {
    await searched();
    const api = spied();
    const notes = vi.spyOn(api, "distributionNotes");
    mount();
    const region = await notesRegion();
    expect(region.getByLabelText("Mês da emissão")).toHaveValue("2026-12");
    await region.findByText("2 notas · ISS R$ 54,40", { normalizer: (s) => s.replace(/\s/g, " ") });
    const total = (label: string) => region.getByText(label, { selector: "dt" }).parentElement!;
    expect(total("Emitidas")).toHaveTextContent(/R\$\s2\.720,00/);
    expect(total("Emitidas")).toHaveTextContent("1 cancelada, fora da soma");
    expect(total("Recebidas")).toHaveTextContent(/R\$\s1\.500,00/);
    expect(total("Recebidas")).toHaveTextContent("1 nota ·");
    expect(total("Recebidas")).not.toHaveTextContent("fora da soma");
    expect(notes).toHaveBeenLastCalledWith(
      expect.objectContaining({ legalEntityId: entityId(), from: "2026-12-01", to: "2026-12-31" }),
    );

    const table = within(await region.findByRole("table"));
    const row = (name: string) => table.getByRole("button", { name }).closest("tr")!;
    expect(row("Abrir nota 101, Emitida")).toHaveTextContent("•••.•••.•••-09");
    expect(row("Abrir nota 880, Recebida")).toHaveTextContent("11.444.777/0001-61");
    expect(row("Abrir nota 880, Recebida")).toHaveTextContent("(retido)");
    expect(row("Abrir nota 100, Emitida")).toHaveTextContent("Cancelada");
    expect(row("Abrir nota 100, Emitida").querySelector("s")).toHaveTextContent(/180,00/);
    expect(row("Abrir nota 101, Emitida").querySelector("s")).toBeNull();
  });

  it("filtra por tipo, situação, número e período, sem oferecer busca por nome", async () => {
    await searched();
    const api = spied();
    const notes = vi.spyOn(api, "distributionNotes");
    mount();
    const region = await notesRegion();
    await region.findByRole("button", { name: "Abrir nota 101, Emitida" });
    expect(region.queryByRole("textbox", { name: /nome|cliente/i })).not.toBeInTheDocument();

    fireEvent.change(region.getByLabelText("Tipo"), { target: { value: "received" } });
    await waitFor(() => expect(region.getAllByRole("button", { name: /^Abrir nota/ })).toHaveLength(1));
    fireEvent.change(region.getByLabelText("Tipo"), { target: { value: "" } });
    fireEvent.change(region.getByLabelText("Situação"), { target: { value: "cancelled" } });
    expect(await region.findByRole("button", { name: "Abrir nota 100, Emitida" })).toBeVisible();
    await waitFor(() => expect(region.getAllByRole("button", { name: /^Abrir nota/ })).toHaveLength(1));
    fireEvent.change(region.getByLabelText("Situação"), { target: { value: "" } });

    const before = notes.mock.calls.length;
    await userEvent.type(region.getByLabelText("Número da nota"), "8a80");
    expect(region.getByLabelText("Número da nota")).toHaveValue("880");
    await waitFor(() => expect(notes).toHaveBeenLastCalledWith(expect.objectContaining({ number: "880" })));
    // Uma consulta depois da pausa, não uma por tecla.
    expect(notes.mock.calls.length).toBe(before + 1);
    await userEvent.clear(region.getByLabelText("Número da nota"));

    fireEvent.change(region.getByLabelText("Mês da emissão"), { target: { value: "2026-11" } });
    expect(await region.findByText("Nenhuma nota neste período com estes filtros.")).toBeVisible();
    await userEvent.click(region.getByLabelText("Todo o período"));
    expect(region.getByLabelText("Mês da emissão")).toBeDisabled();
    expect(await region.findByRole("button", { name: "Abrir nota 99, Emitida" })).toBeVisible();
    const last = notes.mock.lastCall![0];
    expect(last.from).toBeUndefined();
    expect(last.to).toBeUndefined();
  });
});

describe("detalhe", () => {
  async function openNote(name: string) {
    await userEvent.click(await screen.findByRole("button", { name }));
    const dialog = screen.getByRole("dialog");
    await within(dialog).findByRole("region", { name: "Serviço" });
    return dialog;
  }

  it("omite a descrição da nota de pessoa e mostra a da empresa, com o CNPJ e a chave", async () => {
    await searched();
    mount();
    const person = within(await openNote("Abrir nota 101, Emitida"));
    expect(person.getByText(/pode trazer dado de saúde/)).toBeVisible();
    expect(person.queryByText("Serviço fictício de teste")).not.toBeInTheDocument();
    expect(person.queryByRole("region", { name: "Eventos" })).not.toBeInTheDocument();
    expect(person.queryByRole("button", { name: /PDF/ })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    const company = within(await openNote("Abrir nota 880, Recebida"));
    expect(company.getByText("Limpeza e conservação")).toBeVisible();
    expect(company.getByText("Fornecedor (prestador)")).toBeVisible();
    expect(company.getByText("07.10.01")).toBeVisible();
    expect(company.getByText("11.444.777/0001-61")).toBeVisible();
    const user = userEvent.setup();
    const key = store().distribution.notes.find((n) => n.number === "880")!.accessKey;
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await user.click(company.getByRole("button", { name: "Copiar chave" }));
    expect(write).toHaveBeenCalledExactlyOnceWith(key);
    expect(company.getByText("Chave copiada.")).toBeVisible();
  });

  it("mostra os eventos da cancelada e o link da nota da venda", async () => {
    await searched();
    const fiscalDocumentId = "00000000-0000-4000-8000-0000000000aa";
    Object.assign(
      store().distribution.notes.find((n) => n.number === "100")!,
      { fiscalDocumentId },
    );
    mount();
    const dialog = within(await openNote("Abrir nota 100, Emitida"));
    expect(dialog.getByText("Emitida · Cancelada")).toBeVisible();
    expect(within(dialog.getByRole("region", { name: "Eventos" })).getByText(/Cancelamento$/)).toBeVisible();
    expect(dialog.getByRole("link", { name: "Abrir a nota da venda" })).toHaveAttribute(
      "href",
      `/fiscal/${fiscalDocumentId}`,
    );
  });

  it("baixa o XML uma vez por pedido e mostra a recusa no diálogo", async () => {
    await searched();
    const api = spied();
    let finish!: (file: facade.FiscalFile) => void;
    const download = vi
      .spyOn(api, "downloadDistributionXml")
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockRejectedValueOnce(problem("resource.not_found"));
    mount();
    const dialog = within(await openNote("Abrir nota 101, Emitida"));
    const button = dialog.getByRole("button", { name: "Baixar XML" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(download).toHaveBeenCalledOnce();
    expect(dialog.getByRole("button", { name: "Baixando…" })).toBeDisabled();
    const file = { fileName: "NFSe-101.xml", blob: new Blob(["<NFSe/>"]) };
    await act(async () => finish(file));
    expect(facade.saveFiscalFile).toHaveBeenCalledExactlyOnceWith(file);

    await userEvent.click(dialog.getByRole("button", { name: "Baixar XML" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("resource.not_found").message);
    expect(facade.saveFiscalFile).toHaveBeenCalledOnce();
  });
});

it("axe na página, no diálogo da nota e na confirmação", async () => {
  await searched();
  const view = mount();
  await screen.findByRole("table");
  expect(await violations(view.container)).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: "Abrir nota 880, Recebida" }));
  await screen.findByRole("region", { name: "Serviço" });
  expect(await violations(screen.getByRole("dialog"))).toEqual([]);
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("switch"));
  expect(await violations(screen.getByRole("dialog"))).toEqual([]);
});
