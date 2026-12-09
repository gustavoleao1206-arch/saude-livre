import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionProvider } from "@/lib/session/session-provider";
import { MinimumsPage } from "@/features/stock/operations";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import * as facade from "@/features/stock/data";
import { installBrowserMocks } from "../browser-mocks";
import { selectRecordAction } from "../components/record-action-test-utils";
import { admin, unitId } from "./fixtures";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
});
function mount(api = createStockMock(admin())) {
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  render(
    <SessionProvider session={admin()}>
      <MinimumsPage />
    </SessionProvider>,
  );
  return api;
}
it("valida ideal e máximo no campo correto, inclusive depois de uma linha sem mínimo", async () => {
  const api = mount();
  const items = (await api.minimums({ unitId })).items;
  const first = items[0]!,
    second = items[1]!;
  await screen.findByLabelText(`${second.vaccineName} — ideal em doses`);
  for (const field of ["mínimo", "ideal", "máximo"])
    fireEvent.change(screen.getByLabelText(`${first.vaccineName} — ${field} em doses`), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText(`${second.vaccineName} — mínimo em doses`), { target: { value: "20" } });
  fireEvent.change(screen.getByLabelText(`${second.vaccineName} — ideal em doses`), { target: { value: "10" } });
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(await screen.findByText("O ideal não pode ficar abaixo do mínimo")).toBeVisible();
  expect(screen.getByLabelText(`${second.vaccineName} — ideal em doses`)).toHaveAttribute("aria-invalid", "true");
  fireEvent.change(screen.getByLabelText(`${second.vaccineName} — ideal em doses`), { target: { value: "30" } });
  fireEvent.change(screen.getByLabelText(`${second.vaccineName} — máximo em doses`), { target: { value: "25" } });
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(await screen.findByText("O máximo não pode ficar abaixo do mínimo nem do ideal")).toBeVisible();
});
it("pede mínimo quando há ideal sem mínimo e não envia", async () => {
  const api = mount(),
    spy = vi.spyOn(api, "updateMinimums");
  const item = (await api.minimums({ unitId })).items[0]!;
  const field = await screen.findByLabelText(`${item.vaccineName} — mínimo em doses`);
  fireEvent.change(field, { target: { value: "" } });
  fireEvent.change(screen.getByLabelText(`${item.vaccineName} — ideal em doses`), { target: { value: "30" } });
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(await screen.findByText("Informe o mínimo para definir ideal ou máximo")).toBeVisible();
  expect(spy).not.toHaveBeenCalled();
});
it("remover zera só a vacina escolhida e preserva os três valores das outras", async () => {
  const api = createStockMock(admin());
  const original = await api.minimums({ unitId });
  const values = original.items.map((m, i) => ({
    vaccineId: m.vaccineId,
    minDoses: 10 + i,
    idealDoses: 20 + i,
    maxDoses: 40 + i,
  }));
  await api.updateMinimums({ unitId, minimums: values });
  const spy = vi.spyOn(api, "updateMinimums");
  mount(api);
  await screen.findByLabelText(`${original.items[0]!.vaccineName} — mínimo em doses`);
  await selectRecordAction("Excluir", `Ações: ${original.items[0]!.vaccineName}`);
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  await waitFor(() =>
    expect(spy).toHaveBeenCalledWith({
      unitId,
      minimums: values.map((m, i) => (i === 0 ? { ...m, minDoses: 0, idealDoses: null, maxDoses: null } : m)),
    }),
  );
});
it("prazo informado exibe a conta e copia sugestões sem gravar antes de Salvar", async () => {
  const api = createStockMock(admin());
  const save = vi.spyOn(api, "updateMinimums");
  const expected = await api.minimumSuggestions({ unitId, leadTimeDays: 10, leadTimeOverride: "true" });
  const item = expected.items.find((i) => i.state === "ok")!;
  mount(api);
  fireEvent.change(await screen.findByLabelText("Prazo de entrega informado (dias, opcional)"), {
    target: { value: "10" },
  });
  fireEvent.click(screen.getByLabelText("Usar este prazo para todas as vacinas"));
  await screen.findByRole("button", { name: `Usar a sugestão de ${item.vaccineName}` });
  fireEvent.click(screen.getByLabelText(`Ver a conta de ${item.vaccineName}`));
  expect(screen.getAllByText(/Segurança = z × √/).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("button", { name: `Usar a sugestão de ${item.vaccineName}` }));
  expect(screen.getByLabelText(`${item.vaccineName} — mínimo em doses`)).toHaveValue(item.suggested!.minimum);
  expect(screen.getByLabelText(`${item.vaccineName} — ideal em doses`)).toHaveValue(item.suggested!.ideal);
  expect(screen.getByLabelText(`${item.vaccineName} — máximo em doses`)).toHaveValue(item.suggested!.maximum);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Usar todas as sugestões" }));
  expect(save).not.toHaveBeenCalled();
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
});
it("canApply falso mantém a sugestão somente para leitura mesmo com permissão na sessão", async () => {
  const api = createStockMock(admin());
  const data = await api.minimumSuggestions({ unitId, leadTimeDays: 10 });
  vi.spyOn(api, "minimumSuggestions").mockResolvedValue({ ...data, canApply: false });
  mount(api);
  await screen.findByText("Sugestão do sistema");
  await screen.findAllByText(/Sugerido: mínimo/);
  expect(screen.queryByRole("button", { name: /Usar a sugestão/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Usar todas as sugestões" })).not.toBeInTheDocument();
});
