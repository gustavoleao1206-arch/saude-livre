import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { createPurchasesMock } from "@/mocks/supplies/purchases";
import { createSuppliersMock } from "@/mocks/supplies/suppliers";
import * as purchasesData from "@/features/purchases/data";
import * as suppliersData from "@/features/suppliers/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { PurchasesPage } from "@/features/purchases/list";
import { PurchaseFormPage } from "@/features/purchases/form";
import { PurchaseDetailPage } from "@/features/purchases/detail";
import { SupplierDetailPage } from "@/features/suppliers/suppliers";
import { ListState, useCursor, useLoad } from "@/features/purchases/shared";
import { installBrowserMocks } from "../browser-mocks";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T01:30:00Z";
});
const session = getMockSession();
const wrap = (node: ReactNode) => <SessionProvider session={session}>{node}</SessionProvider>;
const failure = () => new ProblemError(problemFromCode("internal_error"));
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
it("total acima do limite não derruba o formulário e bloqueia o envio até corrigir", async () => {
  const api = createPurchasesMock(session);
  const create = vi.spyOn(api, "create");
  vi.spyOn(purchasesData, "createPurchasesData").mockReturnValue(api);
  render(wrap(<PurchaseFormPage />));
  const user = userEvent.setup();
  // O seletor aparece antes das opções: espera a opção carregar (corrida vista na CI sob carga).
  const choose = async (label: string, value: string) => {
    const select = await screen.findByLabelText(label);
    await waitFor(() => expect(select.querySelector(`option[value="${value}"]`)).not.toBeNull());
    await user.selectOptions(select, value);
  };
  await choose("Fornecedor", supplyId(201));
  await choose("Apresentação do item 1", supplyId(101));
  fireEvent.change(screen.getByLabelText("Embalagens do item 1"), { target: { value: "100000" } });
  fireEvent.change(screen.getByLabelText("Preço por embalagem do item 1"), { target: { value: "100.000.000,00" } });
  expect(screen.getByText("Total do pedido: —")).toBeVisible();
  expect(
    screen.getByText("Total acima do máximo aceito (R$ 999.999.999.999,99): reduza as quantidades ou os preços"),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Criar pedido" })).toBeDisabled();
  fireEvent.submit(screen.getByRole("button", { name: "Criar pedido" }).closest("form")!);
  expect(create).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Embalagens do item 1"), { target: { value: "1" } });
  expect(screen.getByText("Total do pedido: R$ 100.000.000,00")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Criar pedido" })).toBeEnabled());
});
it("troca de filtro limpa itens e cursor durante carregamento e depois da falha", async () => {
  const api = createPurchasesMock(session);
  const original = api.list;
  const pending = deferred<C.PurchaseOrderPage>();
  vi.spyOn(api, "list").mockImplementation((q) => (q.status ? pending.promise : original({ ...q, limit: 1 })));
  vi.spyOn(purchasesData, "createPurchasesData").mockReturnValue(api);
  render(wrap(<PurchasesPage />));
  await screen.findByRole("link", { name: "Pedido 8" });
  expect(screen.getByRole("button", { name: "Carregar mais" })).toBeVisible();
  await userEvent.setup().selectOptions(screen.getByLabelText("Situação"), "draft");
  expect(screen.getByText("Carregando registros…")).toBeVisible();
  expect(screen.queryByRole("link", { name: /Pedido \d/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Carregar mais" })).not.toBeInTheDocument();
  await act(async () => pending.reject(failure()));
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.getByText("0 registros carregados")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Carregar mais" })).not.toBeInTheDocument();
});
it.each(["detail", "form"])("troca de id em %s nunca mantém pedido anterior nem ações após falha", async (kind) => {
  const api = createPurchasesMock(session);
  const original = api.get;
  const pending = deferred<C.PurchaseOrder>();
  vi.spyOn(api, "get").mockImplementation((id) => (id === supplyId(999) ? pending.promise : original(id)));
  vi.spyOn(purchasesData, "createPurchasesData").mockReturnValue(api);
  const page = (id: string) => wrap(kind === "detail" ? <PurchaseDetailPage id={id} /> : <PurchaseFormPage id={id} />);
  const view = render(page(supplyId(301)));
  await screen.findByRole("button", { name: kind === "detail" ? "Submeter para aprovação" : "Salvar rascunho" });
  view.rerender(page(supplyId(999)));
  expect(screen.getByText("Carregando pedido…")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Pedido 1" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Submeter para aprovação|Salvar rascunho/ })).not.toBeInTheDocument();
  await act(async () => pending.reject(failure()));
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Submeter para aprovação|Salvar rascunho/ })).not.toBeInTheDocument();
});
it.each(["detail", "form", "list"])("compras %s usa fornecedor sem contato e prefere nome fantasia", async (kind) => {
  const seller = getSuppliesStore(session).suppliers[0]!;
  seller.tradeName = "Fornecedor Fantasia";
  if (kind === "form") seller.status = "inactive";
  const api = createSuppliersMock(session);
  const get = vi.spyOn(api, "get");
  const list = vi.spyOn(api, "list");
  vi.spyOn(suppliersData, "createSuppliersData").mockReturnValue(api);
  render(
    wrap(
      kind === "detail" ? (
        <PurchaseDetailPage id={supplyId(301)} />
      ) : kind === "form" ? (
        <PurchaseFormPage id={supplyId(301)} />
      ) : (
        <PurchasesPage />
      ),
    ),
  );
  if (kind === "detail") {
    expect(await screen.findByText("Fornecedor Fantasia")).toBeVisible();
  } else {
    await screen.findByRole("option", {
      name: kind === "form" ? "Fornecedor Fantasia (desativado)" : "Fornecedor Fantasia",
    });
  }
  if (kind === "form") expect(list).toHaveBeenCalledWith({ q: seller.cnpj, limit: 5 });
  if (kind === "form") {
    expect(screen.getByText("Fornecedor desativado: reative-o ou escolha outro")).toBeVisible();
  }
  expect(get).not.toHaveBeenCalled();
});
it("resultado existe vazio antes da ação; clique sem foco no botão usa mensagem como destino", async () => {
  const view = render(wrap(<SupplierDetailPage id={supplyId(201)} />));
  const edit = await screen.findByRole("button", { name: "Alterar" });
  const result = view.container.querySelector("[data-supply-result]")!;
  expect(result).toHaveAttribute("role", "status");
  expect(result).toBeEmptyDOMElement();
  document.body.focus();
  expect(document.activeElement).toBe(document.body);
  fireEvent.click(edit);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Razão social"), " atualizado");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByRole("heading", { name: "Distribuidora Sintética 1 atualizado" });
  expect(result).toHaveTextContent("Fornecedor atualizado com sucesso.");
  await waitFor(() => expect(result).toHaveFocus());
});
it.each([true, false])("recarga que remove o controle respeita o foco definido pela tela (%s)", async (directed) => {
  const pending = deferred<boolean>();
  const load = () => pending.promise;
  function Probe() {
    const { data } = useLoad(load);
    return (
      <>
        <h1>Novo agendamento</h1>
        {data ? (
          <button
            key="novo"
            ref={(button) => {
              if (directed) button?.focus();
            }}
          >
            Cadastrar nova pessoa
          </button>
        ) : (
          <button key="cancelar">Cancelar</button>
        )}
      </>
    );
  }
  render(<Probe />);
  screen.getByRole("button", { name: "Cancelar" }).focus();
  await act(async () => pending.resolve(true));
  const destination = directed
    ? screen.getByRole("button", { name: "Cadastrar nova pessoa" })
    : screen.getByRole("heading");
  expect(destination).toHaveFocus();
});
it("fechar diálogo cuja origem é body devolve foco ao título", async () => {
  render(wrap(<SupplierDetailPage id={supplyId(201)} />));
  fireEvent.click(await screen.findByRole("button", { name: "Alterar" }));
  await userEvent.setup().keyboard("{Escape}");
  await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());
});
it.each(["load", "cursor"])("recarga da mesma consulta em %s conserva dados mesmo se falhar", async (kind) => {
  const pending = deferred<{ items: { id: string }[]; nextCursor: string | null }>();
  const loader = vi
    .fn()
    .mockResolvedValueOnce({ items: [{ id: "anterior" }], nextCursor: "cursor-anterior" })
    .mockReturnValue(pending.promise);
  function Probe() {
    const callback = useCallback(() => loader(), []);
    const load = useLoad<{ items: { id: string }[]; nextCursor: string | null }>(callback);
    return (
      <>
        <span>{load.data?.items[0]?.id}</span>
        <button onClick={load.reload}>Recarregar</button>
        {load.loading && <p>Carregando</p>}
        {!!load.error && <p role="alert">Falha</p>}
      </>
    );
  }
  function CursorProbe() {
    const list = useCursor<{ id: string }>(useCallback(() => loader(), []));
    return (
      <>
        <span>{list.items[0]?.id}</span>
        <button onClick={list.reload}>Atualizar</button>
        <ListState list={list} />
      </>
    );
  }
  render(kind === "load" ? <Probe /> : <CursorProbe />);
  await screen.findByText("anterior");
  await userEvent.setup().click(screen.getByRole("button", { name: kind === "load" ? "Recarregar" : "Atualizar" }));
  expect(screen.getByText("anterior")).toBeVisible();
  expect(screen.getByText(kind === "load" ? "Carregando" : "Carregando registros…")).toBeVisible();
  await act(async () => pending.reject(failure()));
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.getByText("anterior")).toBeVisible();
  if (kind === "cursor") expect(screen.getByRole("button", { name: "Carregar mais" })).toBeVisible();
});
