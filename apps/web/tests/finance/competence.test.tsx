import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionProvider } from "@/lib/session/session-provider";
import { TitleDetailPage } from "@/features/finance/titles";
import * as financeData from "@/features/finance/data";
import { createAccountingMock, getAccountingStore, resetAccountingStore } from "@/mocks/accounting/data";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { installBrowserMocks } from "../browser-mocks";
import { admin, cid, reset } from "../commerce/fixtures";

vi.mock("next/navigation", () => ({ usePathname: () => "/financeiro", useRouter: () => ({ push: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
});

/** Uma despesa já paga, sem documento: a situação que o fechamento contábil cobra. */
async function paid() {
  const api = createFinanceMock(admin());
  const { items } = await api.categories({});
  const { id, version } = await api.createPaidTitle({
    unitId: admin().activeUnitId!,
    description: "Conta de luz",
    categoryId: items.find((c) => c.direction === "expense")!.id,
    counterparty: { kind: "other", name: "Energia Exemplo" },
    documentNumber: null,
    amount: "1.00",
    accountId: cid(200),
    settledOn: "2026-11-14",
    competence: null,
  });
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(api);
  return { api, id, version };
}
const mount = (id: string) =>
  render(
    <SessionProvider session={admin()}>
      <TitleDetailPage id={id} />
    </SessionProvider>,
  );

it("despesa paga: informa o documento que faltava e a competência, e mais nada", async () => {
  const { api, id, version } = await paid();
  expect((await api.title(id)).competence).toBe("2026-11");
  const update = vi.spyOn(api, "updateTitle");
  mount(id);
  expect(await screen.findByText("novembro de 2026")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Informar documento ou competência" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByLabelText(/^Valor/)).not.toBeInTheDocument();
  await userEvent.click(dialog.getByRole("checkbox"));
  await userEvent.click(dialog.getByRole("button", { name: "Salvar" }));
  expect(dialog.getAllByText(/Nenhuma alteração para salvar/)[0]).toBeVisible();
  expect(update).not.toHaveBeenCalled();
  await userEvent.type(dialog.getByLabelText("Número do documento"), "FAT-9");
  fireEvent.change(dialog.getByLabelText("Mês de competência"), { target: { value: "2026-10" } });
  await userEvent.click(dialog.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(update).toHaveBeenCalledWith(id, { version, competence: "2026-10", documentNumber: "FAT-9" });
  expect(await screen.findByText("outubro de 2026")).toBeVisible();
  expect(screen.getByText("FAT-9")).toBeVisible();
  // Com o documento gravado, sobra só a competência.
  await userEvent.click(screen.getByRole("button", { name: "Mudar a competência" }));
  expect(within(screen.getByRole("dialog")).queryByLabelText("Número do documento")).not.toBeInTheDocument();
});

it("a API fictícia recusa trocar o documento ou a categoria depois da baixa", async () => {
  const { api, id, version } = await paid();
  await api.updateTitle(id, { version, documentNumber: "FAT-9" });
  await expect(api.updateTitle(id, { version: version + 1, documentNumber: "FAT-10" })).rejects.toMatchObject({
    code: "finance.invalid_transition",
  });
  await expect(api.updateTitle(id, { version: version + 1, description: "Outra" })).rejects.toMatchObject({
    code: "finance.invalid_transition",
  });
});

it("mês fechado no Contábil: a competência da conta só muda depois de reabrir", async () => {
  resetAccountingStore();
  const { id } = await paid();
  getAccountingStore(admin()).closings.push({
    id: cid(990),
    month: "2026-11",
    closed: { at: "2026-12-01T12:00:00Z", userId: admin().user.id, name: admin().user.name },
    note: null,
    entries: 1,
    warnings: [],
    reopened: null,
  });
  expect((await createAccountingMock(admin()).closings()).closings).toHaveLength(1);
  mount(id);
  await userEvent.click(await screen.findByRole("button", { name: "Informar documento ou competência" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/a competência só muda depois de reabrir o mês/)).toBeVisible();
  fireEvent.change(dialog.getByLabelText("Mês de competência"), { target: { value: "2026-12" } });
  await userEvent.click(dialog.getByRole("checkbox"));
  await userEvent.click(dialog.getByRole("button", { name: "Salvar" }));
  expect((await dialog.findAllByText(/O Contábil já fechou este mês/))[0]).toBeVisible();
  resetAccountingStore();
});
