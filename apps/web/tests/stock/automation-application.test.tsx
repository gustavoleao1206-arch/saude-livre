import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { applicationsStore as db, resetApplicationsStore } from "@/mocks/applications/store";
import { ApplicationFlow } from "@/features/applications/flow";
import { installBrowserMocks } from "../browser-mocks";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/features/applications/data", async () => ({
  createApplicationsData: (await import("@/mocks/applications/data")).createApplicationsData,
}));
beforeAll(installBrowserMocks);
beforeEach(() => resetApplicationsStore());
it("lê apenas os lotes oferecidos e limpa seleção para lote fora da lista", async () => {
  render(
    <SessionProvider session={getMockSession("admin")}>
      <ApplicationFlow entitlement={db.entitlements[0]!} onClose={() => {}} />
    </SessionProvider>,
  );
  await screen.findByRole("heading", { name: "1. Pessoa e vacina" });
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Continuar" }));
  await user.click(
    within(screen.getByRole("group", { name: "Há impedimento identificado na triagem?" })).getByLabelText("Não"),
  );
  await user.click(
    within(screen.getByRole("group", { name: "Há condição que exige avaliação do profissional?" })).getByLabelText(
      "Não",
    ),
  );
  await user.click(screen.getByRole("button", { name: "Continuar" }));
  const field = screen.getByLabelText("Código do frasco ou da caixa"),
    lot = db.lots[1]!;
  fireEvent.change(field, { target: { value: `(10)${lot.lotNumber.toLowerCase()}(17)301231` } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(screen.getByLabelText("Lote", { selector: "select" })).toHaveValue(lot.lotId);
  expect(screen.getByText(/A validade do código .*Confira o frasco/)).toBeVisible();
  expect(screen.getByRole("checkbox", { name: /Conferi o lote/ })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Continuar" })).toBeDisabled();
  fireEvent.change(field, { target: { value: "FORA-DA-LISTA" } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(screen.getByLabelText("Lote", { selector: "select" })).toHaveValue("");
  expect(screen.getByText(/O lote FORA-DA-LISTA não está entre os lotes que podem ser aplicados/)).toBeVisible();
});
