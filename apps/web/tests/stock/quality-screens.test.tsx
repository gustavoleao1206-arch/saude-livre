import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { createStockMock } from "@/mocks/supplies/stock";
import { getStockState } from "@/mocks/supplies/stock-state";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import * as stockData from "@/features/stock/data";
import { BlocksPage, RecallsPage } from "@/features/stock/operations";
import { BlockDetailPage } from "@/features/stock/quality/detail";
import { alertHref } from "@/features/stock/center/alert-href";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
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
async function confirm(label: string) {
  const d = within(screen.getByRole("dialog"));
  const c = d.getByLabelText("Conferi os dados e confirmo esta operação");
  if (!(c as HTMLInputElement).checked) await userEvent.click(c);
  await userEvent.click(d.getByRole("button", { name: label }));
}
async function block(doses = 5) {
  const api = createStockMock(admin());
  const lot = getStockState(admin()).lots[0]!;
  const b = await api.createBlock({
    unitId,
    lotId: lot.id,
    doses,
    origin: "quarantine",
    quarantineReason: "damage",
    reason: "Avaria na embalagem",
  });
  return { api, b };
}
async function openEvaluation(doses = 5) {
  const r = await block(doses);
  vi.spyOn(stockData, "createStockData").mockReturnValue(r.api);
  mount(<BlockDetailPage id={r.b.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Avaliar" }));
  return r;
}
function fillEvaluation(decision: string, doses = "1") {
  change("Decisão técnica", decision);
  change("Doses avaliadas", doses);
  change("Justificativa técnica", "Avaliação técnica documentada pelo responsável");
  change("Documento que sustenta a decisão", "Parecer técnico 42");
}
it("quarentena exige motivo, descrição de Outro e confirmação; lista não oferece saída simples", async () => {
  const lot = getStockState(admin()).lots[0]!;
  const api = createStockMock(admin()),
    create = vi.spyOn(api, "createBlock");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount(<BlocksPage />);
  await userEvent.click(screen.getByRole("button", { name: "Pôr em quarentena" }));
  await screen.findByLabelText("Lote");
  change("Lote", lot.id);
  change("Quantidade de doses", "3");
  await confirm("Pôr em quarentena");
  expect(await screen.findByText("Selecione o motivo")).toBeVisible();
  expect(create).not.toHaveBeenCalled();
  change("Motivo da quarentena", "other");
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pôr em quarentena" }));
  expect(await screen.findByText(/Descreva o outro motivo/)).toBeVisible();
  change("Descrição do outro motivo", "Embalagem com lacre danificado");
  change("Observação (opcional)", "Separado na unidade");
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pôr em quarentena" }));
  await screen.findByText("Quarentena registrada. Aguardando avaliação técnica.");
  // A lista recarrega depois da mensagem: espera o cartão novo (na CI, a recarga pode chegar depois).
  const card = (await screen.findByText("Outro motivo")).closest("article")!;
  expect(within(card).getByText("Aguardando avaliação técnica")).toBeVisible();
  expect(within(card).getByText("3 doses iniciais")).toBeVisible();
  expect(within(card).getByText(/agendamentos afetados/)).toBeVisible();
  expect(within(card).queryByRole("button", { name: /Liberar|Excluir|Descartar/ })).not.toBeInTheDocument();
  expect(within(card).getByRole("link", { name: "Avaliar" })).toHaveAttribute(
    "href",
    expect.stringContaining("/estoque/bloqueios/"),
  );
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      origin: "quarantine",
      quarantineReason: "other",
      reason: "Embalagem com lacre danificado — Separado na unidade",
    }),
  );
});
it("detalhe mostra nomes somente como recebidos, reserva atual, sem dose e histórico", async () => {
  const { api, b } = await block();
  const detail = await api.blockDetail(b.id);
  vi.spyOn(api, "blockDetail").mockResolvedValue({
    ...detail,
    equipmentName: "Câmara sintética",
    appointments: [
      {
        appointmentId: b.id,
        itemId: "a",
        startsAt: "2026-11-13T15:00:00Z",
        appointmentStatus: "scheduled",
        vaccineName: "Vacina sintética",
        patientName: "Pessoa sintética",
        nowReserved: { lotId: b.lot.id, lotNumber: "RESERVA-2" },
      },
      {
        appointmentId: b.id,
        itemId: "b",
        startsAt: "2026-11-13T16:00:00Z",
        appointmentStatus: "confirmed",
        vaccineName: "Vacina sintética",
        patientName: null,
        nowReserved: null,
      },
    ],
    evaluations: [
      {
        id: b.id,
        blockId: b.id,
        decision: "discard",
        doses: 1,
        justification: "Justificativa sintética",
        evidence: "Laudo 42",
        lossReason: "damage",
        lossRequestId: null,
        evaluated: b.created,
        attachments: [],
      },
    ],
  });
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount(<BlockDetailPage id={b.id} />);
  expect(await screen.findByText("Pessoa sintética")).toBeVisible();
  // O "—" fica escondido do leitor de tela, que lê o motivo (revisão do Claude: sem aria-label num span).
  expect(screen.getByText("sem permissão para ver o nome").parentElement).toHaveTextContent("—");
  expect(screen.getByText("Reservado no lote RESERVA-2")).toBeVisible();
  expect(screen.getByText("Sem dose reservada")).toBeVisible();
  expect(screen.getByText("Documento: Laudo 42")).toBeVisible();
  expect(screen.getByText("Justificativa: Justificativa sintética")).toBeVisible();
  expect(screen.getByText("Motivo da perda: Avaria")).toBeVisible();
});
it("avaliação inicia sem decisão e exige confirmação específica para liberar", async () => {
  const { api } = await openEvaluation();
  const save = vi.spyOn(api, "evaluateBlock");
  expect(screen.getByLabelText("Decisão técnica")).toHaveValue("");
  await confirm("Registrar avaliação");
  expect(await screen.findByText("Selecione a decisão")).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  fillEvaluation("release");
  await userEvent.click(screen.getByRole("button", { name: "Registrar avaliação" }));
  expect(await screen.findByText("Confirme sua decisão técnica antes de liberar")).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByLabelText(
      "A liberação é uma decisão técnica sua, registrada com a sua justificativa. O sistema não avalia a dose.",
    ),
  );
  await userEvent.click(screen.getByRole("button", { name: "Registrar avaliação" }));
  expect(await screen.findByText("Avaliação técnica registrada")).toBeVisible();
  expect(save).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ decision: "release", doses: 1 }));
});
it("descarte exige motivo e acima de dez doses anuncia pedido em Aprovações", async () => {
  const { api } = await openEvaluation(12);
  const save = vi.spyOn(api, "evaluateBlock");
  fillEvaluation("discard", "11");
  await confirm("Registrar avaliação");
  expect(await screen.findByText("Selecione o motivo da perda")).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  change("Motivo da perda", "damage");
  await userEvent.click(screen.getByRole("button", { name: "Registrar avaliação" }));
  expect(await screen.findByText(/A perda espera aprovação em Aprovações/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Ver Aprovações" })).toHaveAttribute("href", "/estoque/aprovacoes");
});
it.each(["stock.lot_expired", "stock.lot_recalled", "stock.insufficient_available", "access.forbidden"] as const)(
  "avaliação mantém formulário e explica %s",
  async (code) => {
    const { api } = await openEvaluation();
    vi.spyOn(api, "evaluateBlock").mockRejectedValue(new ProblemError(problemFromCode(code)));
    fillEvaluation("release");
    await userEvent.click(screen.getByLabelText(/^A liberação é uma decisão técnica sua/));
    await confirm("Registrar avaliação");
    expect((await screen.findAllByText(C.problemCodeInfo(code).message)).length).toBeGreaterThan(0);
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.queryByText("Avaliação técnica registrada")).not.toBeInTheDocument();
  },
);
it("erros por campo da API e doses acima das restantes são apresentados", async () => {
  const { api } = await openEvaluation();
  const save = vi
    .spyOn(api, "evaluateBlock")
    .mockRejectedValue(
      new ProblemError(
        problemFromCode("validation_failed", { errors: [{ path: "evidence", message: "Documento não identificado" }] }),
      ),
    );
  fillEvaluation("discard", "6");
  change("Motivo da perda", "damage");
  await confirm("Registrar avaliação");
  expect(await screen.findByText("Informe até 5 doses")).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  change("Doses avaliadas", "1");
  await userEvent.click(screen.getByRole("button", { name: "Registrar avaliação" }));
  expect(await screen.findByText("Documento não identificado")).toBeVisible();
  await waitFor(() => expect(screen.getByLabelText("Documento que sustenta a decisão")).toHaveFocus());
});
it("perfil sem stock.quality.release não vê Avaliar, mas pode pôr em quarentena com stock.block", async () => {
  const { b } = await block();
  const session = admin();
  session.permissions = session.permissions.filter((p) => p !== "stock.quality.release");
  const view = mount(<BlockDetailPage id={b.id} />, session);
  await screen.findByText("Aguardando avaliação técnica");
  expect(screen.queryByRole("button", { name: "Avaliar" })).not.toBeInTheDocument();
  view.unmount();
  mount(<BlocksPage />, session);
  expect(screen.getByRole("button", { name: "Pôr em quarentena" })).toBeVisible();
  expect((await screen.findAllByText("Aguardando avaliação técnica")).length).toBeGreaterThan(0);
  expect(screen.queryByRole("link", { name: "Avaliar" })).not.toBeInTheDocument();
});
it("alerta stock_block abre o detalhe e recolhimentos oferecem Relatório", async () => {
  expect(alertHref({ entityType: "stock_block", entityId: "id-bloqueio" } as C.StockAlert)).toBe(
    "/estoque/bloqueios/id-bloqueio",
  );
  mount(<RecallsPage />);
  const links = await screen.findAllByRole("link", { name: "Relatório" });
  expect(links[0]).toHaveAttribute("href", expect.stringMatching(/^\/estoque\/recolhimentos\/.*\/relatorio$/));
});
it("falha de carregamento oferece nova tentativa", async () => {
  const { api, b } = await block();
  vi.spyOn(api, "blockDetail").mockRejectedValueOnce(new Error("Falha sintética"));
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount(<BlockDetailPage id={b.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Tentar novamente" }));
  expect(await screen.findByText("Aguardando avaliação técnica")).toBeVisible();
});
