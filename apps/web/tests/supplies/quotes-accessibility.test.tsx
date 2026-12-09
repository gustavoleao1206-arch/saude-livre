import { createRequire } from "node:module";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QuoteCreatePage } from "@/features/purchases/quotes/create";
import { QuoteDetailPage } from "@/features/purchases/quotes/detail";
import { SessionProvider } from "@/lib/session/session-provider";
import { createPurchaseQuotesMock } from "@/mocks/supplies/purchase-quotes";
import { getMockSession } from "@/mocks/session";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (node: Element, options: object) => Promise<{ violations: unknown[] }>;
};
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
});
afterEach(() => document.documentElement.classList.remove("dark"));
it.each(["claro", "escuro"])(
  "formulário, comparação e diálogo acessíveis, foco preso e Escape no tema %s",
  async (theme) => {
    document.documentElement.classList.toggle("dark", theme === "escuro");
    const session = getMockSession("admin"),
      db = getSuppliesStore(session);
    const quote = await createPurchaseQuotesMock(session).create({
      unitId: session.activeUnitId!,
      items: [{ productId: db.products[0]!.id, packs: 2 }],
      supplierIds: [db.suppliers[0]!.id],
    });
    const options = { rules: { "color-contrast": { enabled: false } } };
    let view = render(
      <SessionProvider session={session}>
        <QuoteCreatePage />
      </SessionProvider>,
    );
    await screen.findByLabelText("Apresentação 1");
    expect((await axe.run(view.container, options)).violations).toEqual([]);
    cleanup();
    view = render(
      <SessionProvider session={session}>
        <QuoteDetailPage id={quote.id} />
      </SessionProvider>,
    );
    const trigger = await screen.findByRole("button", { name: /Registrar proposta de/ });
    expect((await axe.run(view.container, options)).violations).toEqual([]);
    await userEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    expect((await axe.run(dialog, options)).violations).toEqual([]);
    for (let i = 0; i < 12; i++) {
      await userEvent.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  },
);
