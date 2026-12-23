import { createRequire } from "node:module";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { ProfessionalRegistry } from "@/features/applications/professional-registry";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { applicationsStore as db, resetApplicationsStore } from "@/mocks/applications/store";
import { installBrowserMocks } from "../browser-mocks";
const calls = vi.hoisted(() => ({ save: vi.fn(), read: vi.fn() }));
vi.mock("@/features/applications/data", async () => {
  const mock = await import("@/mocks/applications/data");
  return {
    createApplicationsData: (session: C.SessionContext) => {
      const api = mock.createApplicationsData(session);
      return {
        ...api,
        professionalRegistry: (id: string) => {
          calls.read(id);
          return api.professionalRegistry(id);
        },
        setProfessionalRegistry: (id: string, input: C.ProfessionalRegistryUpdateRequest) => {
          calls.save(input);
          return api.setProfessionalRegistry(id, input);
        },
      };
    },
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetApplicationsStore();
  vi.clearAllMocks();
  db.registries[getMockSession().user.id]!.cnsHint = "••• •••• •••• ••34";
});
const mount = (session = getMockSession()) =>
  render(
    <SessionProvider session={session}>
      <ProfessionalRegistry userId={session.user.id} />
    </SessionProvider>,
  );
it("mantém CNS intocado, troca com validação e descarta o número após salvar", async () => {
  const user = userEvent.setup();
  mount();
  await screen.findByText("••• •••• •••• ••34");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  expect(calls.save.mock.calls[0]![0].registry).not.toHaveProperty("cns");
  await user.click(screen.getByRole("button", { name: "Trocar" }));
  await user.type(screen.getByLabelText("CNS do vacinador (opcional)", { selector: "input" }), "123");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  expect(calls.save).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("CNS do vacinador (opcional)", { selector: "input" })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await user.clear(screen.getByLabelText("CNS do vacinador (opcional)", { selector: "input" }));
  // Número sintético aceito pelo algoritmo; nunca dado de uma pessoa real.
  const synthetic = "700000000000005";
  expect(C.CnsSchema.safeParse(synthetic).success).toBe(true);
  await user.type(screen.getByLabelText("CNS do vacinador (opcional)", { selector: "input" }), synthetic);
  expect(screen.getByLabelText("CNS do vacinador (opcional)", { selector: "input" })).toHaveValue(
    C.formatCns(synthetic),
  );
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await screen.findByText(C.maskCns(synthetic));
  expect(calls.save.mock.calls[1]![0].registry.cns).toBe(synthetic);
  expect(document.body.textContent).not.toContain(synthetic);
  expect(db.registries[getMockSession().user.id]).not.toHaveProperty("cns");
  await user.click(screen.getByRole("button", { name: "Trocar" }));
  expect(screen.getByLabelText("CNS do vacinador (opcional)", { selector: "input" })).toHaveValue("");
});
it("remove somente ao salvar e permite desistir da remoção", async () => {
  const user = userEvent.setup();
  mount();
  await screen.findByText("••• •••• •••• ••34");
  await user.click(screen.getByRole("button", { name: "Remover" }));
  expect(calls.save).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Manter CNS anterior" }));
  await screen.findByText("••• •••• •••• ••34");
  await user.click(screen.getByRole("button", { name: "Remover" }));
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() =>
    expect(calls.save).toHaveBeenCalledWith(
      expect.objectContaining({ registry: expect.objectContaining({ cns: null }) }),
    ),
  );
  expect(db.registries[getMockSession().user.id]!.cnsHint).toBeNull();
});
it("não lê o registro sem permissão", () => {
  const session = getMockSession();
  session.permissions = [];
  mount(session);
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(calls.read).not.toHaveBeenCalled();
});
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (el: Element, options: object) => Promise<{ violations: unknown[] }>;
};
it("CNS salvo e edição passam no axe estrutural", async () => {
  const { container } = mount();
  await screen.findByText("••• •••• •••• ••34");
  const options = {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] },
    rules: { "color-contrast": { enabled: false } },
  };
  expect((await axe.run(container, options)).violations).toEqual([]);
  await userEvent.setup().click(screen.getByRole("button", { name: "Trocar" }));
  expect((await axe.run(container, options)).violations).toEqual([]);
});
