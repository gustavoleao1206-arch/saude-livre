import { createRequire } from "node:module";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { CatalogPage, ProductForm, VaccineForm } from "@/features/catalog/catalog";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { createCatalogMock } from "@/mocks/supplies/catalog";
import { installBrowserMocks } from "../browser-mocks";
import type { ReactNode } from "react";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
});
const mount = (node: ReactNode) => render(<SessionProvider session={getMockSession()}>{node}</SessionProvider>);
const noop = () => {};
async function choose(user: ReturnType<typeof userEvent.setup>, field: string, code: string) {
  await user.click(screen.getByRole("combobox", { name: field }));
  await user.click(screen.getByRole("option", { name: code ? new RegExp(`^${code} —`) : "Sem código" }));
}
it("busca somente códigos ativos, cria vacina e limpa código na edição", async () => {
  const user = userEvent.setup();
  const saved = vi.fn();
  const view = mount(<VaccineForm onSaved={saved} onReload={noop} />);
  await user.type(screen.getByLabelText("Nome da vacina"), "Vacina sintética RNDS");
  await user.click(screen.getByRole("combobox", { name: "Código no SI-PNI (RNDS)" }));
  for (const item of C.RNDS_IMMUNOBIOLOGICALS.filter((i) => i.inactive)) {
    expect(screen.queryByRole("option", { name: new RegExp(`^${item.code} —`) })).not.toBeInTheDocument();
  }
  await user.type(screen.getByRole("combobox", { name: "Buscar código no si-pni (rnds)" }), "hepatite B");
  await user.click(screen.getByRole("option", { name: /^9 —/ }));
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  const vaccine = getSuppliesStore(getMockSession()).vaccines.find((v) => v.name === "Vacina sintética RNDS")!;
  expect(vaccine.sipniCode).toBe("9");
  view.unmount();
  mount(<VaccineForm vaccine={vaccine} onSaved={saved} onReload={noop} />);
  await choose(user, "Código no SI-PNI (RNDS)", "");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(vaccine.sipniCode).toBeNull());
});
it("grava código próprio e fabricante na apresentação em uso, permitindo limpar", async () => {
  const user = userEvent.setup();
  const saved = vi.fn();
  const db = getSuppliesStore(getMockSession());
  const product = db.products[0]!;
  const view = mount(<ProductForm product={product} vaccines={db.vaccines} onSaved={saved} onReload={noop} />);
  await choose(user, "Código no SI-PNI desta apresentação", "9");
  await choose(user, "Fabricante na RNDS", C.RNDS_MANUFACTURERS[0]!.code);
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(product.sipniCode).toBe("9");
  expect(product.rndsManufacturerCode).toBe(C.RNDS_MANUFACTURERS[0]!.code);
  view.unmount();
  mount(<ProductForm product={product} vaccines={db.vaccines} onSaved={saved} onReload={noop} />);
  await choose(user, "Código no SI-PNI desta apresentação", "");
  await choose(user, "Fabricante na RNDS", "");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(product.rndsManufacturerCode).toBeNull());
  expect(product.sipniCode).toBeNull();
});
it("cria apresentação com códigos e o mock devolve nulo quando omitidos", async () => {
  const db = getSuppliesStore(getMockSession());
  const api = createCatalogMock(getMockSession());
  const input = {
    vaccineId: db.vaccines[0]!.id,
    manufacturer: "Fabricante sintético",
    tradeName: "Apresentação RNDS",
    anvisaRegistration: "1234567890123",
    dosesPerVial: 1,
    vialsPerPack: 1,
    storageMinC: 2,
    storageMaxC: 8,
  };
  const without = await api.createProduct(input);
  expect(without.sipniCode).toBeNull();
  expect(without.rndsManufacturerCode).toBeNull();
  const user = userEvent.setup();
  const saved = vi.fn();
  mount(<ProductForm vaccines={db.vaccines} onSaved={saved} onReload={noop} />);
  await user.selectOptions(screen.getByLabelText("Vacina"), input.vaccineId);
  await user.type(screen.getByLabelText("Fabricante", { exact: true }), input.manufacturer);
  await user.type(screen.getByLabelText("Nome comercial"), input.tradeName);
  await user.type(screen.getByLabelText("Registro ANVISA"), input.anvisaRegistration);
  await choose(user, "Código no SI-PNI desta apresentação", "9");
  await choose(user, "Fabricante na RNDS", C.RNDS_MANUFACTURERS[0]!.code);
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(db.products.at(-1)).toMatchObject({ sipniCode: "9", rndsManufacturerCode: C.RNDS_MANUFACTURERS[0]!.code });
});
it("lista código herdado e avisos de código e fabricante ausentes", async () => {
  const db = getSuppliesStore(getMockSession());
  db.vaccines[0]!.sipniCode = "33";
  const user = userEvent.setup();
  mount(<CatalogPage />);
  await screen.findByText("Influenza sintética");
  expect(screen.getAllByText("Sem código do SI-PNI").length).toBeGreaterThan(0);
  await user.click(screen.getByRole("tab", { name: "Apresentações" }));
  const product = (await screen.findByRole("heading", { name: "Apresentação sintética 1" })).closest("li")!;
  expect(within(product).getByText("SI-PNI: 33 (da vacina)")).toBeVisible();
  expect(within(product).getByText("Sem fabricante na RNDS")).toBeVisible();
});
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (el: Element, options: object) => Promise<{ violations: unknown[] }>;
};
it.each(["vaccine", "product"])("%s e busca passam no axe estrutural", async (kind) => {
  const db = getSuppliesStore(getMockSession());
  const { container } = mount(
    kind === "vaccine" ? (
      <VaccineForm onSaved={noop} onReload={noop} />
    ) : (
      <ProductForm vaccines={db.vaccines} onSaved={noop} onReload={noop} />
    ),
  );
  const options = {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] },
    rules: { "color-contrast": { enabled: false } },
  };
  expect((await axe.run(container, options)).violations).toEqual([]);
  await userEvent
    .setup()
    .click(
      screen.getByRole("combobox", { name: kind === "vaccine" ? "Código no SI-PNI (RNDS)" : "Fabricante na RNDS" }),
    );
  expect((await axe.run(document.body, options)).violations).toEqual([]);
});
