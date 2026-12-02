import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { TitleDetailPage, TitlesPage } from "@/features/finance/titles";
import * as financeData from "@/features/finance/data";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { intercompanyClosing, intercompanyEntities } from "@/mocks/intercompany/fixtures";
import { installBrowserMocks } from "../../browser-mocks";
import { admin, cid, reset } from "../../commerce/fixtures";
vi.mock("@/features/finance/intercompany-data", () => ({ createIntercompanyData: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/financeiro", useRouter: () => ({ push: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
});
it.each(["payable", "receivable"] as const)(
  "título %s do acerto não oferece alteração nem exclusão na lista ou detalhe",
  async (direction) => {
    const session = admin();
    const api = createFinanceMock(session);
    const title = C.FinanceTitleSchema.parse({
      ...(await api.title(cid(1042))),
      direction,
      origin: "intercompany",
      description: "Acerto entre CNPJs · demonstração",
      intercompanyClosingId: intercompanyClosing.id,
      counterparty: {
        kind: "legal_entity",
        id: intercompanyEntities[1]!.legalEntityId,
        name: intercompanyEntities[1]!.name,
      },
      created: null,
    });
    vi.spyOn(api, "title").mockResolvedValue(title);
    vi.spyOn(api, "titles").mockResolvedValue({ items: [title], nextCursor: null });
    vi.spyOn(financeData, "createFinanceData").mockReturnValue(api);
    const { unmount } = render(
      <SessionProvider session={session}>
        <TitlesPage direction={direction} />
      </SessionProvider>,
    );
    await screen.findByText(title.description);
    expect(screen.queryByRole("button", { name: `Ações: ${title.description}` })).not.toBeInTheDocument();
    unmount();
    render(
      <SessionProvider session={session}>
        <TitleDetailPage id={title.id} />
      </SessionProvider>,
    );
    expect(await screen.findByRole("link", { name: "Ver o acerto" })).toHaveAttribute(
      "href",
      "/financeiro/acerto-entre-cnpjs",
    );
    expect(screen.queryByRole("button", { name: "Alterar" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Excluir|Cancelar/ })).not.toBeInTheDocument();
  },
);
