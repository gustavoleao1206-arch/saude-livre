// ADR-0067 (T-0104): a conferência do contrato, com os dados fictícios e sem o desenho do PDF (o navegador de verdade cobre
// as páginas em `e2e/empresas.spec.ts`). O que não pode falhar: o trecho acompanha o campo, a dúvida pede decisão, o
// "Revisar" some quando a pessoa decide, e nada é confirmado com pendência.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as C from "@sl/contracts";
import { ImportReview } from "@/features/companies/redesign/import-review";
import { rowInput } from "@/features/companies/redesign/import-draft";
import type { PdfTarget } from "@/features/companies/redesign/pdf-viewer";
import { CompaniesUnitsProvider } from "@/features/companies/redesign/rollout";
import { SessionProvider } from "@/lib/session/session-provider";
import { createCompaniesMock } from "@/mocks/commerce/companies";
import { contractImportMock } from "@/mocks/commerce/contract-imports";
import { getCommerceStore } from "@/mocks/commerce/store";
import { installBrowserMocks } from "../browser-mocks";
import { admin, manager, reset } from "../commerce/fixtures";

const { push, replace, shown } = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  /** O trecho que o visualizador recebeu por último. */
  shown: { target: null as PdfTarget | null },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace, refresh: vi.fn() }),
  usePathname: () => "/empresas/importar",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/packages/data", async () => ({
  createPackagesData: (await import("@/mocks/packages/data")).createPackagesMock,
}));
vi.mock("@/features/companies/redesign/pdf-viewer", () => ({
  PdfViewer: ({ name, target }: { name: string; target?: PdfTarget | null }) => {
    shown.target = target ?? null;
    return <div role="region" aria-label={`Páginas de ${name}`} />;
  },
}));

beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  shown.target = null;
  contractImportMock.readingMs = 0;
  reset();
});
const api = () => createCompaniesMock(admin());
async function upload(name = "contrato.pdf", target = {}) {
  const sent = await api().uploadContract(new File(["%PDF-1.7 fictício"], name, { type: "application/pdf" }), target);
  return sent.importId;
}
const mount = (id: string, session: C.SessionContext = admin()) =>
  render(
    <CompaniesUnitsProvider units={session.units.map((u) => u.id)}>
      <SessionProvider session={session}>
        <ImportReview id={id} />
      </SessionProvider>
    </CompaniesUnitsProvider>,
  );
const user = () => userEvent.setup();
const field = (label: string) => screen.findByLabelText(label, { exact: true });

describe("conferência", () => {
  it("entrar no campo marca o trecho; o campo não localizado não inventa nada", async () => {
    mount(await upload());
    fireEvent.focus(await field("Início"));
    await waitFor(() => expect(shown.target).toMatchObject({ page: 2 }));
    await user().click(screen.getAllByRole("button", { name: /^Mostrar \d+ campos? não localizados?$/ })[0]!);
    const fantasy = await field("Nome fantasia");
    expect(fantasy).toHaveValue("");
    const box = fantasy.closest("[data-field]") as HTMLElement;
    expect(within(box).getByText("Não localizado")).toBeVisible();
    expect(screen.getByText(/campos preenchidos · \d+ para revisar/)).toBeVisible();
  });

  it("a leitura termina com a pessoa já no campo: o trecho aparece sozinho", async () => {
    contractImportMock.readingMs = 60_000;
    const id = await upload();
    mount(id);
    const start = await field("Início");
    start.focus();
    expect(shown.target).toBeNull();
    // A leitura chega: o próximo aviso de andamento traz o trecho.
    for (const row of getCommerceStore(admin()).imports[0]!.documents) row.readyAt = 0;
    await waitFor(() => expect(shown.target).toMatchObject({ page: 2 }), { timeout: 5000 });
    expect(start).toHaveFocus();
    expect(start).toHaveValue("2027-01-01");
  });

  it("cláusulas que se contradizem mostram os dois trechos; a escolha tira a dúvida", async () => {
    const id = await upload();
    mount(id);
    const fine = await field("Multa por atraso");
    const box = fine.closest("[data-field]") as HTMLElement;
    expect(box).toHaveAttribute("data-review");
    const values = within(screen.getByRole("list", { name: "Valores do PDF para Multa por atraso" }));
    expect(values.getAllByRole("button").length).toBeGreaterThanOrEqual(2);
    await user().click(values.getByRole("button", { name: /^5,00%/ }));
    await waitFor(() => expect(box).not.toHaveAttribute("data-review"));
    expect(fine).toHaveValue("5,00");
    await waitFor(async () =>
      expect((await api().contractImport(id)).fields.find((f) => f.key === "lateFinePercent")).toMatchObject({
        value: "5.00",
        review: false,
      }),
    );
  });

  it("com pendência, confirmar lista o que falta e leva até o campo; nada é criado", async () => {
    const before = getCommerceStore(admin()).contracts.length;
    mount(await upload());
    await field("Início");
    await user().click(screen.getByRole("button", { name: "Confirmar cadastro" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Falta resolver antes de confirmar");
    expect(within(dialog).queryByRole("button", { name: "Confirmar cadastro" })).not.toBeInTheDocument();
    await user().click(within(dialog).getByRole("button", { name: /^Multa por atraso/ }));
    await waitFor(async () => expect(await field("Multa por atraso")).toHaveFocus());
    expect(getCommerceStore(admin()).contracts).toHaveLength(before);
  });

  it("“Ver apenas pendências” esconde o que já está certo", async () => {
    mount(await upload());
    await field("Início");
    await user().click(screen.getByRole("checkbox", { name: /Ver apenas pendências/ }));
    expect(screen.queryByLabelText("Início", { exact: true })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Multa por atraso", { exact: true })).toBeVisible();
  });

  it("empresa já cadastrada: mostra o que está no cadastro e o que veio do PDF", async () => {
    mount(await upload("aurora.pdf"));
    const name = await field("Razão social");
    const choice = within(screen.getByRole("group", { name: "Escolher Razão social" }));
    const [registered, extracted] = choice.getAllByRole("button");
    expect(registered).toHaveTextContent("No cadastro");
    expect(extracted).toHaveTextContent("Aurora Serviços Exemplo S.A.No PDF");
    // Nada do cadastro é trocado sem a pessoa escolher.
    expect(name).not.toHaveValue("Aurora Serviços Exemplo S.A.");
    await user().click(extracted!);
    await waitFor(() => expect(name).toHaveValue("Aurora Serviços Exemplo S.A."));
  });

  it("valor errado não vira preço, e ponto nos centavos é aceito", async () => {
    const id = await upload();
    mount(id);
    const box = (await screen.findAllByLabelText(/^Preço de /))[0]!;
    const row = box.closest("li")!;
    const saved = async () => (await api().contractImport(id)).prices.find((p) => row.id.endsWith(p.id))!.price;
    fireEvent.change(box, { target: { value: "250,555" } });
    expect(within(row).getByText("Use reais e centavos, como 1.234,50.")).toBeVisible();
    await waitFor(async () => expect(await saved()).toBeNull(), { timeout: 4000 });
    expect(box).toHaveValue("250,555");
    fireEvent.change(box, { target: { value: "250.50" } });
    fireEvent.blur(box);
    expect(box).toHaveValue("250,50");
    await waitFor(async () => expect(await saved()).toBe("250.50"), { timeout: 4000 });
  });

  it("o preço do pacote inteiro não vira o preço de uma dose ao trocar o item", async () => {
    const id = await upload();
    // Uma linha de três doses juntas, como a tabela do contrato costuma trazer.
    const first = await api().contractImport(id);
    const three = { ...rowInput(first.prices[0]!), quantity: 3, price: "690.00" };
    await api().updateImport(id, { version: first.version, prices: [three] });
    mount(id);
    const now = async () => (await api().contractImport(id)).prices.find((p) => p.id === three.id)!;
    expect(await now()).toMatchObject({ blocking: true });
    const row = await waitFor(() => {
      const el = document.getElementById(`campo-${three.id}`);
      expect(el).not.toBeNull();
      return el!;
    });
    expect(row).toHaveTextContent("3 doses juntas");
    // Escolher outra vacina não transforma o total em preço de dose.
    await user().click(within(row).getByRole("combobox", { name: /^Item de / }));
    await user().click(await screen.findByRole("option", { name: /^Hepatite B/ }));
    await waitFor(async () => expect((await now()).itemId).not.toBe(three.itemId));
    expect(await now()).toMatchObject({ quantity: 3, price: "690.00", blocking: true });
    await user().click(within(row).getByRole("button", { name: "É o preço de uma dose" }));
    await waitFor(async () => expect(await now()).toMatchObject({ quantity: 1, blocking: false }));
  });

  it("espaço e linha nova ficam no texto longo enquanto a gravação acontece", async () => {
    const id = await upload();
    mount(id);
    const notes = await field("Condições de elegibilidade");
    fireEvent.change(notes, { target: { value: "Crachá e " } });
    await waitFor(
      async () =>
        expect((await api().contractImport(id)).fields.find((f) => f.key === "eligibility")?.value).toMatch(
          /^Crachá e/,
        ),
      { timeout: 4000 },
    );
    expect(notes).toHaveValue("Crachá e ");
  });

  it("o arquivo principal não se retira, e o anexo repetido avisa", async () => {
    const id = await upload();
    await upload("Outro anexo.pdf", { importId: id });
    mount(id);
    await field("Início");
    await user().click(screen.getByRole("button", { name: /contrato\.pdf$/, expanded: false }));
    expect(await screen.findByRole("menuitem", { name: /Retirar/ })).toHaveAttribute("aria-disabled", "true");
  });

  it("já confirmada: aponta para a ficha em vez de abrir a conferência", async () => {
    const id = await upload();
    const db = getCommerceStore(admin());
    const item = db.imports.find((i) => i.id === id)!;
    Object.assign(item, {
      status: "confirmed",
      result: { companyId: db.companies[0]!.id, contractId: db.contracts[1]!.id, contractNumber: 2, amendmentId: null },
    });
    mount(id);
    expect(await screen.findByRole("link", { name: "Abrir contrato nº 2" })).toHaveAttribute(
      "href",
      `/empresas/contratos/${db.contracts[1]!.id}`,
    );
  });

  it("sem a permissão da rede, a conferência não abre nem busca o contrato", async () => {
    mount(await upload(), manager());
    expect(await screen.findByText("Você não tem acesso a esta área")).toBeVisible();
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });
});
