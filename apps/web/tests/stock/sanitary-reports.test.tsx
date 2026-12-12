import { StrictMode, type ReactNode } from "react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as facade from "@/features/stock/data";
import { SessionProvider } from "@/lib/session/session-provider";
import { createStockMock } from "@/mocks/supplies/stock";
import { getStockState } from "@/mocks/supplies/stock-state";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { StockLotTracePage, StockRecallReportPage } from "@/features/stock/sanitary/reports";
import { installBrowserMocks } from "../browser-mocks";
import { admin, receipt } from "./fixtures";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-12-11T15:00:00Z";
});
function mount(ui: ReactNode, api = createStockMock(admin())) {
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  return render(
    <StrictMode>
      <SessionProvider session={admin()}>{ui}</SessionProvider>
    </StrictMode>,
  );
}
const person = {
  patientId: "90000000-0000-4000-8000-000000000001",
  patientName: "Pessoa inteiramente sintética",
  appliedAt: "2026-12-10T02:00:00Z",
  unitName: admin().units[0]!.name,
  professionalName: "Profissional sintético",
};
it("rastreia seções, números, recebimento, avaliações e imprime a mesma consulta auditada", async () => {
  const api = createStockMock(admin());
  const receiptResult = await api.createReceipt(receipt());
  const lotId = receiptResult.items[0]!.lots[0]!.lot.id;
  const trace = await api.lotTrace(lotId);
  trace.blocks = [
    {
      id: "b",
      unitName: person.unitName,
      origin: "quarantine",
      quarantineReason: "damage",
      reason: "Embalagem avariada",
      dosesInitial: 2,
      dosesRemaining: 1,
      createdAt: person.appliedAt,
      endedAt: null,
      evaluations: [{ decision: "release", doses: 1, at: person.appliedAt }],
    },
  ];
  trace.transfers = [
    {
      transferId: "t",
      fromUnitName: person.unitName,
      toUnitName: "Outra unidade sintética",
      doses: 2,
      status: "received",
      sentAt: person.appliedAt,
      receivedAt: person.appliedAt,
    },
  ];
  const spy = vi.spyOn(api, "lotTrace").mockResolvedValue(trace);
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  mount(<StockLotTracePage lotId={lotId} />, api);
  for (const title of [
    "Recebimentos",
    "Posição por unidade",
    "Transferências",
    "Bloqueios e avaliações",
    "Recolhimentos",
    "Descartes",
    "Aplicações por unidade",
    "Pessoas vacinadas",
  ])
    expect(await screen.findByRole("heading", { name: title })).toBeVisible();
  expect(screen.getByText("Embalagem avariada")).toBeVisible();
  expect(screen.getByRole("cell", { name: "Liberar para uso" })).toBeVisible();
  expect(screen.queryByRole("table", { name: "Pessoas vacinadas" })).not.toBeInTheDocument();
  expect(screen.getByText("Esta consulta fica registrada na auditoria.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Imprimir" }));
  expect(print).toHaveBeenCalledOnce();
  expect(spy).toHaveBeenCalledTimes(1);
  expect(document.querySelector(".report-print")).toHaveTextContent("Gerado em");
});
it("rastreio só mostra as pessoas entregues, com restrição e limite, e datas da unidade", async () => {
  const api = createStockMock(admin());
  const lotId = getStockState(admin()).lots.find((l) => l.lotNumber === "DEMO-6")!.id;
  const trace = await api.lotTrace(lotId);
  vi.spyOn(api, "lotTrace").mockResolvedValue({
    ...trace,
    people: [{ ...person, applicationId: "aplicacao-sintetica" }],
    peopleRestricted: true,
    peopleTruncated: true,
  });
  mount(<StockLotTracePage lotId={lotId} />, api);
  const table = await screen.findByRole("table", { name: "Pessoas vacinadas" });
  expect(within(table).getByText(person.patientName)).toBeVisible();
  expect(table).toHaveTextContent("09/12/2026");
  expect(screen.getByText("Há aplicações em unidades em que você não vê os pacientes")).toBeVisible();
  expect(screen.getByText("Mostrando as primeiras 2.000")).toBeVisible();
  expect(window.location.href).not.toContain(person.patientName);
});
it("relatório do recolhimento tem impacto, telefone como recebido, restrição, limite e nenhum envio", async () => {
  const api = createStockMock(admin());
  const recall = getStockState(admin()).recalls[0]!;
  const report = await api.recallReport(recall.id);
  vi.spyOn(api, "recallReport").mockResolvedValue({
    ...report,
    people: [{ ...person, phone: "(**) *****-1234" }],
    peopleRestricted: true,
    peopleTruncated: true,
  });
  mount(<StockRecallReportPage recallId={recall.id} />, api);
  const table = await screen.findByRole("table", { name: "Pessoas vacinadas" });
  expect(table).toHaveTextContent("(**) *****-1234");
  expect(screen.getByRole("table", { name: "Impacto por unidade" })).toHaveTextContent("Agendamentos sem dose");
  expect(screen.getByText("Há aplicações em unidades em que você não vê os pacientes")).toBeVisible();
  expect(screen.getByText("Mostrando as primeiras 2.000")).toBeVisible();
  expect(screen.getByText("O aviso aos pacientes é feito pela equipe. O sistema não envia mensagens.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /enviar|mensagem|avisar/i })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Rastrear lote 1" })).toHaveAttribute(
    "href",
    `/estoque/lotes/${report.units[0]!.lotIds[0]}/rastreio`,
  );
});
it("relatório sem pessoas não cria tabela e permite repetir consulta com erro", async () => {
  const api = createStockMock(admin());
  const recall = getStockState(admin()).recalls[0]!;
  const spy = vi.spyOn(api, "recallReport").mockRejectedValueOnce(new Error("indisponível"));
  mount(<StockRecallReportPage recallId={recall.id} />, api);
  await userEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
  expect(await screen.findByRole("heading", { name: "Impacto por unidade" })).toBeVisible();
  expect(screen.queryByRole("table", { name: "Pessoas vacinadas" })).not.toBeInTheDocument();
  expect(spy).toHaveBeenCalledTimes(2);
});
