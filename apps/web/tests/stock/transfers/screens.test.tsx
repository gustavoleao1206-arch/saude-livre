import { createRequire } from "node:module";
import type { ReactNode } from "react";
import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { TransfersPage } from "@/features/stock/transfers/list";
import { TransferCreatePage } from "@/features/stock/transfers/create";
import { TransferPage } from "@/features/stock/transfers/detail";
import { installBrowserMocks } from "../../browser-mocks";
import { id, unitId, units, balances, sentSyringe, session, supplies, syringe, transfer } from "./fixtures";
import { key } from "../fixtures";
const calls = vi.hoisted(() => ({
  units: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  request: vi.fn(),
  dispatchDirect: vi.fn(),
  dispatch: vi.fn(),
  approve: vi.fn(),
  receive: vi.fn(),
  resolve: vi.fn(),
  cancel: vi.fn(),
  reject: vi.fn(),
  balances: vi.fn(),
  consumableStock: vi.fn(),
  storeNfe: vi.fn(),
  resolveFiscalIssue: vi.fn(),
  products: vi.fn(),
  push: vi.fn(),
}));
vi.mock("@/features/stock/transfers-data", () => ({ createStockTransfersData: () => calls }));
vi.mock("@/features/stock/data", async (original) => ({
  ...(await original<typeof import("@/features/stock/data")>()),
  createStockData: () => ({
    balances: calls.balances,
    consumableStock: calls.consumableStock,
    storeNfe: calls.storeNfe,
  }),
}));
vi.mock("@/features/catalog/data", () => ({ createCatalogData: () => ({ listProducts: calls.products }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: calls.push }),
  usePathname: () => "/estoque/transferencias",
}));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/estoque/transferencias");
  calls.units.mockResolvedValue({ items: units });
  calls.list.mockResolvedValue({ items: [transfer({ crossEntity: true })], nextCursor: null });
  calls.get.mockResolvedValue(transfer());
  calls.balances.mockResolvedValue({ items: balances, nextCursor: null });
  calls.consumableStock.mockResolvedValue(supplies);
  calls.products.mockResolvedValue({ items: [{ id: id(20), tradeName: "Apresentação sintética" }], nextCursor: null });
  for (const op of [
    "request",
    "dispatchDirect",
    "dispatch",
    "approve",
    "receive",
    "resolve",
    "cancel",
    "reject",
  ] as const)
    calls[op].mockResolvedValue(transfer());
});
afterEach(() => document.documentElement.classList.remove("dark"));
function mount(node: ReactNode, s = session()) {
  return render(<SessionProvider session={s}>{node}</SessionProvider>);
}
const change = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name, { exact: true }), { target: { value } });
const click = (name: string) => userEvent.setup().click(screen.getByRole("button", { name }));
async function receiving() {
  const t = transfer({
    items: [{ productId: id(20), tradeName: "Não mostrar pedido", vaccineName: "Oculta", doses: 91234 }],
    dispatchNote: "Não mostrar observação: 87 doses",
    can: { ...transfer().can, receive: true },
  });
  t.lines.forEach((l) => {
    l.dosesSent = null;
  });
  calls.get.mockResolvedValue(t);
  mount(<TransferPage id={t.id} />);
  await screen.findByRole("button", { name: "Receber vacinas" });
  return t;
}
async function fillCounts() {
  change("Contagem do lote SINTETICO-1", "5");
  change("Contagem do lote SINTETICO-2", "0");
  change("Temperatura da caixa na chegada (°C)", "4,5");
}
async function discrepancy() {
  const t = transfer({ status: "discrepancy", can: { ...transfer().can, resolve: true } });
  t.lines = t.lines.map((l, i) => ({
    ...l,
    dosesCounted: 3,
    dosesReceived: i === 1 ? 0 : 3,
    expiredInTransit: i === 1,
  }));
  calls.get.mockResolvedValue(t);
  mount(<TransferPage id={t.id} />);
  await screen.findByRole("button", { name: "Resolver a diferença" });
  await click("Resolver a diferença");
  return t;
}
it("lista filtra abas, apresenta situação por texto, selo e paginação", async () => {
  mount(<TransfersPage />);
  await screen.findByText("Entre CNPJs");
  expect(screen.getByText("Em trânsito")).toBeVisible();
  expect(calls.list).toHaveBeenLastCalledWith(expect.objectContaining({ unitId, direction: "incoming", open: "true" }));
  await userEvent.setup().click(screen.getByRole("tab", { name: "Enviadas" }));
  await waitFor(() => expect(calls.list).toHaveBeenLastCalledWith(expect.objectContaining({ direction: "outgoing" })));
  await userEvent.setup().click(screen.getByRole("tab", { name: "Todas" }));
  await waitFor(() => expect(calls.list).toHaveBeenLastCalledWith({ unitId, cursor: undefined }));
  expect(screen.getByRole("link", { name: "Transferência 321" })).toHaveAttribute(
    "href",
    `/estoque/transferencias/${id(10)}`,
  );
});
it("resumo abre pedidos, viagens e divergências da unidade solicitada sem trocar a unidade de lançamento", async () => {
  window.history.replaceState(null, "", `/estoque/transferencias?unidade=${id(2)}&abertas=1`);
  mount(<TransfersPage />);
  await screen.findByText("Em trânsito");
  expect(calls.list).toHaveBeenLastCalledWith({ unitId: id(2), open: "true", cursor: undefined });
  expect(screen.getByRole("tab", { name: "Em aberto" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("link", { name: "Enviar vacinas e insumos" })).not.toBeInTheDocument();
  await click("Voltar à unidade ativa");
  await waitFor(() => expect(calls.list).toHaveBeenLastCalledWith({ unitId, open: "true", cursor: undefined }));
});
it("não mostra soma das doses quando uma linha veio nula", async () => {
  const t = transfer();
  t.lines[0]!.dosesSent = null;
  calls.list.mockResolvedValue({ items: [t], nextCursor: null });
  mount(<TransfersPage />);
  await screen.findByText("2 lotes");
  expect(screen.queryByText(/174 doses|87 doses/)).not.toBeInTheDocument();
});
it("pedido exclui unidade ativa da origem e envia itens para destino ativo", async () => {
  mount(<TransferCreatePage request />);
  const origin = await screen.findByLabelText("Origem");
  expect(within(origin).queryByRole("option", { name: "Serraria" })).not.toBeInTheDocument();
  change("Origem", id(2));
  change("Apresentação 1", id(20));
  change("Doses 1", "12");
  await click("Confirmar pedido");
  await waitFor(() =>
    expect(calls.request).toHaveBeenCalledWith({
      fromUnitId: id(2),
      toUnitId: unitId,
      items: [{ productId: id(20), doses: 12 }],
      note: null,
    }),
  );
});
async function dispatchForm() {
  mount(<TransferCreatePage />);
  await screen.findByLabelText("Destino");
  change("Destino", id(2));
  change("Lote 1", id(101));
  change("Doses do lote 1", "9");
}
it("envio valida temperatura e validade curta antes do resumo e da confirmação", async () => {
  await dispatchForm();
  expect(screen.getByText(/Validade curta: lote/)).toBeVisible();
  expect(screen.queryByLabelText("Chave da NF-e de transferência")).not.toBeInTheDocument();
  change("Temperatura da caixa na saída (°C)", "9,2");
  expect(screen.getByText(/A temperatura está fora da faixa/)).toBeVisible();
  await click("Revisar envio");
  expect(calls.dispatchDirect).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  change("Temperatura da caixa na saída (°C)", "4,5");
  await click("Revisar envio");
  const modal = await screen.findByRole("dialog");
  expect(within(modal).getByText(/9 doses/)).toBeVisible();
  expect(within(modal).getByText(/4,5 °C/)).toBeVisible();
  expect(calls.dispatchDirect).not.toHaveBeenCalled();
  await click("Confirmar envio");
  await waitFor(() =>
    expect(calls.dispatchDirect).toHaveBeenCalledWith(
      expect.objectContaining({
        fromUnitId: unitId,
        toUnitId: id(2),
        temperature: 4.5,
        lines: [{ lotId: id(101), doses: 9 }],
      }),
    ),
  );
});
it("NF-e só aparece entre CNPJs, é obrigatória e aceita espaços", async () => {
  await dispatchForm();
  change("Destino", id(3));
  change("Temperatura da caixa na saída (°C)", "4");
  expect(screen.getByLabelText("Chave da NF-e de transferência")).toBeVisible();
  await click("Revisar envio");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  change("Chave da NF-e de transferência", key().replace(/(.{4})/g, "$1 "));
  await click("Revisar envio");
  await screen.findByRole("dialog");
  await click("Confirmar envio");
  await waitFor(() =>
    expect(calls.dispatchDirect).toHaveBeenCalledWith(expect.objectContaining({ nfeKey: key(), toUnitId: id(3) })),
  );
});
const storedNote = (patch: Partial<C.NfeDocumentStored> = {}): C.NfeDocumentStored => ({
  id: id(60),
  kind: "transfer",
  accessKey: key(),
  number: 1234,
  series: 1,
  issuedOn: "2026-12-01",
  issuerCnpj: "55667788000186",
  issuerName: "Matriz sintética",
  created: true,
  ...patch,
});
const sendXml = (label = "Enviar o XML da nota") =>
  fireEvent.change(screen.getByLabelText(label), { target: { files: [new File(["<nfeProc/>"], "nota.xml")] } });
it("Matriz e Filial: pede o XML, recusa nota de compra e envia com a chave lida da nota", async () => {
  await dispatchForm();
  change("Destino", id(4));
  change("Temperatura da caixa na saída (°C)", "4");
  expect(screen.queryByLabelText("Chave da NF-e de transferência")).not.toBeInTheDocument();
  await click("Revisar envio");
  expect((await screen.findAllByText(/Envie o XML da NF-e de transferência/)).length).toBeGreaterThan(0);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  calls.storeNfe.mockRejectedValueOnce(new ProblemError(problemFromCode("fiscal.nfe_not_authorized")));
  sendXml();
  expect(await screen.findByText(/O XML não traz a autorização da SEFAZ/)).toBeVisible();
  calls.storeNfe.mockResolvedValueOnce(storedNote({ kind: "purchase" }));
  sendXml();
  expect(await screen.findByText(/não é uma nota de transferência para Filial da mesma empresa/)).toBeVisible();
  calls.storeNfe.mockResolvedValueOnce(storedNote());
  sendXml();
  expect(await screen.findByText(/Nota 1234 de Matriz sintética/)).toBeVisible();
  expect(screen.getByLabelText("Trocar o XML da nota")).toBeInTheDocument();

  await click("Revisar envio");
  await screen.findByRole("dialog");
  await click("Confirmar envio");
  await waitFor(() =>
    expect(calls.dispatchDirect).toHaveBeenCalledWith(expect.objectContaining({ nfeKey: key(), toUnitId: id(4) })),
  );
});
it("a nota que não confere mostra cada divergência, sem enviar", async () => {
  await dispatchForm();
  change("Destino", id(4));
  change("Temperatura da caixa na saída (°C)", "4");
  calls.storeNfe.mockResolvedValue(storedNote());
  sendXml();
  await screen.findByText(/Nota 1234 de/);
  await click("Revisar envio");
  await screen.findByRole("dialog");
  calls.dispatchDirect.mockRejectedValueOnce(
    new ProblemError(
      problemFromCode("stock.transfer_nfe_mismatch", {
        errors: [
          { path: "nfeKey", message: "Item 1: o CFOP não é de transferência (5.152 ou 5.409)." },
          { path: "nfeKey", message: "Lote SINTETICO-1: a nota tem 8 doses e o envio tem 9." },
        ],
      }),
    ),
  );
  await click("Confirmar envio");
  const problems = within(await screen.findByRole("list", { name: "O que não confere na nota" }));
  expect(problems.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Item 1: o CFOP não é de transferência (5.152 ou 5.409).",
    "Lote SINTETICO-1: a nota tem 8 doses e o envio tem 9.",
  ]);
  expect(screen.getByRole("alert")).toHaveTextContent(/não confere com o envio/);
  expect(calls.push).not.toHaveBeenCalled();
});
const openIssue: C.StockTransferFiscalIssue = {
  id: id(70),
  kind: "cancelled",
  doses: 174,
  consumables: 0,
  opened: { at: "2026-12-01T12:00:00Z", userId: id(30), name: "Operador sintético" },
  resolved: null,
};
const branchTransfer = (patch: Partial<C.StockTransfer> = {}) =>
  transfer({
    crossEntity: true,
    sameCompany: true,
    nfeKey: key(),
    nfeDocumentId: id(60),
    status: "cancelled",
    fiscalIssues: [openIssue],
    ...patch,
  });
it("Matriz e Filial: diz que não há cobrança, abre a nota e registra como ela foi ajustada", async () => {
  calls.get.mockResolvedValue(branchTransfer({ can: { ...transfer().can, adjustNote: true } }));
  calls.resolveFiscalIssue.mockResolvedValue(branchTransfer());
  mount(<TransferPage id={id(10)} />);
  expect(await screen.findByText(/Matriz e Filial da mesma empresa\. Não há cobrança entre elas/)).toBeVisible();
  expect(screen.getByText("Matriz e Filial")).toBeVisible();
  expect(screen.getByRole("link", { name: "Abrir a nota" })).toHaveAttribute("href", `/fiscal/entradas/${id(60)}`);
  expect(screen.getByText("Envio cancelado depois da nota: 174 doses")).toBeVisible();

  await click("Registrar o ajuste da nota");
  const dialog = within(await screen.findByRole("dialog"));
  await click("Encerrar a pendência");
  expect((await dialog.findAllByText(/Selecione como a nota foi ajustada/)).length).toBeGreaterThan(0);
  change("Como a nota foi ajustada", "return_note");
  change("Chave da nota de ajuste", "123");
  await click("Encerrar a pendência");
  expect(calls.resolveFiscalIssue).not.toHaveBeenCalled();
  // Trocar a opção descarta a chave digitada: o cancelamento não tem outra nota.
  change("Como a nota foi ajustada", "note_cancelled");
  expect(dialog.queryByLabelText("Chave da nota de ajuste")).not.toBeInTheDocument();
  await click("Encerrar a pendência");
  await waitFor(() =>
    expect(calls.resolveFiscalIssue).toHaveBeenCalledWith(id(10), id(70), {
      resolution: "note_cancelled",
      nfeKey: null,
      note: null,
    }),
  );
  expect(await screen.findByText("Transferência atualizada.")).toBeVisible();
});
it("pendência: sem permissão não há ação; encerrada mostra o ajuste; a lista marca a nota a ajustar", async () => {
  calls.get.mockResolvedValue(
    branchTransfer({
      fiscalIssues: [
        openIssue,
        {
          ...openIssue,
          id: id(71),
          kind: "lost",
          doses: 1,
          resolved: { ...openIssue.opened, resolution: "loss_note", nfeKey: key(99), note: "Baixa feita" },
        },
      ],
    }),
  );
  const view = mount(<TransferPage id={id(10)} />);
  expect(await screen.findByText("Perda em trânsito: 1 dose")).toBeVisible();
  expect(screen.getByText("Encerrada")).toBeVisible();
  expect(screen.getByText(/Nota de baixa por perda/)).toBeVisible();
  expect(screen.getByText(`Chave da nota: ${key(99)}`)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Registrar o ajuste da nota" })).not.toBeInTheDocument();
  view.unmount();
  calls.list.mockResolvedValue({ items: [branchTransfer()], nextCursor: null });
  mount(<TransfersPage />);
  expect(await screen.findByText("Nota a ajustar")).toBeVisible();
  expect(screen.queryByText("Entre CNPJs")).not.toBeInTheDocument();
});
it("não envia lote com menos de dois dias de validade nem doses acima do disponível", async () => {
  calls.balances.mockResolvedValue({ items: [{ ...balances[0], daysToExpiry: 1 }], nextCursor: null });
  await dispatchForm();
  change("Temperatura da caixa na saída (°C)", "4");
  change("Doses do lote 1", "101");
  await click("Revisar envio");
  expect(screen.getAllByText(/pelo menos 2 dias de validade/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/Quantidade maior que o disponível/).length).toBeGreaterThan(0);
  expect(calls.dispatchDirect).not.toHaveBeenCalled();
});
it("aprova sem expedir, com versão conferida antes de salvar", async () => {
  const t = transfer({ status: "requested", lines: [], dispatched: null, can: { ...transfer().can, approve: true } });
  calls.get.mockResolvedValue(t);
  mount(<TransferPage id={t.id} />);
  await screen.findByRole("button", { name: "Aprovar pedido" });
  await click("Aprovar pedido");
  expect(screen.getByText(/O saldo só muda/)).toBeVisible();
  expect(calls.approve).not.toHaveBeenCalled();
  await click("Confirmar aprovação");
  await waitFor(() => expect(calls.approve).toHaveBeenCalledWith(t.id, { version: 1 }));
  expect(calls.dispatch).not.toHaveBeenCalled();
});

it("marca a chegada como parcela e mantém a conferência cega", async () => {
  const t = await receiving();
  await click("Receber vacinas");
  await fillCounts();
  await userEvent.setup().click(screen.getByRole("checkbox", { name: "Recebimento parcial" }));
  expect(screen.getByText(/restante continuará em trânsito/)).toBeVisible();
  expect(screen.queryByText(/91234|87 doses|Não mostrar pedido|Enviado:/)).not.toBeInTheDocument();
  await click("Confirmar parcela");
  await waitFor(() =>
    expect(calls.receive).toHaveBeenCalledWith(t.id, {
      version: 1,
      temperature: 4.5,
      partial: true,
      counts: [
        { lineId: id(201), doses: 5 },
        { lineId: id(202), doses: 0 },
      ],
      consumables: [],
    }),
  );
});

it("detalha a cadeia de frio e a nova contagem sem repetir as doses já recebidas", async () => {
  const t = transfer({ version: 2, can: { ...transfer().can, receive: true } });
  t.lines.forEach((l) => {
    l.dosesSent = null;
  });
  const line = t.lines[0]!;
  line.dosesReceived = 6;
  line.dosesCounted = 6;
  line.receipts = [
    {
      version: 2,
      temperature: 9.2,
      doses: 6,
      received: { name: "Profissional de teste", userId: id(88), at: "2026-11-30T14:00:00Z" },
    },
  ];
  calls.get.mockResolvedValue(t);
  mount(<TransferPage id={t.id} />);
  await screen.findByText("Recebimento parcial");
  expect(screen.getByText("Bloqueio na chegada")).toBeVisible();
  expect(screen.getByText(/Profissional de teste/)).toBeVisible();
  expect(screen.queryByText(/^Em trânsito:/)).not.toBeInTheDocument();
  await click("Receber vacinas");
  expect(screen.getByText(/Conte somente o que veio nesta chegada/)).toBeVisible();
  change("Contagem do lote SINTETICO-1", "2");
  change("Contagem do lote SINTETICO-2", "0");
  change("Temperatura da caixa na chegada (°C)", "5");
  await click("Concluir recebimento");
  await waitFor(() =>
    expect(calls.receive).toHaveBeenCalledWith(t.id, {
      version: 2,
      temperature: 5,
      partial: false,
      counts: [
        { lineId: id(201), doses: 2 },
        { lineId: id(202), doses: 0 },
      ],
      consumables: [],
    }),
  );
});

it("recebimento cego oculta enviado, pedido e observações e exige todos os lotes", async () => {
  await receiving();
  expect(screen.queryByText(/91234|87 doses|Não mostrar pedido|Enviado:/)).not.toBeInTheDocument();
  await click("Receber vacinas");
  expect(screen.getByText("Conte sem olhar a nota. A diferença vai para outra pessoa resolver.")).toBeVisible();
  change("Contagem do lote SINTETICO-1", "5");
  change("Temperatura da caixa na chegada (°C)", "4,5");
  await click("Confirmar recebimento");
  expect(calls.receive).not.toHaveBeenCalled();
  change("Contagem do lote SINTETICO-2", "0");
  await click("Confirmar recebimento");
  await waitFor(() =>
    expect(calls.receive).toHaveBeenCalledWith(id(10), {
      version: 1,
      temperature: 4.5,
      counts: [
        { lineId: id(201), doses: 5 },
        { lineId: id(202), doses: 0 },
      ],
      consumables: [],
    }),
  );
});
it.each([
  "stock.transfer_count_above_sent",
  "stock.transfer_counts_incomplete",
  "stock.transfer_self",
  "resource.version_conflict",
  "stock.transfer_state",
] as const)("recebimento apresenta %s e permite recarregar", async (code) => {
  await receiving();
  calls.receive.mockRejectedValue(new ProblemError(problemFromCode(code)));
  await click("Receber vacinas");
  await fillCounts();
  await click("Confirmar recebimento");
  expect((await screen.findAllByText(C.problemCodeInfo(code).message)).length).toBeGreaterThan(0);
  await click("Recarregar");
  await waitFor(() => expect(calls.get).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
it("recebimento fora da faixa avisa bloqueio sem impedir a contagem", async () => {
  await receiving();
  await click("Receber vacinas");
  await fillCounts();
  change("Temperatura da caixa na chegada (°C)", "9,1");
  expect(screen.getByText(/ficarão bloqueadas/)).toBeVisible();
  await click("Confirmar recebimento");
  await waitFor(() =>
    expect(calls.receive).toHaveBeenCalledWith(id(10), expect.objectContaining({ temperature: 9.1 })),
  );
});
it("resolução oferece três destinos, só perda para vencido e exige motivo", async () => {
  await discrepancy();
  const first = screen.getByLabelText("Destino da diferença do lote SINTETICO-1");
  const expired = screen.getByLabelText("Destino da diferença do lote SINTETICO-2");
  expect(within(first).getAllByRole("option")).toHaveLength(4);
  expect(within(expired).queryByRole("option", { name: "Encontrada no destino" })).not.toBeInTheDocument();
  change("Destino da diferença do lote SINTETICO-1", "returned");
  await click("Confirmar resolução");
  expect(calls.resolve).not.toHaveBeenCalled();
  change("Motivo", "Conferência por outra pessoa");
  await click("Confirmar resolução");
  await waitFor(() =>
    expect(calls.resolve).toHaveBeenCalledWith(id(10), {
      version: 1,
      note: "Conferência por outra pessoa",
      lines: [
        { lineId: id(201), resolution: "returned" },
        { lineId: id(202), resolution: "lost" },
      ],
      consumables: [],
    }),
  );
});
it.each([
  ["dispatch", "Enviar vacinas e insumos"],
  ["receive", "Receber vacinas"],
  ["resolve", "Resolver a diferença"],
  ["reject", "Recusar pedido"],
  ["cancel", "Excluir"],
] as const)("somente can.%s habilita a ação", async (action, label) => {
  calls.get.mockResolvedValue(transfer({ can: { ...transfer().can, [action]: true } }));
  mount(<TransferPage id={id(10)} />);
  await screen.findByRole("button", { name: label });
  const actions = [
    "Enviar vacinas e insumos",
    "Receber vacinas",
    "Resolver a diferença",
    "Recusar pedido",
    "Cancelar envio",
  ].filter((s) => s !== label);
  for (const other of actions) expect(screen.queryByRole("button", { name: other })).not.toBeInTheDocument();
});
it.each(["reject", "cancel"] as const)("%s exige motivo e inclui versão", async (action) => {
  const t = transfer({ status: "requested", lines: [], can: { ...transfer().can, [action]: true } });
  calls.get.mockResolvedValue(t);
  mount(<TransferPage id={t.id} />);
  const label = action === "reject" ? "Recusar pedido" : "Excluir";
  const finalLabel = action === "reject" ? label : "Confirmar exclusão";
  await screen.findByRole("button", { name: label });
  await click(label);
  const modal = within(screen.getByRole("dialog"));
  await userEvent.setup().click(modal.getByRole("button", { name: finalLabel }));
  expect(calls[action]).not.toHaveBeenCalled();
  change("Motivo", "Decisão sintética");
  await userEvent.setup().click(modal.getByRole("button", { name: finalLabel }));
  await waitFor(() => expect(calls[action]).toHaveBeenCalledWith(t.id, { version: 1, reason: "Decisão sintética" }));
});
it("cancelamento em trânsito explica a devolução à origem", async () => {
  calls.get.mockResolvedValue(transfer({ can: { ...transfer().can, cancel: true } }));
  mount(<TransferPage id={id(10)} />);
  await screen.findByRole("button", { name: "Excluir" });
  await click("Excluir");
  expect(screen.getByText(/tudo volta para o saldo da origem/)).toBeVisible();
});
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (node: Element, options: object) => Promise<{ violations: unknown[] }>;
};
it.each(["claro", "escuro"])("axe nas telas de transferência no tema %s", async (theme) => {
  document.documentElement.classList.toggle("dark", theme === "escuro");
  for (const node of [
    <TransfersPage key="list" />,
    <TransferCreatePage key="request" request />,
    <TransferCreatePage key="dispatch" />,
    <TransferPage key="detail" id={id(10)} />,
  ]) {
    const view = mount(node);
    await waitFor(() => expect(screen.queryAllByText(/Carregando (dados|registros)…/)).toHaveLength(0));
    expect((await axe.run(view.container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
    view.unmount();
  }
});
it.each(["receive", "resolve"] as const)("axe no formulário de %s nos dois temas", async (action) => {
  for (const theme of ["claro", "escuro"]) {
    document.documentElement.classList.toggle("dark", theme === "escuro");
    if (action === "receive") {
      await receiving();
      await click("Receber vacinas");
    } else await discrepancy();
    expect(
      (await axe.run(screen.getByRole("dialog"), { rules: { "color-contrast": { enabled: false } } })).violations,
    ).toEqual([]);
    const { cleanup } = await import("@testing-library/react");
    cleanup();
  }
});

it("envio de pedido sugere doses por FEFO e permite ajustar antes de confirmar", async () => {
  const t = transfer({
    status: "requested",
    lines: [],
    toUnit: units[1],
    items: [{ productId: id(20), vaccineName: "Vacina sintética", tradeName: "Apresentação sintética", doses: 120 }],
    can: { ...transfer().can, dispatch: true },
  });
  calls.get.mockResolvedValue(t);
  mount(<TransferPage id={t.id} />);
  await screen.findByRole("button", { name: "Enviar vacinas e insumos" });
  await click("Enviar vacinas e insumos");
  await screen.findByLabelText("Doses do lote 2");
  expect(screen.getByLabelText("Doses do lote 1")).toHaveValue(100);
  expect(screen.getByLabelText("Doses do lote 2")).toHaveValue(20);
  change("Doses do lote 1", "90");
  change("Temperatura da caixa na saída (°C)", "4,2");
  await click("Revisar envio");
  await screen.findByRole("dialog", { name: "Confirmar envio" });
  await click("Confirmar envio");
  await waitFor(() =>
    expect(calls.dispatch).toHaveBeenCalledWith(
      t.id,
      expect.objectContaining({
        version: t.version,
        temperature: 4.2,
        lines: [
          { lotId: id(101), doses: 90 },
          { lotId: id(102), doses: 20 },
        ],
      }),
    ),
  );
  expect(calls.dispatchDirect).not.toHaveBeenCalled();
});
it("somente leitura não oferece ações de criação e sem stock.read não monta a lista", async () => {
  const view = mount(<TransfersPage />, { ...session(), permissions: ["stock.read"] });
  await screen.findByText("Em trânsito");
  expect(screen.queryByRole("link", { name: "Pedir vacinas" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Enviar vacinas e insumos" })).not.toBeInTheDocument();
  view.unmount();
  calls.list.mockClear();
  mount(<TransfersPage />, { ...session(), permissions: [] });
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(calls.list).not.toHaveBeenCalled();
});
it("auditoria apresenta campos novos e resolve nomes das unidades", async () => {
  const { describeChanges } = await import("@/features/admin/audit-changes");
  const rows = describeChanges(
    {
      number: 321,
      fromUnitId: unitId,
      toUnitId: id(2),
      saleUnitId: id(2),
      crossEntity: true,
      nfeKey: key(),
      temperature: 4.5,
      outOfRange: false,
      discrepancy: true,
      lines: [{ lotId: id(101), counted: 3, received: 0, expired: true, resolution: "lost" }],
      consumables: [{ consumableId: syringe.id, quantity: 2, resolution: "returned" }],
    },
    { units },
  );
  expect(rows).toContainEqual({ label: "Unidade da venda", value: "Ponta Verde" });
  expect(rows).toContainEqual({ label: "Unidade de origem", value: "Serraria" });
  expect(rows).toContainEqual({ label: "Temperatura da caixa (°C)", value: "4,5" });
  expect(rows.find((r) => r.label === "Lotes")?.value).toContain("Destino da diferença: Perda em trânsito");
  expect(rows.find((r) => r.label === "Insumos")?.value).toContain(
    "Quantidade: 2; Destino da diferença: Ficou na origem",
  );
});
it("preenche pedido da sugestão, ignora ids ausentes e não grava antes da confirmação", async () => {
  mount(<TransferCreatePage request initialSearch={`de=${units[1]!.id}&itens=${id(20)}:12,${id(999)}:2`} />);
  await screen.findByLabelText("Apresentação 1");
  expect(screen.getByLabelText("Origem")).toHaveValue(units[1]!.id);
  expect(screen.getByLabelText("Apresentação 1")).toHaveValue(id(20));
  expect(screen.getByLabelText("Doses 1")).toHaveValue(12);
  expect(screen.getByText(/Alguns valores da sugestão foram ignorados/)).toBeVisible();
  expect(calls.request).not.toHaveBeenCalled();
});
it("preenche lotes e destino do envio e preserva edição após mudança de parâmetros", async () => {
  const context = session();
  const view = mount(
    <TransferCreatePage
      initialSearch={`para=${units[1]!.id}&lotes=${balances[0]!.lot.id}:15,${balances[1]!.lot.id}:20`}
    />,
    context,
  );
  await screen.findByLabelText("Doses do lote 1");
  expect(screen.getByLabelText("Destino")).toHaveValue(units[1]!.id);
  expect(screen.getByLabelText("Lote 1")).toHaveValue(balances[0]!.lot.id);
  expect(screen.getByLabelText("Doses do lote 1")).toHaveValue(15);
  expect(screen.getByLabelText("Doses do lote 2")).toHaveValue(20);
  change("Doses do lote 1", "7");
  view.rerender(
    <SessionProvider session={context}>
      <TransferCreatePage initialSearch={`para=${units[2]!.id}&lotes=${balances[0]!.lot.id}:40`} />
    </SessionProvider>,
  );
  expect(screen.getByLabelText("Doses do lote 1")).toHaveValue(7);
  expect(calls.dispatchDirect).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------- insumos (ADR-0054 §12)

/** A nota com a vacina (item 1) e a seringa (item 2), para o navegador ler os itens. */
const noteXml = (accessKey = key()) =>
  new File(
    [
      `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe${accessKey}"><ide><mod>55</mod><serie>1</serie><nNF>1234</nNF><dhEmi>2026-12-01T09:00:00-03:00</dhEmi></ide><emit><CNPJ>55667788000186</CNPJ></emit><dest><CNPJ>11222333000181</CNPJ></dest><det nItem="1"><prod><xProd>VACINA SINTETICA</xProd><uCom>DOSE</uCom><qCom>9.0000</qCom><vProd>90.00</vProd></prod></det><det nItem="2"><prod><xProd>SERINGA 3ML C/100</xProd><uCom>CX</uCom><qCom>2.0000</qCom><vProd>20.00</vProd></prod></det><total><ICMSTot><vNF>110.00</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`,
    ],
    "nota.xml",
  );
const addSyringe = async (quantity: string) => {
  await click("Adicionar insumo");
  change("Insumo 1", syringe.id);
  change("Quantidade do insumo 1", quantity);
};
it("envia só insumos, sem temperatura, e confere o saldo antes", async () => {
  mount(<TransferCreatePage />);
  await screen.findByLabelText("Destino");
  change("Destino", id(2));
  expect(screen.getByLabelText("Temperatura da caixa na saída (°C)")).toBeVisible();
  await addSyringe("301");
  expect(screen.getByText("Saldo: 300 unidades.")).toBeVisible();
  expect(screen.queryByLabelText("Temperatura da caixa na saída (°C)")).not.toBeInTheDocument();
  expect(screen.getByText(/leva só os insumos e não pede temperatura/)).toBeVisible();
  expect(screen.queryByLabelText("Item da nota do insumo 1")).not.toBeInTheDocument();
  await click("Revisar envio");
  expect((await screen.findAllByText(/Passa do saldo: 300 unidades/)).length).toBeGreaterThan(0);
  change("Quantidade do insumo 1", "200");
  await click("Revisar envio");
  const modal = within(await screen.findByRole("dialog"));
  expect(modal.getByText("Seringa sintética · 200 unidades")).toBeVisible();
  expect(modal.queryByText(/Temperatura/)).not.toBeInTheDocument();
  await click("Confirmar envio");
  await waitFor(() =>
    expect(calls.dispatchDirect).toHaveBeenCalledWith(
      expect.objectContaining({
        toUnitId: id(2),
        lines: [],
        temperature: null,
        nfeKey: null,
        consumables: [{ consumableId: syringe.id, quantity: 200, noteItemNumber: null }],
      }),
    ),
  );
});
it("Matriz e Filial: cada insumo aponta o item da nota, e trocar a nota pede de novo", async () => {
  await dispatchForm();
  change("Destino", id(4));
  change("Temperatura da caixa na saída (°C)", "4");
  await addSyringe("200");
  const item = () => screen.getByLabelText("Item da nota do insumo 1");
  expect(item()).toBeDisabled();
  expect(screen.getByText("Envie o XML da nota para escolher o item.")).toBeVisible();
  calls.storeNfe.mockResolvedValue(storedNote());
  const send = (label: string, file: File) =>
    fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
  send("Enviar o XML da nota", noteXml());
  await waitFor(() => expect(item()).toBeEnabled());
  expect(within(item()).getByRole("option", { name: "2 · SERINGA 3ML C/100 · 2 CX" })).toBeInTheDocument();
  await click("Revisar envio");
  expect((await screen.findAllByText(/Escolha o item da nota que traz este insumo/)).length).toBeGreaterThan(0);
  change("Item da nota do insumo 1", "2");
  send("Trocar o XML da nota", noteXml());
  await waitFor(() => expect(item()).toHaveValue(""));
  change("Item da nota do insumo 1", "2");
  await click("Revisar envio");
  expect(within(await screen.findByRole("dialog")).getByText(/200 unidades · item 2 da nota/)).toBeVisible();
  await click("Confirmar envio");
  await waitFor(() =>
    expect(calls.dispatchDirect).toHaveBeenCalledWith(
      expect.objectContaining({
        nfeKey: key(),
        lines: [{ lotId: id(101), doses: 9 }],
        consumables: [{ consumableId: syringe.id, quantity: 200, noteItemNumber: 2 }],
      }),
    ),
  );
});
it("sem conseguir ler os itens do arquivo, a pessoa digita o número", async () => {
  await dispatchForm();
  change("Destino", id(4));
  change("Temperatura da caixa na saída (°C)", "4");
  await addSyringe("200");
  calls.storeNfe.mockResolvedValue(storedNote());
  sendXml();
  await screen.findByLabelText("Número do item na nota do insumo 1");
  change("Número do item na nota do insumo 1", "2");
  await click("Revisar envio");
  expect(within(await screen.findByRole("dialog")).getByText(/item 2 da nota/)).toBeVisible();
});
it("para outra empresa o insumo não vai, mesmo já escolhido", async () => {
  await dispatchForm();
  change("Temperatura da caixa na saída (°C)", "4");
  await addSyringe("10");
  change("Destino", id(3));
  expect(screen.getByText(/Para Unidade de outro CNPJ, vão só as vacinas/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Adicionar insumo" })).not.toBeInTheDocument();
  change("Chave da NF-e de transferência", key());
  await click("Revisar envio");
  await screen.findByRole("dialog");
  await click("Confirmar envio");
  await waitFor(() => expect(calls.dispatchDirect).toHaveBeenCalledWith(expect.objectContaining({ consumables: [] })));
});
it("recebe só insumos às cegas, sem temperatura", async () => {
  const t = transfer({
    lines: [],
    consumables: [sentSyringe({ quantitySent: null })],
    dispatchTemperature: null,
    can: { ...transfer().can, receive: true },
  });
  calls.get.mockResolvedValue(t);
  mount(<TransferPage id={t.id} />);
  await screen.findByRole("button", { name: "Receber insumos" });
  await click("Receber insumos");
  expect(screen.queryByText(/Enviado:|Lotes da transferência/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Temperatura da caixa na chegada (°C)")).not.toBeInTheDocument();
  await click("Confirmar recebimento");
  expect(calls.receive).not.toHaveBeenCalled();
  change("Contagem de Seringa sintética", "198");
  await click("Confirmar recebimento");
  await waitFor(() =>
    expect(calls.receive).toHaveBeenCalledWith(t.id, {
      version: 1,
      temperature: null,
      counts: [],
      consumables: [{ lineId: id(301), quantity: 198 }],
    }),
  );
});
it("a diferença do insumo aparece no detalhe e é resolvida por linha", async () => {
  const t = transfer({
    status: "discrepancy",
    lines: [],
    consumables: [sentSyringe({ quantityReceived: 198, noteItemNumber: 2 })],
    can: { ...transfer().can, resolve: true },
  });
  calls.get.mockResolvedValue(t);
  mount(<TransferPage id={t.id} />);
  expect(await screen.findByText("Em apuração: 2 unidades")).toBeVisible();
  expect(screen.getByText("Enviado: 200 unidades")).toBeVisible();
  expect(screen.getByText("Item 2 da nota")).toBeVisible();
  await click("Resolver a diferença");
  expect(screen.getByText("Diferença: 2 unidades")).toBeVisible();
  change("Destino da diferença de Seringa sintética", "lost");
  change("Motivo", "Caixa aberta na viagem");
  await click("Confirmar resolução");
  await waitFor(() =>
    expect(calls.resolve).toHaveBeenCalledWith(t.id, {
      version: 1,
      note: "Caixa aberta na viagem",
      lines: [],
      consumables: [{ lineId: id(301), resolution: "lost" }],
    }),
  );
});
it("lista e pendência contam os insumos, com ou sem lotes", async () => {
  calls.list.mockResolvedValue({
    items: [
      transfer({ consumables: [sentSyringe()] }),
      transfer({ id: id(11), number: 322, lines: [], consumables: [sentSyringe()] }),
    ],
    nextCursor: null,
  });
  const view = mount(<TransfersPage />);
  expect(await screen.findByText(/2 lotes · 174 doses/)).toBeVisible();
  expect(screen.getAllByText("1 insumo")).toHaveLength(2);
  expect(screen.queryByText(/0 lotes/)).not.toBeInTheDocument();
  view.unmount();
  calls.get.mockResolvedValue(
    branchTransfer({
      fiscalIssues: [
        { ...openIssue, doses: 5, consumables: 1 },
        { ...openIssue, id: id(71), kind: "lost", doses: 0, consumables: 2 },
      ],
    }),
  );
  mount(<TransferPage id={id(10)} />);
  expect(await screen.findByText("Envio cancelado depois da nota: 5 doses e 1 insumo")).toBeVisible();
  expect(screen.getByText("Perda em trânsito: 2 insumos")).toBeVisible();
});
