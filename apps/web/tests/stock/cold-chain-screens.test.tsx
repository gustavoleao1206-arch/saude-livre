import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { createStockMock } from "@/mocks/supplies/stock";
import { createColdChainMock } from "@/mocks/supplies/cold-chain";
import { getStockState } from "@/mocks/supplies/stock-state";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import * as stockData from "@/features/stock/data";
import * as coldData from "@/features/stock/cold-chain-data";
import { ColdChainPage, ReadingsPage } from "@/features/stock/cold-chain";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId } from "./fixtures";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
async function confirm(label = "Confirmar") {
  const d = within(screen.getByRole("dialog"));
  const c = d.getByLabelText("Conferi os dados e confirmo esta operação");
  if (!(c as HTMLInputElement).checked) await userEvent.click(c);
  await userEvent.click(d.getByRole("button", { name: label }));
}
it("cria e edita cadastro complementar, convertendo opcionais vazios em null", async () => {
  const api = createColdChainMock(admin()),
    save = vi.spyOn(api, "createEquipment"),
    update = vi.spyOn(api, "updateEquipment");
  vi.spyOn(coldData, "createColdChainData").mockReturnValue(api);
  const view = mount(<ColdChainPage />);
  await userEvent.click(screen.getByRole("button", { name: "Novo equipamento" }));
  change("Nome do equipamento", "Câmara sintética nova");
  change("Fabricante", "Fabricante sintético");
  change("Modelo", "Modelo X");
  change("Número de série", "SERIE-42");
  change("Capacidade (litros)", "280,5");
  change("Localização", "Sala de vacinas");
  change("Data de instalação", "2026-01-02");
  change("Responsável técnico", "Responsável sintético");
  change("Energia de reserva", "ups");
  change("Plano de contingência", "Transferência para equipamento de reserva");
  await confirm();
  await screen.findByText("Equipamento salvo");
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      manufacturer: "Fabricante sintético",
      capacityLiters: "280.5",
      backupPower: "ups",
      installedOn: "2026-01-02",
    }),
  );
  const eq = (await api.equipments({ unitId })).items.find((e) => e.name === "Câmara sintética nova")!;
  view.unmount();
  mount(<ReadingsPage id={eq.id} />);
  expect(await screen.findByText("Registro manual — sem medição")).toBeVisible();
  expect(screen.getByText("SERIE-42")).toBeVisible();
  expect(screen.getByText("280,5")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Alterar" }));
  change("Fabricante", "");
  change("Data de instalação", "");
  change("Energia de reserva", "");
  await confirm();
  await screen.findByText("Equipamento salvo");
  expect(update).toHaveBeenCalledWith(
    eq.id,
    expect.objectContaining({ manufacturer: null, installedOn: null, backupPower: null }),
  );
});
it("registro manual com última medição, próximas datas vencidas, gráfico e tabela equivalente", async () => {
  const api = createColdChainMock(admin()),
    eq = getStockState(admin()).equipments[0]!;
  await api.recordEvent(eq.id, {
    kind: "maintenance",
    startedAt: "2026-11-12T10:00:00Z",
    description: "Manutenção sintética",
    nextDueOn: "2026-11-12",
  });
  await api.recordEvent(eq.id, {
    kind: "calibration",
    startedAt: "2026-11-12T10:00:00Z",
    description: "Calibração sintética",
    nextDueOn: "2026-11-12",
  });
  mount(<ReadingsPage id={eq.id} />);
  expect(await screen.findByText(/^Registro manual — última medição em/)).toBeVisible();
  expect(screen.queryByText(/tempo real|ao vivo/i)).not.toBeInTheDocument();
  expect(screen.getAllByText("Vencida")).toHaveLength(2);
  const table = await screen.findByRole("table", { name: "Temperaturas do período — tabela equivalente ao gráfico" });
  expect(table.parentElement).toHaveAttribute("tabindex", "0");
  expect(within(table).getByRole("columnheader", { name: "Atual (°C)" })).toBeVisible();
  expect(screen.getByLabelText("Gráfico das temperaturas; valores na tabela abaixo")).toBeInTheDocument();
});
it.each(["2026-10-01T10:00", "2026-11-14T10:00"])("ocorrência rejeita início fora da janela: %s", async (at) => {
  const eq = getStockState(admin()).equipments[0]!;
  const before = getStockState(admin()).equipmentEvents.length;
  mount(<ReadingsPage id={eq.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Registrar ocorrência" }));
  change("Tipo", "power_failure");
  change("Início", at);
  change("Descrição", "Falha de energia sintética");
  expect(screen.getByText(/Até 30 dias antes/)).toBeVisible();
  expect(screen.getByText(/A ocorrência não se apaga/)).toBeVisible();
  expect(screen.queryByLabelText("Próxima data")).not.toBeInTheDocument();
  await confirm("Registrar ocorrência");
  expect((await screen.findAllByText(C.problemCodeInfo("stock.event_out_of_window").message)).length).toBeGreaterThan(
    0,
  );
  expect(getStockState(admin()).equipmentEvents).toHaveLength(before);
});
it("ocorrência mostra próxima data só nos tipos previstos e conserva referência", async () => {
  const api = createColdChainMock(admin()),
    save = vi.spyOn(api, "recordEvent");
  vi.spyOn(coldData, "createColdChainData").mockReturnValue(api);
  const eq = getStockState(admin()).equipments[0]!;
  mount(<ReadingsPage id={eq.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Registrar ocorrência" }));
  for (const kind of C.COLD_EQUIPMENT_EVENT_KINDS) {
    change("Tipo", kind);
    if (C.COLD_EQUIPMENT_EVENT_KINDS_WITH_DUE.includes(kind))
      expect(screen.getByLabelText("Próxima data")).toBeVisible();
    else expect(screen.queryByLabelText("Próxima data")).not.toBeInTheDocument();
  }
  change("Tipo", "maintenance");
  change("Próxima data", "2027-01-02");
  change("Tipo", "power_failure");
  change("Início", "2026-11-12T10:00");
  change("Fim (opcional)", "2026-11-12T11:00");
  change("Descrição", "Falha de energia documentada");
  change("Referência (certificado ou ordem de serviço)", "OS-42");
  await confirm("Registrar ocorrência");
  await screen.findByText("Ocorrência registrada");
  expect(save).toHaveBeenCalledWith(
    eq.id,
    expect.objectContaining({
      kind: "power_failure",
      nextDueOn: null,
      startedAt: "2026-11-12T13:00:00.000Z",
      reference: "OS-42",
    }),
  );
  // A lista recarrega depois do aviso; na CI, a ocorrência nova chega um pouco depois.
  expect(await screen.findByText("Referência: OS-42")).toBeVisible();
});
it("ocorrências paginam por cursor e filtram por tipo", async () => {
  const api = createColdChainMock(admin()),
    eq = getStockState(admin()).equipments[0]!;
  const event = await api.recordEvent(eq.id, {
    kind: "maintenance",
    startedAt: "2026-11-12T10:00:00Z",
    description: "Primeira ocorrência",
  });
  const events = vi
    .spyOn(api, "events")
    .mockImplementation(async (_id, q) =>
      q.kind
        ? { items: [], nextCursor: null }
        : q.cursor
          ? { items: [{ ...event, id: "pagina2", description: "Segunda ocorrência" }], nextCursor: null }
          : { items: [event], nextCursor: "cursor-2" },
    );
  vi.spyOn(coldData, "createColdChainData").mockReturnValue(api);
  mount(<ReadingsPage id={eq.id} />);
  const section = (await screen.findByRole("heading", { name: "Ocorrências do equipamento" })).closest("section")!;
  await userEvent.click(await within(section).findByRole("button", { name: "Carregar mais" }));
  expect(await screen.findByText("Segunda ocorrência")).toBeVisible();
  expect(events).toHaveBeenCalledWith(eq.id, { cursor: "cursor-2", kind: undefined });
  change("Tipo de ocorrência", "calibration");
  await waitFor(() => expect(events).toHaveBeenLastCalledWith(eq.id, { cursor: undefined, kind: "calibration" }));
  expect(screen.queryByText("Primeira ocorrência")).not.toBeInTheDocument();
});
it("guarda lote da unidade e mostra saldos e origem do vínculo", async () => {
  const api = createStockMock(admin()),
    save = vi.spyOn(api, "setLotLocation");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  const db = getStockState(admin()),
    eq = db.equipments[1]!,
    lot = db.lots[0]!;
  mount(<ReadingsPage id={eq.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Guardar lote neste equipamento" }));
  await screen.findByLabelText("Lote com saldo na unidade");
  change("Lote com saldo na unidade", lot.id);
  await confirm("Guardar lote");
  expect(await screen.findByText("Localização do lote registrada")).toBeVisible();
  expect(save).toHaveBeenCalledWith({ unitId, lotId: lot.id, equipmentId: eq.id });
  const table = screen.getByRole("table", { name: "Lotes guardados no equipamento" });
  expect(await within(table).findByText("Informado pela equipe")).toBeVisible();
  expect(within(table).getByRole("columnheader", { name: "Bloqueado" })).toBeVisible();
});
it("leitura fora da faixa oferece apenas lotes do equipamento, marcados, e só bloqueia após confirmação", async () => {
  const session = admin();
  session.permissions = session.permissions.filter((p) => p !== "stock.quality.release");
  const api = createStockMock(session),
    save = vi.spyOn(api, "createBlock");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  const db = getStockState(admin()),
    eq = db.equipments[1]!,
    lot = db.lots[0]!;
  await api.setLotLocation({ unitId, lotId: lot.id, equipmentId: eq.id });
  mount(<ReadingsPage id={eq.id} />, session);
  await userEvent.click(await screen.findByRole("button", { name: "Registrar leitura" }));
  change("Temperatura atual (°C)", "9");
  change("Horário da medição", "2026-11-13T11:00");
  await confirm();
  await screen.findByText("Leitura registrada fora da faixa");
  expect(save).not.toHaveBeenCalled();
  await userEvent.click(screen.getAllByRole("button", { name: "Pôr em quarentena os lotes deste equipamento" })[0]!);
  const group = await screen.findByRole("group", { name: "Lotes para bloqueio" });
  expect(within(group).getAllByRole("checkbox")).toHaveLength(1);
  expect(within(group).getByRole("checkbox")).toBeChecked();
  expect(screen.getByLabelText(`Doses do lote ${lot.lotNumber}`)).toHaveValue(100);
  await userEvent.click(screen.getByRole("button", { name: "Confirmar quarentena" }));
  expect(await screen.findByText("Confirme os dados antes de continuar")).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  change(`Doses do lote ${lot.lotNumber}`, "4");
  await confirm("Confirmar quarentena");
  await screen.findByText(/lote posto em quarentena/);
  expect(save).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      unitId,
      lotId: lot.id,
      doses: 4,
      origin: "temperature_excursion",
      equipmentId: eq.id,
      readingId: expect.any(String),
    }),
  );
});
it("sem permissões de escrita não mostra ocorrências, localização ou quarentena", async () => {
  const session = admin();
  session.permissions = ["stock.read"];
  const eq = getStockState(admin()).equipments[0]!;
  mount(<ReadingsPage id={eq.id} />, session);
  await screen.findByText(/^Registro manual —/);
  expect(
    screen.queryByRole("button", { name: /Registrar ocorrência|Guardar lote|Pôr em quarentena|Registrar leitura/ }),
  ).not.toBeInTheDocument();
});

it("sucesso parcial não repete lotes já bloqueados e exige nova confirmação", async () => {
  const api = createStockMock(admin()),
    cold = createColdChainMock(admin());
  const eq = getStockState(admin()).equipments[1]!;
  const balances = (await api.balances({ unitId })).items
    .filter((b) => b.available > 0 && !b.recallActive && b.lot.expiresOn > "2026-11-13")
    .slice(0, 2);
  expect(balances).toHaveLength(2);
  for (const b of balances) await api.setLotLocation({ unitId, lotId: b.lot.id, equipmentId: eq.id });
  await cold.recordReading(eq.id, { currentC: 9, measuredAt: "2026-11-13T14:00:00Z" });
  const original = api.createBlock.bind(api);
  const save = vi
    .spyOn(api, "createBlock")
    .mockImplementationOnce(original)
    .mockRejectedValueOnce(new Error("Falha sintética"));
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount(<ReadingsPage id={eq.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Pôr em quarentena os lotes deste equipamento" }));
  const group = await screen.findByRole("group", { name: "Lotes para bloqueio" });
  expect(within(group).getAllByRole("checkbox")).toHaveLength(2);
  await confirm("Confirmar quarentena");
  expect(await screen.findByText(/1 lote bloqueado antes da interrupção/)).toBeVisible();
  const remaining = await screen.findByRole("group", { name: "Lotes para bloqueio" });
  expect(within(remaining).getAllByRole("checkbox")).toHaveLength(1);
  expect(screen.getByLabelText("Conferi os dados e confirmo esta operação")).not.toBeChecked();
  await confirm("Confirmar quarentena");
  expect(await screen.findByText("2 lotes postos em quarentena. Aguardando avaliação técnica.")).toBeVisible();
  expect(save).toHaveBeenCalledTimes(3);
  expect(save.mock.calls[2]![0].lotId).not.toBe(save.mock.calls[0]![0].lotId);
});
