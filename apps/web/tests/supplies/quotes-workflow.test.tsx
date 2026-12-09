import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { QuoteCreatePage } from "@/features/purchases/quotes/create";
import { QuoteDetailPage } from "@/features/purchases/quotes/detail";
import { QuoteListPage } from "@/features/purchases/quotes/list";
import * as facade from "@/features/purchases/quotes-data";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createPurchaseQuotesMock } from "@/mocks/supplies/purchase-quotes";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";
const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
const session = getMockSession("admin");
const mount = (node: ReactNode) => render(<SessionProvider session={session}>{node}</SessionProvider>);
const change = (name: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
const click = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  nav.push.mockReset();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-12-09T15:00:00Z";
});
function fixture() {
  const db = getSuppliesStore(session);
  const products = db.products.filter((p) => p.status === "active").slice(0, 2);
  const suppliers = db.suppliers.filter((s) => s.status === "active").slice(0, 3);
  const api = createPurchaseQuotesMock(session);
  vi.spyOn(facade, "createPurchaseQuotesData").mockReturnValue(api);
  return { products, suppliers, api };
}
async function seed() {
  const f = fixture();
  const quote = await f.api.create({
    unitId: session.activeUnitId!,
    title: "Reposição sintética",
    respondBy: "2026-12-20",
    items: f.products.map((p) => ({ productId: p.id, packs: 2 })),
    supplierIds: f.suppliers.map((s) => s.id),
  });
  return { ...f, quote };
}
it("cria pelo catálogo ativo, valida prazo passado no campo e no resumo focado, e abre o detalhe", async () => {
  const { products, suppliers, api } = fixture();
  const create = vi.spyOn(api, "create");
  mount(<QuoteCreatePage />);
  await screen.findByLabelText("Apresentação 1");
  change("Apresentação 1", products[0]!.id);
  change("Embalagens 1", "3");
  change("Título", "Compra de dezembro");
  fireEvent.click(screen.getByLabelText(suppliers[0]!.tradeName ?? suppliers[0]!.corporateName));
  change("Prazo de resposta", "2026-12-01");
  await click("Criar cotação");
  const alert = (await screen.findAllByRole("alert")).find((e) => e.tabIndex === -1)!;
  await waitFor(() => expect(alert).toHaveFocus());
  expect(screen.getByLabelText("Prazo de resposta")).toHaveAttribute("aria-invalid", "true");
  expect(nav.push).not.toHaveBeenCalled();
  change("Prazo de resposta", "2026-12-20");
  await click("Criar cotação");
  await waitFor(() => expect(nav.push).toHaveBeenCalledWith(expect.stringMatching(/^\/compras\/cotacoes\//)));
  expect(create).toHaveBeenLastCalledWith(
    expect.objectContaining({ items: [{ productId: products[0]!.id, packs: 3 }], supplierIds: [suppliers[0]!.id] }),
  );
});
it("registra duas propostas e um não cotou, compara, preenche atalhos e confirma rascunhos com links", async () => {
  const { api, quote } = await seed();
  const orders = vi.spyOn(api, "placeOrders");
  mount(<QuoteDetailPage id={quote.id} />);
  await screen.findByRole("button", { name: `Registrar proposta de ${quote.suppliers[0]!.supplierName}` });
  for (let index = 0; index < 3; index++) {
    await click(`Registrar proposta de ${quote.suppliers[index]!.supplierName}`);
    const dialog = screen.getByRole("dialog");
    if (index === 2) fireEvent.change(within(dialog).getByLabelText("Resposta"), { target: { value: "declined" } });
    else {
      for (const [i, item] of quote.items.entries())
        fireEvent.change(within(dialog).getByLabelText(`${item.tradeName} — preço da embalagem (R$)`), {
          target: { value: index === i ? "10,1234" : "30,00" },
        });
      expect(within(dialog).getAllByText(/Total: R\$/)).toHaveLength(2);
      fireEvent.change(within(dialog).getByLabelText("Frete (R$)"), { target: { value: "5,00" } });
      fireEvent.change(within(dialog).getByLabelText("Validade da proposta"), { target: { value: "2026-12-31" } });
    }
    await userEvent.click(within(dialog).getByRole("button", { name: "Salvar proposta" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await screen.findByRole("button", { name: `Registrar proposta de ${quote.suppliers[index]!.supplierName}` });
  }
  expect(screen.getByText("Não cotou", { exact: true })).toBeVisible();
  expect(screen.getAllByText("Menor preço")).toHaveLength(2);
  await click(/Tudo com /);
  const complete = (await api.get(quote.id)).comparison.cheapestCompleteSupplierId;
  for (const item of quote.items)
    expect(screen.getByLabelText(`Fornecedor para ${item.tradeName}`)).toHaveValue(complete);
  expect(orders).not.toHaveBeenCalled();
  await click("Menor preço de cada item");
  expect(screen.getByLabelText(`Fornecedor para ${quote.items[0]!.tradeName}`)).toHaveValue(
    quote.suppliers[0]!.supplierId,
  );
  expect(screen.getByLabelText(`Fornecedor para ${quote.items[1]!.tradeName}`)).toHaveValue(
    quote.suppliers[1]!.supplierId,
  );
  await click("Gerar rascunhos dos pedidos");
  expect(screen.getByRole("dialog")).toHaveTextContent("Serão criados 2 pedidos");
  expect(screen.getByRole("dialog")).toHaveTextContent("nada é enviado ao fornecedor");
  expect(orders).not.toHaveBeenCalled();
  await click("Confirmar e gerar rascunhos");
  await screen.findByRole("heading", { name: "Pedidos gerados" });
  const saved = await api.get(quote.id);
  expect(saved.orders).toHaveLength(2);
  for (const order of saved.orders)
    expect(screen.getByRole("link", { name: `Pedido #${order.number}` })).toHaveAttribute(
      "href",
      `/compras/${order.id}`,
    );
  expect(screen.queryByRole("button", { name: /Registrar proposta/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancelar cotação" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Baixar planilha (CSV)" })).toBeVisible();
});
it("proposta vencida permanece visível e não pode ser escolhida nem pelo atalho", async () => {
  const { api, quote } = await seed();
  await api.registerResponse(quote.id, quote.suppliers[0]!.supplierId, {
    version: quote.version,
    status: "responded",
    prices: quote.items.map((i) => ({ itemId: i.id, packPrice: "1" })),
    validUntil: "2026-12-01",
  });
  mount(<QuoteDetailPage id={quote.id} />);
  await screen.findAllByText("Vencida", { exact: false });
  expect(screen.getAllByText("Vencida — fora da escolha")).toHaveLength(2);
  for (const i of quote.items)
    expect(
      within(screen.getByLabelText(`Fornecedor para ${i.tradeName}`)).queryByRole("option", {
        name: quote.suppliers[0]!.supplierName,
      }),
    ).not.toBeInTheDocument();
  await click("Menor preço de cada item");
  expect(screen.getByRole("button", { name: "Gerar rascunhos dos pedidos" })).toBeDisabled();
});
it("recarrega após conflito de versão sem repetir a gravação e permite cancelar com motivo", async () => {
  const { api, quote } = await seed();
  mount(<QuoteDetailPage id={quote.id} />);
  await screen.findByRole("button", { name: "Cancelar cotação" });
  await api.registerResponse(quote.id, quote.suppliers[1]!.supplierId, { version: quote.version, status: "declined" });
  const save = vi.spyOn(api, "registerResponse");
  await click(`Registrar proposta de ${quote.suppliers[0]!.supplierName}`);
  change("Resposta", "declined");
  await click("Salvar proposta");
  await screen.findByText(/A cotação foi alterada por outra pessoa/);
  expect(save).toHaveBeenCalledOnce();
  await screen.findByRole("button", { name: "Cancelar cotação" });
  await click("Cancelar cotação");
  change("Motivo do cancelamento", "Reposição adiada");
  await click("Confirmar cancelamento");
  await screen.findByText(/Motivo: Reposição adiada/);
  expect(screen.queryByRole("button", { name: /Registrar proposta/ })).not.toBeInTheDocument();
});
it("exporta CSV sem custos e imprime somente itens, embalagens e doses", async () => {
  const { quote } = await seed();
  let exported: Blob | undefined;
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: vi.fn((blob: Blob) => {
        exported = blob;
        return "blob:cotacao";
      }),
      revokeObjectURL: vi.fn(),
    }),
  );
  const anchor = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  mount(<QuoteDetailPage id={quote.id} />);
  await screen.findByRole("button", { name: "Baixar planilha (CSV)" });
  await click("Baixar planilha (CSV)");
  expect(exported?.type).toBe("text/csv;charset=utf-8");
  const csv = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(exported!);
  });
  expect(csv).toContain("Doses por embalagem;Embalagens;Doses");
  expect(csv).not.toContain("Último custo");
  expect(anchor.mock.instances[0]).toHaveAttribute("download", `cotacao-${quote.number}.csv`);
  await click("Imprimir");
  expect(print).toHaveBeenCalledOnce();
  const printable = document.querySelector(".quote-print")!;
  expect(printable).toHaveTextContent("Doses por embalagem");
  expect(printable).not.toHaveTextContent("R$");
});
it("lista situação, respostas e paginação pelo cursor", async () => {
  const { api, quote } = await seed();
  const first = (await api.list({})).items[0]!;
  const list = vi
    .spyOn(api, "list")
    .mockResolvedValueOnce({ items: [first], nextCursor: "pagina-2" })
    .mockResolvedValueOnce({ items: [{ ...first, id: crypto.randomUUID(), number: 2 }], nextCursor: null });
  mount(<QuoteListPage />);
  await screen.findByText("0 de 3 responderam");
  await click("Carregar mais");
  await waitFor(() =>
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: "pagina-2", limit: 25 })),
  );
  expect(screen.getByRole("link", { name: `#${quote.number} · Reposição sintética` })).toBeVisible();
  list.mockResolvedValue({ items: [], nextCursor: null });
  change("Situação", "cancelled");
  await waitFor(() =>
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ status: "cancelled", cursor: undefined })),
  );
});
