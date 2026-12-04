import { selectRecordAction } from "../components/record-action-test-utils";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createColdChainMock } from "@/mocks/supplies/cold-chain";
import { createStockMock } from "@/mocks/supplies/stock";
import { getStockState, post } from "@/mocks/supplies/stock-state";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { ReadingsPage } from "@/features/stock/cold-chain";
import { OpeningPage, ApprovalsPage } from "@/features/stock/operations";
import { ReceiptFormPage } from "@/features/stock/receipt-form";
import { dateTime } from "@/features/stock/shared";
import { installBrowserMocks } from "../browser-mocks";
import { admin, manager, unitId, xml } from "./fixtures";
vi.mock("@/features/stock/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/stock/data")>()),
  createStockData: (...args: Parameters<typeof createStockMock>) => createStockMock(...args),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
  getStockState(admin());
});
function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
async function confirm(label = "Confirmar") {
  const scope = screen.queryByRole("dialog") ? within(screen.getByRole("dialog")) : screen;
  const user = userEvent.setup();
  await user.click(scope.getByLabelText("Conferi os dados e confirmo esta operação"));
  await user.click(scope.getByRole("button", { name: label }));
}
async function correction(session = getMockSession("aplicador")) {
  const cold = createColdChainMock(session),
    eq = (await cold.equipments({ unitId })).items[0]!;
  const fix = await cold.correctReading(eq.id, eq.lastReading!.id, {
    currentC: 5,
    minC: 3,
    maxC: 7,
    measuredAt: eq.lastReading!.measuredAt,
    reason: "Erro de digitação",
  });
  return { eq, fix };
}
it("Aplicador corrige pela tela e Gerente confirma pelo diálogo padrão; histórico recarrega", async () => {
  const eq = getStockState(admin()).equipments[0]!;
  const first = mount(<ReadingsPage id={eq.id} />, getMockSession("aplicador"));
  await selectRecordAction("Alterar", /^Ações: Leitura/);
  change("Temperatura atual (°C)", "5");
  change("Temperatura máxima (°C)", "7");
  change("Motivo da correção", "Erro de digitação");
  await confirm();
  expect(await screen.findByText("Aguardando confirmação de outra pessoa")).toBeVisible();
  expect(screen.getByText("A confirmação é de outra pessoa com permissão de liberar a qualidade")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Confirmar correção" })).not.toBeInTheDocument();
  first.unmount();
  mount(<ReadingsPage id={eq.id} />, manager());
  await userEvent.setup().click(await screen.findByRole("button", { name: "Confirmar correção" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("Motivo: Erro de digitação")).toBeVisible();
  await userEvent.setup().click(dialog.getByRole("button", { name: "Confirmar" }));
  expect(await dialog.findByText("Confirme os dados antes de continuar")).toBeVisible();
  expect(getStockState(admin()).readings.find((r) => r.correctsId)?.confirmed).toBeNull();
  await confirm();
  const result = (await screen.findByText("Correção confirmada")).closest('[role="status"]');
  await waitFor(() => expect(result).toHaveFocus());
  await waitFor(() => expect(screen.queryByText("Aguardando confirmação de outra pessoa")).not.toBeInTheDocument());
  const stamp = screen.getByText(/^Confirmada por/);
  expect(stamp).toHaveTextContent(manager().user.name);
  expect(stamp).toHaveTextContent(dateTime("2026-11-13T15:00:00Z", "America/Maceio"));
  expect(screen.queryByRole("button", { name: "Confirmar correção" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Leitura corrigida — ver correção" })).toBeVisible();
});
it.each(["gerente", "auditor"] as const)(
  "%s não vê confirmação para autoria própria ou falta de permissão",
  async (profile) => {
    const { eq } = await correction(manager());
    mount(<ReadingsPage id={eq.id} />, getMockSession(profile));
    await screen.findByText("Aguardando confirmação de outra pessoa");
    expect(screen.queryByRole("button", { name: "Confirmar correção" })).not.toBeInTheDocument();
    if (profile === "gerente")
      expect(screen.getByText("A confirmação é de outra pessoa com permissão de liberar a qualidade")).toBeVisible();
  },
);
it("permissão apenas na rede não oferece confirmação na unidade ativa", async () => {
  const { eq } = await correction();
  const s = admin();
  s.permissions = s.permissions.filter((p) => p !== "stock.quality.release");
  mount(<ReadingsPage id={eq.id} />, s);
  await screen.findByText("Aguardando confirmação de outra pessoa");
  expect(screen.queryByRole("button", { name: "Confirmar correção" })).not.toBeInTheDocument();
});
it("confirmação já decidida mostra erro no diálogo", async () => {
  const { eq, fix } = await correction();
  mount(<ReadingsPage id={eq.id} />, manager());
  await userEvent.setup().click(await screen.findByRole("button", { name: "Confirmar correção" }));
  await createColdChainMock(admin()).confirmCorrection(eq.id, fix.id);
  await confirm();
  expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("stock.request_decided").message);
  expect(screen.queryByText("Correção confirmada")).not.toBeInTheDocument();
});
it("saldo inicial exibe aviso fixo e apresenta opening_closed pelo erro padrão do formulário", async () => {
  mount(<OpeningPage />);
  const message = C.problemCodeInfo("stock.opening_closed").message;
  expect(await screen.findByText(message)).toBeVisible();
  const product = getSuppliesStore(admin()).products[0]!;
  await screen.findByRole("option", { name: new RegExp(product.tradeName) });
  change("Apresentação", product.id);
  change("Lote", "NOVO");
  change("Validade (aaaa-mm-dd ou mês/ano)", "2028-12-31");
  change("Motivo", "Implantação");
  await confirm();
  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(screen.queryByText(/Saldo inicial enviado para aprovação/)).not.toBeInTheDocument();
});
it("aprovação apresenta opening_closed quando ocorreu movimento após o pedido", async () => {
  const s = { ...admin(), activeUnitId: admin().units[1]!.id };
  const db = getStockState(admin());
  const request = await createStockMock(s).requestOpening({
    unitId: s.activeUnitId,
    reason: "Implantação",
    lines: [{ productId: db.lots[0]!.product.id, lotNumber: "NOVO", expiresOn: "2028-12-31", doses: 12 }],
  });
  post(db, s, { unitId: s.activeUnitId, lot: db.lots[0]!, kind: "entry", onHandDelta: 1 });
  mount(<ApprovalsPage />, { ...s, user: manager().user });
  await userEvent.setup().click(await screen.findByRole("button", { name: /^Aprovar pedido / }));
  await confirm();
  expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("stock.opening_closed").message);
  expect(db.requests.find((r) => r.id === request.id)!.status).toBe("pending");
});
it("bonificação sem justificativa identifica e foca o campo; envio válido recebe com justificativa", async () => {
  mount(<ReceiptFormPage />);
  const file = new File([xml()], "nota.xml", { type: "text/xml" });
  Object.defineProperty(file, "text", { value: async () => xml() });
  await userEvent.setup().upload(await screen.findByLabelText("Importar XML da NF-e (opcional)"), file);
  await screen.findByText(/Dados importados/);
  await screen.findByRole("option", { name: /Pedido 3 .*100 doses pendentes/ });
  change("Temperatura de chegada (°C)", "5");
  await userEvent.setup().click(screen.getByLabelText("Bonificação ou doação (custo zero, sem pedido)"));
  change("Produto", "0,00");
  change("Total da nota", "0,00");
  const field = await screen.findByLabelText("Justificativa da bonificação ou doação");
  await confirm("Confirmar recebimento");
  await waitFor(() => expect(field).toHaveAttribute("aria-invalid", "true"));
  expect(field).toHaveFocus();
  expect(document.getElementById(field.getAttribute("aria-describedby")!)).toHaveTextContent(
    "Explique a bonificação ou doação (quem doou e por quê)",
  );
  expect(getStockState(admin()).receipts).toHaveLength(2);
  change("Justificativa da bonificação ou doação", "Doação do fabricante para campanha");
  await userEvent.setup().click(screen.getByRole("button", { name: "Confirmar recebimento" }));
  await waitFor(() => expect(getStockState(admin()).receipts).toHaveLength(3));
});
