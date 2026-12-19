import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import * as facade from "@/features/fiscal/data";
import { FiscalDetailPage } from "@/features/fiscal/detail";
import { FiscalListPage } from "@/features/fiscal/list";
import { SaleFiscalSection } from "@/features/fiscal/sale-section";
import { FiscalSettingsPage } from "@/features/fiscal/settings";
import { createFiscalMock, processFiscalQueue } from "@/mocks/fiscal/data";
import { resetApplicationsStore } from "@/mocks/applications/store";
import { createSalesMock } from "@/mocks/commerce/sales";
import { installBrowserMocks } from "../browser-mocks";
import { cid, payer, reception } from "../commerce/fixtures";
import { setupPackage } from "../packages/fixtures";
import { applyDose, reverseDose } from "../support/doses";
import { admin, settingsInput, setup } from "./fixtures";

/** ADR-0055 §4: cada CNPJ escolhe se a nota do pacote sai no pagamento ou em cada dose aplicada. */

vi.mock("next/navigation", () => ({
  usePathname: () => "/fiscal/configuracao",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  setup();
  resetApplicationsStore();
  window.history.replaceState(null, "", "/fiscal/configuracao");
});
const mount = (node: ReactNode, session = admin()) =>
  render(<SessionProvider session={session}>{node}</SessionProvider>);
const entity = () => admin().units.find((u) => u.id === admin().activeUnitId)!.legalEntityId;
const brl = (value: string) =>
  new RegExp(
    new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" })
      .format(Number(value))
      .replaceAll(/[.$]/g, "\\$&")
      .replaceAll(/\s/g, "\\s"),
  );

async function timing(packageNoteTiming: C.FiscalPackageNoteTiming) {
  const api = createFiscalMock(admin());
  const { version } = (await api.settings()).items.find((s) => s.legalEntityId === entity())!;
  await api.updateSettings(entity(), {
    ...settingsInput,
    version,
    establishment: C.FiscalEstablishmentUpdateSchema.parse({ packageNoteTiming }),
  });
  return api;
}
/** Um pacote de três doses (R$ 80,00 cada) e, opcionalmente, um serviço na mesma venda, quitados em dinheiro. */
async function soldPackage(withService = true) {
  const { pack } = await setupPackage();
  const sales = createSalesMock(reception());
  const draft = await sales.create({
    unitId: admin().activeUnitId!,
    payerPersonId: payer().id,
    items: [
      { itemKind: "package", itemId: pack.id, beneficiaryPersonId: payer().id, quantity: 1 },
      ...(withService ? [{ itemKind: "service" as const, itemId: cid(500), quantity: 1 }] : []),
    ],
  });
  const confirmed = await sales.confirm(draft.id, { version: draft.version });
  const pay = () => sales.pay(confirmed.id, { method: "cash", amount: confirmed.total, tendered: "1000" });
  const doses = (await sales.entitlements({ unitId: confirmed.unitId, saleId: confirmed.id })).items;
  return { sale: confirmed, pay, doses, reload: () => sales.get(confirmed.id) };
}
const region = async () => within((await screen.findByRole("heading", { name: "Nota fiscal" })).closest("section")!);

describe("a escolha do CNPJ", () => {
  it("começa no pagamento, explica a dose aplicada e vale só para as vendas quitadas depois", async () => {
    const before = await timing("payment").then(() => soldPackage(false));
    await before.pay();
    const api = createFiscalMock(admin());
    const settings = api.settings;
    vi.spyOn(api, "settings").mockImplementation(async () => ({
      items: (await settings()).items.filter((s) => s.legalEntityId === entity()),
    }));
    const update = vi.spyOn(api, "updateSettings");
    vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
    mount(<FiscalSettingsPage />);
    const field = await screen.findByLabelText("Nota do pacote");
    expect(field).toHaveValue("payment");
    expect(field).toHaveAccessibleDescription(/Vale para as vendas quitadas a partir da mudança/);
    expect(screen.getByText(/Uma nota da venda inteira/)).toBeVisible();
    await userEvent.selectOptions(field, "application");
    expect(screen.getByText(/cada dose do pacote entra na fila quando é aplicada/)).toBeVisible();
    expect(screen.getByText(/o sistema ainda não emite o documento dele/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
    await screen.findByText(/Configuração de .* salva/);
    expect(update.mock.calls[0]![1].establishment).toMatchObject({ packageNoteTiming: "application" });
    expect((await api.saleNotes(before.sale.id)).timing).toBe("payment");
  });
});

describe("a venda com a nota por dose", () => {
  it("separa os itens fora do pacote, mostra cada dose aplicada e conta as que faltam", async () => {
    const api = await timing("application");
    const { pay, doses, reload } = await soldPackage();
    await pay();
    applyDose(doses[0]!.id, "2026-11-14T16:00:00Z");
    const sale = await reload();
    const view = mount(<SaleFiscalSection sale={sale} />);
    const section = await region();
    await section.findByText("Nesta venda, o pacote tem uma nota em cada dose aplicada.");
    const rows = section.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Itens fora do pacote");
    expect(rows[1]).toHaveTextContent(`${doses[0]!.vaccineName} · aplicada em 14/11/2026`);
    expect(rows[1]).toHaveTextContent(brl("80.00"));
    expect(section.getByText(/^2 doses ainda não foram aplicadas/)).toBeVisible();

    await userEvent.click(section.getByRole("button", { name: /^Visualizar prévia da nota da dose/ }));
    const dialog = within(await screen.findByRole("dialog", { name: "Prévia da nota da dose" }));
    await userEvent.click(await dialog.findByRole("button", { name: "Emitir nota fiscal" }));
    expect(screen.getByText(/Pôr a nota desta dose na fila/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Confirmar emissão" }));
    await screen.findByText("Nota adicionada à fila de emissão.");
    await waitFor(async () => {
      const { items } = await api.documents({ unitId: sale.unitId, saleId: sale.id });
      expect(items.map((d) => [d.amount, d.dose?.entitlementId])).toEqual([["80.00", doses[0]!.id]]);
    });
    await userEvent.keyboard("{Escape}");
    expect(await section.findByRole("link", { name: /^Abrir nota: / })).toBeVisible();
    // Só falta a nota dos itens fora do pacote.
    expect(section.getAllByText("Sem nota na fila.")).toHaveLength(1);
    view.unmount();

    // No pagamento, a venda com pacote segue com uma nota só.
    setup();
    await timing("payment");
    const whole = await soldPackage();
    await whole.pay();
    mount(<SaleFiscalSection sale={await whole.reload()} />);
    expect(await screen.findByText("Esta venda ainda não tem nota fiscal válida.")).toBeVisible();
    expect(screen.queryByText(/uma nota em cada dose/)).not.toBeInTheDocument();
  });

  it("a nota da dose estornada fica para conferir; a da fila é rejeitada e não oferece reenvio", async () => {
    const api = await timing("application");
    const { sale, pay, doses, reload } = await soldPackage(false);
    await pay();
    applyDose(doses[0]!.id, "2026-11-14T16:00:00Z");
    const issued = await api.enqueue({ saleId: sale.id, entitlementId: doses[0]!.id });
    processFiscalQueue(admin());
    applyDose(doses[1]!.id, "2026-11-14T16:10:00Z");
    const queued = await api.enqueue({ saleId: sale.id, entitlementId: doses[1]!.id });
    reverseDose(doses[0]!.id, "2026-11-14T17:00:00Z");
    reverseDose(doses[1]!.id, "2026-11-14T17:00:00Z");
    processFiscalQueue(admin());

    const section = mount(<SaleFiscalSection sale={await reload()} />);
    expect(await screen.findByText(/A dose desta nota foi estornada. Confira a nota./)).toBeVisible();
    expect(screen.getAllByText(/aplicação estornada/)).toHaveLength(2);
    section.unmount();

    const list = mount(<FiscalListPage />);
    const table = within(await screen.findByRole("table"));
    expect(table.getAllByText(`Dose: ${doses[0]!.vaccineName}`)).toHaveLength(2);
    expect(table.getByText("Conferir com a venda")).toBeVisible();
    list.unmount();

    const detail = mount(<FiscalDetailPage id={issued.id} />);
    expect(await screen.findByText(/Nada é cancelado sozinho/)).toBeVisible();
    expect(screen.getByText(`${doses[0]!.vaccineName} · aplicação estornada`)).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancelar nota" })).toBeVisible();
    detail.unmount();

    mount(<FiscalDetailPage id={queued.id} />);
    expect(await screen.findByText(/estornada antes da emissão/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reenviar" })).not.toBeInTheDocument();
  });

  it("reaplicada com outra aplicação, a nota antiga pede conferência", async () => {
    const api = await timing("application");
    const { sale, pay, doses } = await soldPackage(false);
    await pay();
    const [dose] = doses;
    applyDose(dose!.id, "2026-11-14T16:00:00Z");
    const note = await api.enqueue({ saleId: sale.id, entitlementId: dose!.id });
    processFiscalQueue(admin());
    expect((await api.document(note.id)).review).toBeNull();
    reverseDose(dose!.id, "2026-11-14T17:00:00Z");
    applyDose(dose!.id, "2026-11-14T18:00:00Z");
    expect((await api.document(note.id)).review).toBe("application_changed");
    await expect(api.enqueue({ saleId: sale.id })).rejects.toMatchObject({ problem: { code: "validation_failed" } });
  });
});

it("a lista do fiscal não muda para venda sem pacote", async () => {
  const api = await timing("application");
  const sales = createSalesMock(reception());
  const draft = await sales.create({
    unitId: admin().activeUnitId!,
    payerPersonId: payer().id,
    items: [{ itemKind: "service", itemId: cid(500), quantity: 1 }],
  });
  const sale = await sales.confirm(draft.id, { version: draft.version });
  await sales.pay(sale.id, { method: "cash", amount: sale.total, tendered: "1000" });
  const notes = vi.spyOn(api, "saleNotes");
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  mount(<SaleFiscalSection sale={await sales.get(sale.id)} />);
  expect(await screen.findByText("Esta venda ainda não tem nota fiscal válida.")).toBeVisible();
  expect(notes).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Visualizar prévia da nota" }));
  expect(await screen.findByText("PRÉVIA — SEM VALOR FISCAL")).toBeVisible();
});
