import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { createSuppliersMock } from "@/mocks/supplies/suppliers";
import * as data from "@/features/suppliers/data";
import { SupplierForm, SuppliersPage } from "@/features/suppliers/suppliers";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  router.replace.mockClear();
  window.history.replaceState(null, "", "/fornecedores");
});
const session = () => getMockSession();
function mount(page = false, s = session()) {
  return render(
    <SessionProvider session={s}>
      {page ? <SuppliersPage /> : <SupplierForm onSaved={vi.fn()} onReload={vi.fn()} />}
    </SessionProvider>,
  );
}
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
function validCnpj(base: string) {
  let value = base;
  for (const weights of [
    [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
    [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
  ]) {
    const rest = weights.reduce((sum, weight, i) => sum + Number(value[i]) * weight, 0) % 11;
    value += rest < 2 ? "0" : String(11 - rest);
  }
  return value;
}
it("CNPJ cadastrado aponta para o fornecedor e impede duplicação", async () => {
  const supplier = await createSuppliersMock(session()).get(supplyId(201));
  mount();
  change("CNPJ", supplier.cnpj);
  expect(await screen.findByText(/Este fornecedor já está cadastrado:/)).toBeVisible();
  expect(screen.getByRole("link", { name: supplier.corporateName })).toHaveAttribute(
    "href",
    `/fornecedores/${supplier.id}`,
  );
  expect(screen.getByRole("button", { name: "Salvar" })).toBeDisabled();
  change("CNPJ", "123");
  await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" })).toBeEnabled());
});
it("consulta uma vez por CNPJ, preenche nomes e preserva o editado", async () => {
  const api = createSuppliersMock(session());
  const lookup = vi.spyOn(api, "lookupCnpj");
  vi.spyOn(data, "createSuppliersData").mockReturnValue(api);
  mount();
  change("Razão social", "Nome escolhido pela pessoa");
  change("CNPJ", "12345678000195");
  await screen.findByText(C.CNPJ_LOOKUP_SOURCE_LABELS.simulated);
  expect(screen.getByLabelText("Razão social")).toHaveValue("Nome escolhido pela pessoa");
  expect(screen.getByLabelText("Nome fantasia")).toHaveValue("SIMULADA 0001");
  expect(screen.getByText("preenchido pela Receita")).toBeVisible();
  expect(screen.getByText("MACEIO / AL")).toBeVisible();
  change("CNPJ", "1234567800019");
  change("CNPJ", "12345678000195");
  expect(lookup).toHaveBeenCalledTimes(1);
});
it.each([
  ["001234560001", "legal_entity.receita_not_found"],
  ["991234560001", "legal_entity.receita_unavailable"],
] as const)("erro da Receita %s permite continuar digitando", async (base, error) => {
  mount();
  change("CNPJ", validCnpj(base));
  expect(await screen.findByText(C.problemCodeInfo(error).message)).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" })).toBeEnabled());
  change("Razão social", "Fornecedor manual");
  expect(screen.getByLabelText("Razão social")).toHaveValue("Fornecedor manual");
});
it("avisa situação e limite 429 com espera", async () => {
  const api = createSuppliersMock(session());
  const response = await api.lookupCnpj("12345678000195");
  const lookup = vi
    .spyOn(api, "lookupCnpj")
    .mockResolvedValue({ ...response, receita: { ...response.receita!, status: "BAIXADA" } });
  vi.spyOn(data, "createSuppliersData").mockReturnValue(api);
  mount();
  change("CNPJ", "12345678000195");
  expect(await screen.findByText("Na Receita, a situação deste CNPJ é BAIXADA.")).toBeVisible();
  lookup.mockRejectedValue(
    new ProblemError(problemFromCode("supplier.cnpj_lookup_limit_reached", { retryAfterSeconds: 120 })),
  );
  await userEvent.click(screen.getByRole("button", { name: "Buscar pelo CNPJ" }));
  expect(await screen.findByText("Tente de novo em 2 minutos.")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" })).toBeEnabled());
});
it("resposta atrasada não altera outro CNPJ nem nome digitado durante a consulta", async () => {
  const api = createSuppliersMock(session());
  const response = await api.lookupCnpj("12345678000195");
  let resolve!: (r: C.SupplierCnpjLookup) => void;
  vi.spyOn(api, "lookupCnpj").mockReturnValue(
    new Promise((r) => {
      resolve = r;
    }),
  );
  vi.spyOn(data, "createSuppliersData").mockReturnValue(api);
  mount();
  change("CNPJ", "12345678000195");
  change("Razão social", "Nome durante a consulta");
  change("CNPJ", "123");
  resolve(response);
  await waitFor(() => expect(screen.queryByText("Consultando o CNPJ…")).not.toBeInTheDocument());
  expect(screen.getByLabelText("Razão social")).toHaveValue("Nome durante a consulta");
  expect(screen.getByLabelText("Nome fantasia")).toHaveValue("");
});
it.each(["12345678000195", "invalido"])("URL abre criação e valida CNPJ %s; fechar limpa parâmetros", async (cnpj) => {
  window.history.replaceState(null, "", `/fornecedores?novo=1&cnpj=${cnpj}&situacao=ativa`);
  mount(true);
  await screen.findByRole("dialog", { name: "Novo fornecedor" });
  if (cnpj === "invalido") expect(screen.getByLabelText("CNPJ")).toHaveValue("");
  else {
    expect(screen.getByLabelText("CNPJ")).toHaveValue(C.formatCnpj(cnpj));
    await screen.findAllByText("preenchido pela Receita");
  }
  await userEvent.keyboard("{Escape}");
  expect(router.replace).toHaveBeenCalledWith("/fornecedores?situacao=ativa", { scroll: false });
});
it("URL não abre criação e busca não aparece sem gestão de fornecedores", async () => {
  window.history.replaceState(null, "", "/fornecedores?novo=1&cnpj=12345678000195");
  const s = session();
  s.networkPermissions = s.networkPermissions.filter((p) => p !== "suppliers.manage");
  mount(true, s);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Buscar pelo CNPJ" })).not.toBeInTheDocument();
});
it("salvar o fornecedor pré-preenchido limpa os parâmetros", async () => {
  window.history.replaceState(null, "", "/fornecedores?novo=1&cnpj=12345678000195");
  mount(true);
  await screen.findByRole("dialog");
  await waitFor(() => expect(screen.getByLabelText("Razão social")).toHaveValue("EMPRESA SIMULADA 0001 LTDA"));
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/fornecedores", { scroll: false }));
});
