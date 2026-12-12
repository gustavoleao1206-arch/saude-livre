import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { getMockSession } from "@/mocks/session";
import { resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { createStockMock } from "@/mocks/supplies/stock";
import * as facade from "@/features/stock/data";
import { StockAuditPage } from "@/features/stock/audit";
import { documentHref } from "@/features/stock/audit/movements";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId } from "./fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-13T15:00:00Z"));
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
  window.history.replaceState(null, "", "/estoque/historico");
});
afterEach(() => vi.useRealTimers());
function mount(session = admin(), api = createStockMock(session)) {
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  return render(
    <SessionProvider session={session}>
      <StockAuditPage />
    </SessionProvider>,
  );
}
const apply = async () => userEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
function dates(from: string, to: string) {
  fireEvent.change(screen.getByLabelText("De"), { target: { value: from } });
  fireEvent.change(screen.getByLabelText("Até"), { target: { value: to } });
}
async function fixture(overrides: Partial<C.StockAuditMovement> = {}) {
  const page = await createStockMock(admin()).auditMovements({ unitId, from: "2026-01-01", to: "2026-11-13" });
  return C.StockAuditMovementSchema.parse({ ...page.items[0], ...overrides });
}
const row = (id: string) => document.getElementById(`movimento-${id}`)!;

it("mostra os saldos da fachada, documento, equipe, detalhes e só ações de consulta", async () => {
  const api = createStockMock(admin());
  const expected = await api.auditMovements({ unitId, from: "2026-10-15", to: "2026-11-13", limit: 50 });
  const spy = vi.spyOn(api, "auditMovements");
  mount(admin(), api);
  expect(screen.getByRole("status", { name: "Carregando histórico" })).toBeInTheDocument();
  await screen.findByRole("table");
  expect(spy).toHaveBeenCalledWith({ unitId, from: "2026-10-15", to: "2026-11-13", cursor: undefined, limit: 50 });
  expect(screen.getByText(`${expected.items.length} movimentos na tela.`)).toBeInTheDocument();
  const movement = expected.items[0]!;
  expect(
    within(row(movement.id)).getAllByText(`saldo físico de ${movement.before.onHand} para ${movement.after.onHand}`)[0],
  ).toBeInTheDocument();
  expect(
    within(row(movement.id)).getAllByText(
      `saldo disponível de ${movement.before.available} para ${movement.after.available}`,
    )[0],
  ).toBeInTheDocument();
  fireEvent.click(within(row(movement.id)).getByText("Ver detalhes"));
  expect(
    within(row(movement.id)).getByText(
      `saldo reservado de ${movement.before.reserved} para ${movement.after.reserved}`,
    ),
  ).toBeVisible();
  expect(
    within(row(movement.id)).getByText(`saldo bloqueado de ${movement.before.blocked} para ${movement.after.blocked}`),
  ).toBeVisible();
  expect(screen.getByRole("region", { name: /tabela com rolagem horizontal/ })).toHaveAttribute("tabindex", "0");
  for (const header of screen.getAllByRole("columnheader")) expect(header).toHaveAttribute("scope", "col");
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "Aplicar filtros",
    "Baixar CSV",
    "Imprimir",
  ]);
});

it("exibe Sistema, autorização, documento com e sem link, nulos e quantidades com sinal", async () => {
  const receipt = await fixture({
    id: supplyId(9001),
    recordedBy: null,
    authorizedBy: { id: supplyId(9020), name: "Equipe autorizadora sintética" },
    before: { onHand: 10, reserved: 2, blocked: 0, available: 8 },
    after: { onHand: 8, reserved: 1, blocked: 1, available: 6 },
    onHandDelta: -2,
    reservedDelta: -1,
    blockedDelta: 1,
    reason: "Correção sintética",
    note: null,
    document: { id: supplyId(9030), type: "receipt", label: "NF sintética 123" },
  });
  const application = await fixture({
    id: supplyId(9002),
    document: { id: supplyId(9031), type: "vaccine_application", label: "Aplicação sintética 456" },
    authorizedBy: null,
  });
  const api = createStockMock(admin());
  vi.spyOn(api, "auditMovements").mockResolvedValue({ items: [receipt, application], nextCursor: null });
  mount(admin(), api);
  expect(await screen.findByRole("link", { name: "NF sintética 123" })).toHaveAttribute(
    "href",
    `/estoque/recebimentos/${supplyId(9030)}`,
  );
  expect(screen.getByText("Aplicação sintética 456")).not.toHaveAttribute("href");
  expect(screen.queryByRole("link", { name: "Aplicação sintética 456" })).not.toBeInTheDocument();
  expect(within(row(receipt.id)).getByText("Registrado por: Sistema")).toBeInTheDocument();
  expect(within(row(receipt.id)).getByText("Autorizado por: Equipe autorizadora sintética")).toBeInTheDocument();
  expect(within(row(receipt.id)).getByText("Físico: −2")).toBeInTheDocument();
  expect(within(row(receipt.id)).getByText("Reserva: −1")).toBeInTheDocument();
  expect(within(row(receipt.id)).getByText("Bloqueio: +1")).toBeInTheDocument();
  expect(within(row(receipt.id)).getByText("Observação: —")).toBeInTheDocument();
  expect(within(row(application.id)).getByText("Autorizado por: —")).toBeInTheDocument();
});

it.each(C.STOCK_AUDIT_DOCUMENT_TYPES)("destino de documento %s respeita as telas existentes", (type) => {
  const destinations: Record<C.StockAuditDocumentType, string | null> = {
    receipt: `/estoque/recebimentos/${supplyId(1)}`,
    stock_transfer: `/estoque/transferencias/${supplyId(1)}`,
    stock_inventory: "/estoque/inventarios",
    stock_block: `/estoque/bloqueios/${supplyId(1)}`,
    stock_request: "/estoque/aprovacoes",
    stock_disposal: "/estoque/descartes",
    vaccine_application: null,
    sale: null,
  };
  expect(documentHref({ type, id: supplyId(1), label: "Documento sintético" })).toBe(destinations[type]);
});

it("aplica unidade, período, tipo, vacina, lote e sistema e guarda só valores na URL", async () => {
  const api = createStockMock(admin());
  const spy = vi.spyOn(api, "auditMovements");
  const balanceSpy = vi.spyOn(api, "balances");
  const balance = (await api.balances({ unitId, includeEmpty: "true" })).items[0]!;
  mount(admin(), api);
  await screen.findByRole("table");
  await userEvent.selectOptions(screen.getByLabelText("Vacina"), balance.lot.product.vaccineId);
  await userEvent.selectOptions(screen.getByLabelText("Lote"), balance.lot.id);
  await userEvent.selectOptions(screen.getByLabelText("Tipo de movimento"), "loss");
  await userEvent.selectOptions(screen.getByLabelText("Registrado por"), "system");
  dates("2026-01-01", "2026-11-13");
  await apply();
  await waitFor(() =>
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        unitId,
        vaccineId: balance.lot.product.vaccineId,
        lotId: balance.lot.id,
        kind: "loss",
        recordedBy: "system",
        from: "2026-01-01",
        to: "2026-11-13",
      }),
    ),
  );
  expect(balanceSpy).toHaveBeenCalledWith({ unitId, includeEmpty: "true", cursor: undefined });
  const params = new URLSearchParams(window.location.search);
  expect(Object.fromEntries(params)).toEqual({
    unitId,
    from: "2026-01-01",
    to: "2026-11-13",
    kind: "loss",
    vaccineId: balance.lot.product.vaccineId,
    lotId: balance.lot.id,
    recordedBy: "system",
  });
  const other = admin().units[1]!;
  await userEvent.selectOptions(screen.getByLabelText("Unidade"), other.id);
  expect(screen.getByLabelText("Lote")).toHaveValue("");
  await apply();
  await waitFor(() =>
    expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ unitId: other.id, lotId: undefined })),
  );
  await userEvent.selectOptions(screen.getByLabelText("Unidade"), "0");
  expect(screen.getByLabelText("Lote")).toBeDisabled();
  await apply();
  await waitFor(() => expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ unitId: undefined })));
  act(() => {
    window.history.replaceState(null, "", "/estoque/historico?from=2026-11-01&to=2026-11-13");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await waitFor(() =>
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({ unitId, from: "2026-11-01", to: "2026-11-13", recordedBy: undefined }),
    ),
  );
});

it("impede períodos invertidos ou acima de 366 dias antes de consultar e aceita o limite", async () => {
  const api = createStockMock(admin());
  const spy = vi.spyOn(api, "auditMovements");
  mount(admin(), api);
  await screen.findByRole("table");
  const calls = spy.mock.calls.length;
  dates("2026-11-14", "2026-11-13");
  await apply();
  expect(screen.getByText(/data inicial deve ser anterior/)).toBeInTheDocument();
  expect(screen.getByLabelText("De")).toHaveFocus();
  expect(spy).toHaveBeenCalledTimes(calls);
  dates("2025-11-12", "2026-11-13");
  await apply();
  expect(screen.getByText(/O período pode ter no máximo 366 dias/)).toBeInTheDocument();
  expect(spy).toHaveBeenCalledTimes(calls);
  dates("2025-11-13", "2026-11-13");
  await apply();
  await waitFor(() =>
    expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ from: "2025-11-13", to: "2026-11-13" })),
  );
});

it("recusa filtros inválidos vindos da URL sem consultar o histórico", async () => {
  window.history.replaceState(null, "", "/estoque/historico?unitId=nome&from=2026-11-14&to=2026-11-13");
  const api = createStockMock(admin());
  const spy = vi.spyOn(api, "auditMovements");
  mount(admin(), api);
  expect(await screen.findByText(/Selecione uma unidade com acesso/)).toBeInTheDocument();
  expect(spy).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Imprimir" })).toBeDisabled();
});

it("liga estorno nos dois sentidos, inclusive após carregar mais, e não inventa a data ausente", async () => {
  const original = await fixture({
    id: supplyId(9100),
    recordedAt: "2026-11-12T15:10:00Z",
    reversedById: supplyId(9101),
    reversesId: null,
  });
  const reversal = await fixture({ id: supplyId(9101), reversesId: original.id, reversedById: null });
  const api = createStockMock(admin());
  const spy = vi
    .spyOn(api, "auditMovements")
    .mockResolvedValueOnce({ items: [reversal], nextCursor: "cursor-sintetico" })
    .mockResolvedValueOnce({ items: [original], nextCursor: null });
  mount(admin(), api);
  expect(await screen.findByText(/Estorna outro movimento · movimento relacionado fora/)).toBeInTheDocument();
  expect(screen.getByText(/1 movimento na tela/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
  expect(await screen.findByRole("link", { name: /Estorna o movimento de 12\/11.*12:10/ })).toHaveAttribute(
    "href",
    `#movimento-${original.id}`,
  );
  expect(screen.getByRole("link", { name: "Estornado" })).toHaveAttribute("href", `#movimento-${reversal.id}`);
  expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: "cursor-sintetico" }));
  expect(screen.getByText("2 movimentos na tela.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Carregar mais" })).not.toBeInTheDocument();
});

it("retenta a página seguinte sem perder as linhas já carregadas", async () => {
  const movement = await fixture();
  const api = createStockMock(admin());
  const spy = vi
    .spyOn(api, "auditMovements")
    .mockResolvedValueOnce({ items: [movement], nextCursor: "proxima" })
    .mockRejectedValueOnce(new Error("falha sintética"))
    .mockResolvedValueOnce({ items: [], nextCursor: null });
  mount(admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
  expect(row(movement.id)).toBeInTheDocument();
  await userEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
  await waitFor(() => expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: "proxima" })));
  expect(row(movement.id)).toBeInTheDocument();
});

it("baixa CSV real do mock com os mesmos filtros e informa auditoria e limite", async () => {
  const api = createStockMock(admin());
  const spy = vi.spyOn(api, "exportAuditMovements");
  const create = vi.fn(() => "blob:historico");
  const revoke = vi.fn();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  mount(admin(), api);
  await screen.findByRole("table");
  dates("2026-11-01", "2026-11-13");
  expect(screen.getByRole("button", { name: "Baixar CSV" })).toBeDisabled();
  await apply();
  await userEvent.click(screen.getByRole("button", { name: "Baixar CSV" }));
  expect(await screen.findByText("Download do CSV iniciado.")).toBeInTheDocument();
  expect(spy).toHaveBeenCalledWith({ unitId, from: "2026-11-01", to: "2026-11-13" });
  expect(create).toHaveBeenCalledWith(expect.any(Blob));
  expect(click.mock.instances[0]).toHaveAttribute("download", "historico-estoque-2026-11-01-a-2026-11-13.csv");
  expect(screen.getByText(/20.000 linhas.*download fica registrado na auditoria/)).toBeInTheDocument();
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:historico"));
});

it("mostra o limite horário de exportação e libera nova tentativa", async () => {
  const api = createStockMock(admin());
  vi.spyOn(api, "exportAuditMovements").mockRejectedValue(
    new ProblemError(problemFromCode("report.export_limit_reached")),
  );
  mount(admin(), api);
  await screen.findByRole("table");
  await userEvent.click(screen.getByRole("button", { name: "Baixar CSV" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("report.export_limit_reached").message);
  expect(screen.getByRole("button", { name: "Baixar CSV" })).toBeEnabled();
});

it("sem reports.export oculta CSV e sem stock.read não consulta", async () => {
  const session = getMockSession("aplicador");
  const view = mount(session);
  await screen.findByRole("table");
  expect(screen.queryByRole("button", { name: "Baixar CSV" })).not.toBeInTheDocument();
  view.unmount();
  const denied = { ...session, permissions: session.permissions.filter((p) => p !== "stock.read") };
  const api = createStockMock(denied);
  const spy = vi.spyOn(api, "auditMovements");
  mount(denied, api);
  expect(screen.getByText("Você não tem acesso a esta área")).toBeInTheDocument();
  expect(spy).not.toHaveBeenCalled();
});

it("considera permissão de exportar em outra unidade e não oferece unidades sem leitura", async () => {
  const session = admin();
  session.permissions = ["stock.read"];
  session.networkPermissions = [];
  session.units = session.units.map((u, i) => ({
    ...u,
    permissions: i === 1 ? ["stock.read", "reports.export"] : i === 0 ? ["stock.read"] : [],
  }));
  mount(session);
  await screen.findByRole("table");
  expect(screen.getByRole("button", { name: "Baixar CSV" })).toBeDisabled();
  expect(within(screen.getByLabelText("Unidade")).getAllByRole("option")).toHaveLength(3);
  await userEvent.selectOptions(screen.getByLabelText("Unidade"), "0");
  await apply();
  expect(screen.getByRole("button", { name: "Baixar CSV" })).toBeEnabled();
});

it("mostra vazio, erro recuperável e validação da API junto do filtro", async () => {
  const api = createStockMock(admin());
  const spy = vi
    .spyOn(api, "auditMovements")
    .mockRejectedValueOnce(new Error("falha sintética"))
    .mockResolvedValueOnce({ items: [], nextCursor: null });
  mount(admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
  expect(await screen.findByText("Nenhum movimento com estes filtros")).toBeInTheDocument();
  spy.mockRejectedValueOnce(
    new ProblemError(
      problemFromCode("validation_failed", { errors: [{ path: "from", message: "Período recusado pela unidade" }] }),
    ),
  );
  await apply();
  expect(await screen.findByText("Período recusado pela unidade")).toBeInTheDocument();
  expect(screen.getByLabelText("De")).toHaveAttribute("aria-invalid", "true");
});

it("usa o fuso da unidade para o período padrão e para cada movimento; imprime sem navegar", async () => {
  vi.setSystemTime(new Date("2026-11-14T03:30:00Z"));
  const session = admin();
  session.units[0]!.timezone = "America/Manaus";
  const movement = await fixture({ recordedAt: "2026-11-14T03:30:00Z", unitId });
  const api = createStockMock(session);
  vi.spyOn(api, "auditMovements").mockResolvedValue({ items: [movement], nextCursor: null });
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  mount(session, api);
  await screen.findByRole("table");
  expect(screen.getByLabelText("Até")).toHaveValue("2026-11-13");
  expect(within(row(movement.id)).getByText("13/11/2026, 23:30")).toBeInTheDocument();
  const url = window.location.href;
  await userEvent.click(screen.getByRole("button", { name: "Imprimir" }));
  await waitFor(() => expect(print).toHaveBeenCalledOnce());
  expect(window.location.href).toBe(url);
  expect(screen.getByText(/Gerado em 13\/11\/2026, 23:30/)).toBeInTheDocument();
});

it("tentar de novo nos lotes não aplica filtros ainda em edição", async () => {
  const api = createStockMock(admin());
  const balanceSpy = vi.spyOn(api, "balances").mockRejectedValueOnce(new Error("falha sintética"));
  const historySpy = vi.spyOn(api, "auditMovements");
  mount(admin(), api);
  await screen.findByRole("table");
  await screen.findByText("Não foi possível carregar os lotes");
  dates("2026-11-01", "2026-11-13");
  const count = historySpy.mock.calls.length;
  await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  await waitFor(() => expect(balanceSpy).toHaveBeenCalledTimes(2));
  expect(historySpy).toHaveBeenCalledTimes(count);
  expect(window.location.search).toBe("");
  expect(screen.getByLabelText("De")).toHaveValue("2026-11-01");
});
