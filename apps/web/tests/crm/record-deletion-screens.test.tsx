import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { CrmHistoryPage } from "@/features/crm/history";
import * as data from "@/features/crm/data";
import { installBrowserMocks } from "../browser-mocks";
import { firstContact, reset } from "./fixtures";
vi.mock("@/features/crm/data", async () => ({ createCrmData: (await import("@/mocks/crm/data")).createCrmMock }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/crm/historico",
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-27T13:00:00Z"));
});
async function setup(outcome: C.CrmContactOutcome = "no_answer", mode = "author") {
  const { api, input, session } = await firstContact("purchased", outcome);
  const contact = await api.registerContact(input);
  if (mode === "expired") vi.spyOn(Date, "now").mockReturnValue(Date.parse(contact.created.at) + 86400001);
  if (mode === "other") session.user = { ...session.user, id: session.units[0]!.id };
  if (mode === "denied") session.permissions = session.permissions.filter((p) => p !== "crm.contact");
  if (mode === "voided") await api.voidContact(contact.id, { reason: "duplicate" });
  const save = vi.spyOn(api, "voidContact"),
    history = vi.spyOn(api, "history");
  vi.spyOn(data, "createCrmData").mockReturnValue(api);
  render(
    <SessionProvider session={session}>
      <CrmHistoryPage />
    </SessionProvider>,
  );
  await userEvent.click(await screen.findByRole("button", { name: /^Ações:/ }));
  return { contact, save, history };
}
it("autor no prazo anula com motivo fechado e vê selo, motivo e carimbo", async () => {
  const { contact, save } = await setup();
  expect(screen.queryByRole("menuitem", { name: "Alterar" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("menuitem", { name: "Excluir" }));
  expect(await screen.findByRole("dialog", { name: "Excluir este registro de contato?" })).toBeVisible();
  expect(screen.getByRole("radiogroup", { name: "Motivo da anulação" })).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  for (const reason of C.CRM_CONTACT_VOID_REASONS)
    expect(screen.getByRole("radio", { name: C.CRM_CONTACT_VOID_REASON_LABELS[reason] })).toBeVisible();
  await userEvent.click(screen.getByRole("radio", { name: C.CRM_CONTACT_VOID_REASON_LABELS.duplicate }));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  expect(await screen.findByText("Anulado", { exact: true })).toBeVisible();
  expect(save).toHaveBeenCalledExactlyOnceWith(contact.id, { reason: "duplicate" });
  expect(screen.getByText("Registro em dobro")).toBeVisible();
  expect(screen.getByText(/Anulado por .* em/)).toBeVisible();
});
it("avisa que opted_out não restaura a autorização", async () => {
  await setup("opted_out");
  await userEvent.click(screen.getByRole("menuitem", { name: "Excluir" }));
  expect(await screen.findByRole("dialog")).toHaveAccessibleDescription(
    expect.stringContaining("A autorização retirada não volta: só o titular autoriza de novo."),
  );
});
it.each(["expired", "other", "denied", "voided"])("bloqueio %s tem motivo textual associado", async (mode) => {
  const { save } = await setup("no_answer", mode);
  const item = screen.getByRole("menuitem", { name: "Excluir" });
  expect(item).toHaveAttribute("aria-disabled", "true");
  expect(item).toHaveAccessibleDescription(
    mode === "voided"
      ? "Registro já anulado."
      : mode === "denied"
        ? "Sem permissão para registrar contatos."
        : "Passadas 24 horas, ou num registro de outra pessoa, só o Gerente anula.",
  );
  await userEvent.click(item);
  expect(save).not.toHaveBeenCalled();
});
it("crm.void_not_allowed fica no diálogo e recarrega o histórico", async () => {
  const { save, history } = await setup();
  save.mockRejectedValue(new ProblemError(problemFromCode("crm.void_not_allowed")));
  await userEvent.click(screen.getByRole("menuitem", { name: "Excluir" }));
  await userEvent.click(await screen.findByRole("radio", { name: "Registro em dobro" }));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("crm.void_not_allowed").message);
  expect(screen.getByRole("dialog")).toBeVisible();
  await waitFor(() => expect(history.mock.calls.length).toBeGreaterThan(1));
});
