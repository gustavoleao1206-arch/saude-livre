// Catálogo fiscal (ADR-0054 §10): a classificação da apresentação, os dados fiscais do fornecedor e a nota que os sugere.
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { CatalogPage } from "@/features/catalog/catalog";
import { SupplierDetailPage, SupplierForm } from "@/features/suppliers/suppliers";
import { SessionProvider } from "@/lib/session/session-provider";
import { getNfeStore } from "@/mocks/fiscal/nfe-store";
import { getMockSession } from "@/mocks/session";
import { createCatalogMock } from "@/mocks/supplies/catalog";
import { resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { createSuppliersMock } from "@/mocks/supplies/suppliers";
import { installBrowserMocks } from "../browser-mocks";
import { selectRecordAction } from "../components/record-action-test-utils";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
});
const session = () => getMockSession();
const mount = (page: React.ReactNode) => render(<SessionProvider session={session()}>{page}</SessionProvider>);

/** Só os campos que a sugestão lê; a nota inteira é coberta nos testes das notas de entrada. */
function note(number: number, issuedOn: string, over: { gtin?: string; regime?: string | null } = {}) {
  getNfeStore(session()).notes.push({
    xml: "",
    unitId: session().activeUnitId!,
    note: {
      number,
      issuedOn,
      issuer: { cnpj: "55667788000186", name: "Emitente Sintético Ltda" },
      issuerState: "PE",
      issuerStateRegistration: "240000000",
      issuerTaxRegime: over.regime === undefined ? "3" : over.regime,
      items: [{ gtin: over.gtin ?? "07891234567895", ncm: "30024120", cest: null, ibsCbs: { classCode: "200009" } }],
    } as unknown as C.NfeDocumentDetail,
  });
}
async function openProduct() {
  mount(<CatalogPage />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("tab", { name: "Apresentações" }));
  const title = await screen.findByRole("heading", { name: "Apresentação sintética 1" });
  const row = title.closest("li")!;
  return { user, row: within(row) };
}
const dialog = async () => within(await screen.findByRole("dialog"));

it("mostra que falta o NCM e preenche pela última nota, sem gravar antes de salvar", async () => {
  note(40, "2026-10-01");
  note(41, "2026-11-20");
  const { user, row } = await openProduct();
  expect(row.getByText("Falta o NCM")).toBeVisible();

  await selectRecordAction("Alterar", "Ações: Apresentação sintética 1");
  const form = await dialog();
  expect(await form.findByText(/Nota nº 41, de 20\/11\/2026 \(Emitente Sintético Ltda\)/)).toHaveTextContent(
    "NCM 3002.41.20, classificação 200009.",
  );
  fireEvent.change(form.getByLabelText("CEST"), { target: { value: "13.004.00" } });
  await user.click(form.getByRole("button", { name: "Usar os dados da nota" }));
  expect(form.getByLabelText("NCM")).toHaveValue("3002.41.20");
  // A nota não traz o CEST: o que a pessoa digitou fica.
  expect(form.getByLabelText("CEST")).toHaveValue("13.004.00");
  expect(form.getByText("Campos preenchidos. Confira e salve.")).toBeVisible();
  expect(form.queryByRole("button", { name: "Usar os dados da nota" })).toBeNull();
  const api = createCatalogMock(session());
  expect((await api.getProduct(supplyId(101))).ncm).toBeNull();

  await user.click(form.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await api.getProduct(supplyId(101))).toMatchObject({
    ncm: "30024120",
    cest: "1300400",
    taxClassCode: "200009",
  });
  const saved = within((await screen.findByRole("heading", { name: "Apresentação sintética 1" })).closest("li")!);
  expect(await saved.findByText("3002.41.20")).toBeVisible();
  expect(saved.queryByText("Falta o NCM")).toBeNull();
});

it("recusa o NCM incompleto e não oferece nota de outro GTIN", async () => {
  note(50, "2026-11-20", { gtin: "07890000000000" });
  const { user } = await openProduct();
  await selectRecordAction("Alterar", "Ações: Apresentação sintética 1");
  const form = await dialog();
  fireEvent.change(form.getByLabelText("NCM"), { target: { value: "3002.41" } });
  await user.click(form.getByRole("button", { name: "Salvar" }));
  expect(await form.findByText("O NCM tem 8 dígitos")).toBeVisible();
  expect(form.queryByRole("button", { name: "Usar os dados da nota" })).toBeNull();
});

it("o fornecedor recebe UF, inscrição estadual e regime da nota e os mostra no detalhe", async () => {
  note(60, "2026-11-20");
  mount(<SupplierDetailPage id={supplyId(201)} />);
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Distribuidora Sintética 1" });
  await user.click(screen.getByRole("button", { name: "Alterar" }));
  const form = await dialog();
  expect(await form.findByText(/UF PE, inscrição estadual 240000000, Regime normal\./)).toBeVisible();
  await user.click(form.getByRole("button", { name: "Usar os dados da nota" }));
  expect(form.getByLabelText("Regime tributário")).toHaveValue("3");
  await user.click(form.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await screen.findByText("Regime normal")).toBeVisible();
  expect(await createSuppliersMock(session()).get(supplyId(201))).toMatchObject({
    uf: "PE",
    stateRegistration: "240000000",
    taxRegime: "3",
  });
});

it("no cadastro novo, a UF vem da consulta do CNPJ e não há nota a sugerir", async () => {
  mount(<SupplierForm onSaved={vi.fn()} onReload={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("CNPJ"), { target: { value: "12345678000195" } });
  await waitFor(() => expect(screen.getByLabelText("UF")).toHaveValue("AL"));
  expect(screen.queryByRole("button", { name: "Usar os dados da nota" })).toBeNull();
});
