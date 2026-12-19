import { createRequire } from "node:module";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { FiscalDistributionPage } from "@/features/fiscal/distribution";
import { DistributionNotePage } from "@/features/fiscal/distribution-note";
import { NfeDocumentPage } from "@/features/fiscal/nfe-document";
import { TitleDetailPage } from "@/features/finance/titles";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { getCommerceStore } from "@/mocks/commerce/store";
import { createFiscalMock, getFiscalStore } from "@/mocks/fiscal/data";
import { runFiscalDistributionMock } from "@/mocks/fiscal/distribution";
import { getMockSession } from "@/mocks/session";
import { getStockState } from "@/mocks/supplies/stock-state";
import { installBrowserMocks } from "../browser-mocks";
import { nfeFile } from "../support/nfe";
import { admin, certificateInput, paidSale, setup } from "./fixtures";

/** ADR-0054 §13: a nota recebida vira conta a pagar a conferir. */

vi.mock("next/navigation", () => ({
  usePathname: () => "/fiscal/emitidas-e-recebidas",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
  saveFiscalFile: vi.fn(),
}));
vi.mock("@/features/finance/data", async () => ({
  createFinanceData: (await import("@/mocks/commerce/finance")).createFinanceMock,
}));
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run(node: Element, options: unknown): Promise<{ violations: unknown[] }>;
};
const violations = async (node: Element) =>
  (await axe.run(node, { rules: { "color-contrast": { enabled: false } } })).violations;

beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  setup();
});

const financeiro = () => getMockSession("financeiro");
const without = (code: C.PermissionCode): C.SessionContext => {
  const session = admin();
  return {
    ...session,
    permissions: session.permissions.filter((p) => p !== code),
    networkPermissions: session.networkPermissions.filter((p) => p !== code),
  };
};
const mount = (node: ReactNode, session = admin()) =>
  render(<SessionProvider session={session}>{node}</SessionProvider>);
const titles = () => getCommerceStore(admin()).titles.filter((t) => t.origin === "received_note");

/** Liga a busca e traz as notas fictícias. `since`: o dia a partir do qual a nota vira conta sozinha. */
async function searched(since?: string) {
  const api = createFiscalMock(admin());
  const { legalEntityId } = paidSale();
  await api.uploadCertificate(legalEntityId, certificateInput);
  await api.updateDistribution(legalEntityId, { enabled: true, version: 0 });
  const store = getFiscalStore(admin());
  if (since) store.distribution.syncs[legalEntityId]!.payablesFrom = since;
  runFiscalDistributionMock(admin(), store);
  return { api, legalEntityId, note: store.distribution.notes.find((n) => n.number === "880")! };
}

describe("NFS-e recebida", () => {
  it("a nota antiga vira conta pelo botão, e a lista das sem conta se atualiza", async () => {
    const { legalEntityId } = await searched();
    expect(titles()).toEqual([]);
    const view = mount(<FiscalDistributionPage />);
    fireEvent.change(await screen.findByLabelText("CNPJ"), { target: { value: legalEntityId } });
    expect(await screen.findByText(/com emissão a partir de .* viram conta a pagar/)).toBeVisible();
    const list = within(await screen.findByRole("region", { name: "Notas do CNPJ" }));
    fireEvent.click(list.getByLabelText("Todo o período"));
    fireEvent.click(list.getByLabelText("Só as recebidas sem conta a pagar"));
    await waitFor(() => expect(list.getAllByRole("button", { name: /^Abrir nota/ })).toHaveLength(1));
    await userEvent.click(list.getByRole("button", { name: "Abrir nota 880, Recebida" }));
    const dialog = within(screen.getByRole("dialog"));
    const payables = within(await dialog.findByRole("region", { name: "Contas a pagar" }));
    expect(payables.getByText("Esta nota ainda não tem conta a pagar.")).toBeVisible();
    await userEvent.click(payables.getByRole("button", { name: "Lançar conta a pagar" }));
    expect(await payables.findByText(/Conta lançada\. Falta conferir/)).toBeVisible();
    const [title] = titles();
    expect(title).toMatchObject({ status: "to_review", dueOn: null, gross: "1470.00" });
    expect(payables.getByRole("link", { name: "Abrir a conta" })).toHaveAttribute(
      "href",
      `/financeiro/titulos/${title!.id}`,
    );
    expect(payables.getByText(/R\$\s1\.470,00 · sem vencimento · A conferir/)).toBeVisible();
    expect(payables.queryByRole("button")).not.toBeInTheDocument();
    expect(await violations(view.baseElement)).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(list.queryByRole("button", { name: /^Abrir nota/ })).not.toBeInTheDocument());
  });

  it("a nota emitida depois de ligar a busca já chega com a conta, sem autor", async () => {
    const { note } = await searched("2000-01-01");
    expect(titles()).toHaveLength(1);
    mount(<DistributionNotePage id={note.id} />);
    const payables = within(await screen.findByRole("region", { name: "Contas a pagar" }));
    expect(payables.getByRole("link", { name: "Abrir a conta" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Voltar às notas emitidas e recebidas" })).toBeVisible();

    const title = await createFinanceMock(admin()).title(titles()[0]!.id);
    expect(title).toMatchObject({ created: { userId: null, name: "" }, note: { kind: "service", id: note.id } });
  });

  it("a emitida não tem a seção; sem lançar no Financeiro, sem botão; sem ler o Financeiro, sem a seção", async () => {
    const { note } = await searched();
    const issued = getFiscalStore(admin()).distribution.notes.find((n) => n.number === "99")!;
    const first = mount(<DistributionNotePage id={issued.id} />);
    expect(await screen.findByRole("region", { name: "Serviço" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Contas a pagar" })).not.toBeInTheDocument();
    first.unmount();

    const second = mount(<DistributionNotePage id={note.id} />, without("finance.write"));
    expect(await screen.findByRole("region", { name: "Serviço" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Lançar conta a pagar" })).not.toBeInTheDocument();
    second.unmount();

    const blind = { ...without("finance.read") };
    mount(<DistributionNotePage id={note.id} />, blind);
    expect(await screen.findByRole("region", { name: "Serviço" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Contas a pagar" })).not.toBeInTheDocument();
  });

  it("a recusa da API aparece na nota", async () => {
    const { api, note } = await searched();
    mount(<DistributionNotePage id={note.id} />);
    const button = await screen.findByRole("button", { name: "Lançar conta a pagar" });
    // Outra pessoa lançou enquanto a nota estava aberta.
    await api.createDistributionPayable(note.id);
    await userEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("fiscal.note_payable_exists").message);
    expect(titles()).toHaveLength(1);
  });
});

describe("NF-e de compra", () => {
  const matriz = () => admin().units[0]!;
  const store = (over: Partial<Parameters<typeof nfeFile>[0]> & { number: number }) =>
    createFiscalMock(admin()).storeNfe(matriz().id, nfeFile({ recipient: matriz().legalEntityCnpj, ...over }));

  it("uma conta por duplicata, com o vencimento de cada uma", async () => {
    const stored = await store({
      number: 811,
      installments: [
        { dueOn: "2099-01-10", amount: "60.00" },
        { dueOn: "2099-02-10", amount: "40.00" },
      ],
    });
    const view = mount(<NfeDocumentPage id={stored.id} />);
    const payables = within(await screen.findByRole("region", { name: "Contas a pagar" }));
    await userEvent.click(payables.getByRole("button", { name: "Lançar conta a pagar" }));
    expect(await payables.findByRole("link", { name: "Parcela 1 de 2" })).toBeVisible();
    expect(payables.getByText(/R\$\s40,00 · vence em 10\/02\/2099 · A conferir/)).toBeVisible();
    expect(titles().map((t) => t.meta?.documentNumber)).toEqual(["811/001", "811/002"]);
    expect(await violations(view.container)).toEqual([]);
  });

  it("a nota que entrou no estoque e a transferência não oferecem o lançamento", async () => {
    const receipt = getStockState(admin()).receipts[0]!;
    const received = await store({
      number: receipt.invoice.number,
      accessKey: receipt.invoice.accessKey,
      recipient: receipt.invoice.recipientCnpj,
    });
    const view = mount(<NfeDocumentPage id={received.id} />);
    expect(await screen.findByRole("link", { name: /Abrir o recebimento/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Lançar conta a pagar" })).not.toBeInTheDocument();
    view.unmount();

    const other = admin().units.find((u) => u.legalEntityId !== matriz().legalEntityId)!;
    const transfer = await store({
      number: 812,
      issuer: matriz().legalEntityCnpj,
      recipient: other.legalEntityCnpj,
    });
    mount(<NfeDocumentPage id={transfer.id} />);
    expect(await screen.findByRole("heading", { name: "Nota 812" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Lançar conta a pagar" })).not.toBeInTheDocument();
  });
});

describe("a conta no Financeiro", () => {
  it("pede a categoria e o vencimento na conferência e leva de volta à nota", async () => {
    const { note } = await searched("2000-01-01");
    const id = titles()[0]!.id;
    mount(<TitleDetailPage id={id} />, financeiro());
    expect(await screen.findByText("Nota recebida")).toBeVisible();
    expect(screen.getByText(/^Sistema · /)).toBeVisible();
    expect(screen.getByRole("link", { name: "Abrir a nota fiscal" })).toHaveAttribute(
      "href",
      `/fiscal/emitidas-e-recebidas/${note.id}`,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Conferir título" }));
    const dialog = within(screen.getByRole("dialog"));
    const category = (await dialog.findByLabelText("Categoria")) as HTMLSelectElement;
    await waitFor(() => expect(category.options.length).toBeGreaterThan(1));
    fireEvent.change(category, { target: { value: category.options[1]!.value } });
    await userEvent.click(dialog.getByLabelText("Conferi os dados e confirmo esta operação"));
    const submit = () => userEvent.click(dialog.getByRole("button", { name: "Confirmar" }));
    await submit();
    expect(await dialog.findByText("Informe o vencimento")).toBeVisible();
    expect(titles()[0]!.status).toBe("to_review");
    fireEvent.change(dialog.getByLabelText("Vencimento"), { target: { value: "2099-03-05" } });
    await submit();
    await waitFor(() => expect(titles()[0]).toMatchObject({ status: "open", dueOn: "2099-03-05" }));
    expect((await createFinanceMock(admin()).title(id)).approvalRequired).toBe(true);
  });
});
