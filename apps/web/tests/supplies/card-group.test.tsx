import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { CatalogPage, VaccineForm } from "@/features/catalog/catalog";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createCatalogMock } from "@/mocks/supplies/catalog";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const update = vi.hoisted(() => vi.fn());
vi.mock("@/features/catalog/data", async () => ({
  createCatalogData: (session: C.SessionContext) => {
    const api = createCatalogMock(session);
    return {
      ...api,
      updateVaccine: (id: string, input: C.VaccineUpdateRequest) => {
        update(input);
        return api.updateVaccine(id, input);
      },
    };
  },
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  update.mockClear();
});
it("cadastra e edita a linha, volta para Outras vacinas e mostra o valor na lista", async () => {
  render(
    <SessionProvider session={getMockSession()}>
      <CatalogPage />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Nova vacina" }));
  await user.type(screen.getByLabelText("Nome da vacina"), "Vacina cartão sintética");
  expect(screen.getByLabelText("Linha no cartão de vacinas")).toHaveValue("");
  await user.selectOptions(screen.getByLabelText("Linha no cartão de vacinas"), "hexa_penta");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Vacina salva com sucesso.");
  const row = (await screen.findByText("Vacina cartão sintética")).closest("li")!;
  expect(within(row).getByText("Linha no cartão de vacinas: Hexavalente / Pentavalente")).toBeVisible();
  await user.click(within(row).getByRole("button", { name: /Editar/ }));
  expect(screen.getByLabelText("Linha no cartão de vacinas")).toHaveValue("hexa_penta");
  await user.selectOptions(screen.getByLabelText("Linha no cartão de vacinas"), "hepatitis_b");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Linha no cartão de vacinas: Hepatite B");
  expect(update).toHaveBeenLastCalledWith({ version: 1, cardGroup: "hepatitis_b" });
  await user.click(screen.getByRole("button", { name: "Editar Vacina cartão sintética" }));
  await user.selectOptions(screen.getByLabelText("Linha no cartão de vacinas"), "");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Linha no cartão de vacinas: Outras vacinas");
  expect(update).toHaveBeenLastCalledWith({ version: 2, cardGroup: null });
  expect(
    getSuppliesStore(getMockSession()).vaccines.find((v) => v.name === "Vacina cartão sintética")?.cardGroup,
  ).toBeNull();
});
it("não envia cardGroup quando só o nome muda", async () => {
  const vaccine = getSuppliesStore(getMockSession()).vaccines[0]!;
  render(
    <SessionProvider session={getMockSession()}>
      <VaccineForm vaccine={vaccine} onSaved={vi.fn()} onReload={vi.fn()} />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Nome da vacina"), " editada");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Alterações salvas com sucesso.");
  expect(update).toHaveBeenCalledWith({ version: 1, name: "Influenza sintética editada" });
});
it("cadastra e edita Também conta para, exclui a linha principal e não reenvia coberturas inalteradas", async () => {
  render(
    <SessionProvider session={getMockSession()}>
      <CatalogPage />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Nova vacina" }));
  await user.type(screen.getByLabelText("Nome da vacina"), "Combinada de teste");
  await user.selectOptions(screen.getByLabelText("Linha no cartão de vacinas"), "mmr");
  expect(screen.queryByRole("checkbox", { name: C.VACCINE_CARD_GROUP_LABELS.mmr })).not.toBeInTheDocument();
  await user.click(screen.getByRole("checkbox", { name: "Varicela" }));
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Vacina salva com sucesso.");
  let row = (await screen.findByText("Combinada de teste")).closest("li")!;
  expect(within(row).getByText("Também conta para: Varicela")).toBeVisible();
  await user.click(within(row).getByRole("button", { name: /Editar/ }));
  expect(screen.getByRole("checkbox", { name: "Varicela" })).toBeChecked();
  await user.type(screen.getByLabelText("Nome da vacina"), " editada");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Combinada de teste editada");
  expect(update).toHaveBeenLastCalledWith({ version: 1, name: "Combinada de teste editada" });
  row = screen.getByText("Combinada de teste editada").closest("li")!;
  await user.click(within(row).getByRole("button", { name: /Editar/ }));
  await user.click(screen.getByRole("checkbox", { name: "Hepatite B" }));
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Também conta para: Varicela, Hepatite B");
  expect(update).toHaveBeenLastCalledWith({ version: 2, alsoCovers: ["varicella", "hepatitis_b"] });
  await user.click(screen.getByRole("button", { name: "Editar Combinada de teste editada" }));
  await user.selectOptions(screen.getByLabelText("Linha no cartão de vacinas"), "varicella");
  expect(screen.queryByRole("checkbox", { name: "Varicela" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Também conta para: Hepatite B");
  expect(update).toHaveBeenLastCalledWith({ version: 3, cardGroup: "varicella", alsoCovers: ["hepatitis_b"] });
});
