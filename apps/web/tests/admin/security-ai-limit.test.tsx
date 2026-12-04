import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { adminStore, resetAdminStore } from "@/mocks/admin/store";
import { createDocumentReadingData } from "@/features/finance/document-reading-data";
import { SecurityForm } from "@/features/admin/settings/security";
import { installBrowserMocks } from "../browser-mocks";
const fake = vi.hoisted(() => ({ read: vi.fn(), status: vi.fn() }));
vi.mock("@/features/finance/document-reading-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/finance/document-reading-data")>()),
  createDocumentReadingData: vi.fn(() => fake),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/features/admin/data", async () => ({
  createAdminData: (await import("@/mocks/admin/data")).createAdminData,
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetAdminStore();
  fake.status.mockReset();
  fake.status.mockResolvedValue({ aiEnabled: false, monthlyLimit: 300, usedThisMonth: 4, estimatedCostUsd: "0.20" });
});
function mount(session = getMockSession()) {
  return render(
    <SessionProvider session={session}>
      <SecurityForm defaults={adminStore.settings} />
    </SessionProvider>,
  );
}
it("campo mensal tem faixa, ajuda, uso e estado da IA; zero salva", async () => {
  mount();
  const field = screen.getByLabelText("Leituras por IA por mês na rede");
  expect(field).toHaveAttribute("min", "0");
  expect(field).toHaveAttribute("max", "10000");
  expect(screen.getByText(/Leituras de fotos e PDFs escaneados com inteligência artificial/)).toBeVisible();
  expect(await screen.findByText("Neste mês: 4 de 300 (cerca de US$ 0,20).")).toBeVisible();
  expect(screen.getByText("A leitura por inteligência artificial não está ligada neste servidor.")).toBeVisible();
  fireEvent.change(field, { target: { value: "0" } });
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Alterações salvas.");
  expect(adminStore.settings.documentAiReadsPerMonth).toBe(0);
});
it("recusa limite acima de 10.000", async () => {
  mount();
  fireEvent.change(screen.getByLabelText("Leituras por IA por mês na rede"), { target: { value: "10001" } });
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Leituras por IA por mês na rede")).toHaveAttribute("aria-invalid", "true"),
  );
  expect(adminStore.settings.documentAiReadsPerMonth).toBe(300);
});
it("não consulta status sem finance.write em nenhuma unidade", () => {
  const s = getMockSession();
  s.permissions = s.permissions.filter((p) => p !== "finance.write");
  s.networkPermissions = s.networkPermissions.filter((p) => p !== "finance.write");
  s.units = s.units.map((u) => ({ ...u, permissions: u.permissions?.filter((p) => p !== "finance.write") }));
  mount(s);
  expect(fake.status).not.toHaveBeenCalled();
});
it("consulta com permissão em outra unidade; falha é silenciosa", async () => {
  const s = getMockSession();
  s.permissions = s.permissions.filter((p) => p !== "finance.write");
  s.networkPermissions = s.networkPermissions.filter((p) => p !== "finance.write");
  s.units = s.units.map((u) => ({ ...u, permissions: [] }));
  s.units[1] = { ...s.units[1]!, permissions: ["finance.write"] };
  fake.status.mockRejectedValue(new Error("falha"));
  mount(s);
  await waitFor(() => expect(fake.status).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("button", { name: "Salvar" })).toBeEnabled();
  expect(createDocumentReadingData).toHaveBeenLastCalledWith(expect.objectContaining({ activeUnitId: s.units[1]!.id }));
});
