import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { getCommerceStore } from "@/mocks/commerce/store";
import { resetApplicationsStore } from "@/mocks/applications/store";
import { PackageListPage, PackageDetailPage } from "@/features/packages/catalog";
import { NewPackagePage } from "@/features/packages/editor";
import { PackageTermsPage } from "@/features/packages/terms";
import * as packagesData from "@/features/packages/data";
import { createPackagesMock } from "@/mocks/packages/data";
import { PackageDoses, PatientPackages, SwapForm, overdueDose } from "@/features/packages/doses";
import { PackagePrintPage } from "@/features/packages/print-term";
import { SaleFormPage } from "@/features/sales/form";
import { SaleDetailPage } from "@/features/sales/detail";
import { ApprovalsPage } from "@/features/sales/approvals";
import { CancellationForm, ExchangeForm } from "@/features/sales/requests";
import { packageRefund } from "@/features/packages/refund";
import { PricesPage } from "@/features/sales/prices";
import { installBrowserMocks } from "../browser-mocks";
import { reset, admin, reception, manager } from "../commerce/fixtures";
import { setupPackage, packageSale } from "./fixtures";
vi.mock("@/features/packages/data", async () => ({
  createPackagesData: (await import("@/mocks/packages/data")).createPackagesMock,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/pacotes",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
  resetApplicationsStore();
});
const mount = (node: ReactNode, session = admin()) =>
  render(<SessionProvider session={session}>{node}</SessionProvider>);
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
it("lista busca por nome, filtra situação e restringe gestão", async () => {
  const { pack, api } = await setupPackage();
  const mounted = mount(<PackageListPage />);
  await screen.findByRole("link", { name: pack.name });
  expect(screen.getByRole("link", { name: "Novo pacote" })).toBeVisible();
  change("Buscar por nome", "inexistente");
  await screen.findByText("Nenhum registro encontrado");
  change("Buscar por nome", "");
  await screen.findByRole("link", { name: pack.name });
  await api.deactivate(pack.id, { version: pack.version });
  change("Situação", "inactive");
  await screen.findByText(/Inativo/);
  mounted.unmount();
  mount(<PackageListPage />, reception());
  expect(screen.queryByRole("link", { name: "Novo pacote" })).not.toBeInTheDocument();
});
it("novo pacote permite ordenar, mostra intervalo só com várias doses e salva", async () => {
  const { vaccines } = await setupPackage();
  vaccines[2]!.cardGroup = null;
  mount(<NewPackagePage />);
  await screen.findByLabelText("Nome do pacote");
  expect(screen.queryByLabelText("Intervalo sugerido em dias da vacina 1")).not.toBeInTheDocument();
  expect(screen.queryByRole("option", { name: new RegExp(vaccines[2]!.name) })).not.toBeInTheDocument();
  change("Nome do pacote", "Novo pacote de teste");
  change("Vacina 1", vaccines[0]!.id);
  change("Número de doses da vacina 1", "2");
  change("Intervalo sugerido em dias da vacina 1", "30");
  await userEvent.click(screen.getByRole("button", { name: "Adicionar vacina" }));
  change("Vacina 2", vaccines[1]!.id);
  await userEvent.click(screen.getByRole("button", { name: "Subir vacina 2" }));
  await userEvent.click(screen.getByRole("button", { name: "Salvar pacote" }));
  await screen.findByRole("link", { name: "Abrir Novo pacote de teste" });
  const created = getCommerceStore(admin()).packages.find((p) => p.name === "Novo pacote de teste")!;
  expect(created.current.items.map((i) => i.vaccineId)).toEqual([vaccines[1]!.id, vaccines[0]!.id]);
  expect(created.current.items[1]!.intervalDays).toBe(30);
});
it("detalhe cria versão, preserva histórico, desativa e reativa", async () => {
  const { pack } = await setupPackage();
  mount(<PackageDetailPage id={pack.id} />);
  await screen.findByRole("button", { name: "Nova versão (composição e condições)" });
  await userEvent.click(screen.getByRole("button", { name: "Nova versão (composição e condições)" }));
  await screen.findByLabelText("Número de doses da vacina 1");
  change("Número de doses da vacina 1", "2");
  await userEvent.click(screen.getByRole("button", { name: "Salvar nova versão" }));
  await screen.findByRole("heading", { name: "Versão 2" });
  expect(screen.getByRole("heading", { name: "Versão 1" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Desativar" }));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar situação" }));
  await screen.findByRole("button", { name: "Reativar" });
  await userEvent.click(screen.getByRole("button", { name: "Reativar" }));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar situação" }));
  await screen.findByRole("button", { name: "Desativar" });
});
it("termo cria rascunho, confirma publicação e oculta rascunhos do leitor", async () => {
  const { api } = await setupPackage();
  const view = mount(<PackageTermsPage />);
  await screen.findByRole("button", { name: "Novo rascunho" });
  await userEvent.click(screen.getByRole("button", { name: "Novo rascunho" }));
  change("Texto do termo", "Texto sintético exclusivo da segunda versão para teste.");
  await userEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
  await screen.findByRole("button", { name: "Publicar versão 2" });
  await userEvent.click(screen.getByRole("button", { name: "Publicar versão 2" }));
  expect(screen.getByText("Depois de publicado, o texto não muda. A venda passa a gravar esta versão.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Confirmar publicação" }));
  await screen.findByText("Termo publicado.");
  await api.draftTerm({ body: "Rascunho reservado sintético para revisão jurídica." });
  view.unmount();
  mount(<PackageTermsPage />, reception());
  await screen.findByText("Texto sintético exclusivo da segunda versão para teste.");
  expect(screen.queryByText(/Rascunho reservado/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Novo rascunho" })).not.toBeInTheDocument();
});
it("venda mostra composição, economia, beneficiário e avisos gravados sem Quando aplicar", async () => {
  const { sale } = await packageSale(false);
  mount(<SaleFormPage id={sale.id} />, reception());
  await screen.findByText(/Economia sobre o avulso/);
  expect(screen.getByText(/Economia sobre o avulso/)).toHaveTextContent("R$ 60,00");
  expect(screen.queryByLabelText("Quando aplicar")).not.toBeInTheDocument();
  expect(screen.getByText("Quantidade: 1 pacote")).toBeVisible();
  expect(screen.getByText(C.PACKAGE_SALE_WARNING_LABELS.age_out_of_range)).toBeVisible();
  expect(screen.getByText("Composição versão 1 · Termo versão 1")).toBeVisible();
});
it("pacote fica fora da empresa e da troca sem devolução", async () => {
  const { sale } = await packageSale();
  const view = mount(<SaleFormPage />);
  await screen.findByLabelText("Cliente da venda");
  change("Cliente da venda", "company");
  expect(
    within(screen.getByLabelText("Tipo do item")).queryByRole("option", { name: "Pacote de vacinação" }),
  ).not.toBeInTheDocument();
  view.unmount();
  mount(<ExchangeForm sale={sale} onSave={vi.fn()} onRequestCancellation={vi.fn()} />);
  await screen.findByText("As doses do pacote saem pelo cancelamento");
  expect(screen.queryByLabelText(`Retirar doses de ${sale.items[0]!.itemName}`)).not.toBeInTheDocument();
  expect(
    within(screen.getByLabelText("Tipo do item")).queryByRole("option", { name: "Pacote de vacinação" }),
  ).not.toBeInTheDocument();
});
it("dose mostra N de M, previsão, atraso, valores recolhidos e aviso antes do pagamento", async () => {
  const { sale, doses } = await packageSale();
  doses[0]!.package!.dueAt = "2020-01-01T03:00:00Z";
  mount(<PackageDoses doses={doses} sale={sale} />);
  expect(screen.getByText("dose 2 de 3 · A aplicar")).toBeVisible();
  expect(screen.getByText("Atrasada")).toBeVisible();
  expect(screen.getByText(/Previsão: 01\/01\/2020/)).toBeVisible();
  expect(screen.getByText("A primeira dose só é aplicada com o pacote pago")).toBeVisible();
  expect(document.querySelector("details")).not.toHaveAttribute("open");
  expect(overdueDose({ ...doses[0]!, status: "applied" })).toBe(false);
});
it("seção do paciente é exclusiva de sales.read e liga à venda", async () => {
  const { sale } = await packageSale();
  const view = mount(<PatientPackages personId={sale.items[0]!.beneficiary!.personId} />);
  await screen.findByRole("link", { name: `Abrir venda ${sale.number}` });
  view.unmount();
  mount(<PatientPackages personId={sale.items[0]!.beneficiary!.personId} />, getMockSession("aplicador"));
  expect(screen.queryByRole("heading", { name: "Pacotes" })).not.toBeInTheDocument();
});
it("troca lista só mesma linha e o pedido aparece com de → para na fila", async () => {
  const { sale, doses, vaccines } = await packageSale();
  const view = mount(<SwapForm dose={doses[0]!} sale={sale} onDone={vi.fn()} />, reception());
  await screen.findByLabelText("Nova vacina da mesma linha");
  expect(screen.queryByRole("option", { name: vaccines[0]!.name })).not.toBeInTheDocument();
  expect(screen.queryByRole("option", { name: vaccines[2]!.name })).not.toBeInTheDocument();
  change("Nova vacina da mesma linha", vaccines[1]!.id);
  change("Motivo da troca", "Orientação registrada para a troca da dose");
  await userEvent.click(screen.getByRole("button", { name: "Pedir troca" }));
  await waitFor(() => expect(getCommerceStore(admin()).sales.find((s) => s.id === sale.id)!.requests).toHaveLength(1));
  view.unmount();
  mount(<ApprovalsPage />, manager());
  await screen.findByText(`${vaccines[0]!.name} → ${vaccines[1]!.name}`);
});
it("diálogo da Recepção sem stock.read lista exatamente o retorno de swapOptions", async () => {
  const { sale, doses, vaccines } = await packageSale();
  const session = reception();
  expect(session.permissions).not.toContain("stock.read");
  const options: C.PackageSwapOptions = {
    entitlementId: doses[0]!.id,
    cardGroup: "hepatitis_b",
    items: [{ vaccineId: vaccines[1]!.id, vaccineName: "Alternativa retornada pela operação" }],
  };
  const swapOptions = vi.fn().mockResolvedValue(options);
  vi.spyOn(packagesData, "createPackagesData").mockReturnValue({ ...createPackagesMock(session), swapOptions });
  mount(<PackageDoses doses={doses} sale={sale} />, session);
  await userEvent.click(screen.getByRole("button", { name: `Trocar vacina, dose 1 de ${doses[0]!.vaccineName}` }));
  const dialog = within(screen.getByRole("dialog", { name: "Trocar vacina do pacote" }));
  const select = await dialog.findByLabelText("Nova vacina da mesma linha");
  expect(swapOptions).toHaveBeenCalledWith(doses[0]!.id);
  expect(dialog.getByText(`Linha do cartão: ${C.VACCINE_CARD_GROUP_LABELS.hepatitis_b}`)).toBeVisible();
  expect(
    within(select)
      .getAllByRole("option")
      .filter((option) => (option as HTMLOptionElement).value)
      .map((option) => [option.getAttribute("value"), option.textContent]),
  ).toEqual([[vaccines[1]!.id, options.items[0]!.vaccineName]]);
});
it("lista de troca vazia mostra aviso e esconde o formulário", async () => {
  const { sale, doses } = await packageSale();
  const session = reception();
  const swapOptions = vi.fn().mockResolvedValue({
    entitlementId: doses[0]!.id,
    cardGroup: "hepatitis_b",
    items: [],
  } satisfies C.PackageSwapOptions);
  vi.spyOn(packagesData, "createPackagesData").mockReturnValue({ ...createPackagesMock(session), swapOptions });
  mount(<SwapForm dose={doses[0]!} sale={sale} onDone={vi.fn()} />, session);
  expect(
    await screen.findByText(
      "Não há outra vacina ativa da mesma linha do cartão. Para outra vacina, cancele a dose e venda a outra à parte.",
    ),
  ).toBeVisible();
  expect(document.querySelector("form")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Nova vacina da mesma linha")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Pedir troca" })).not.toBeInTheDocument();
});
it.each([false, true])(
  "cancelamento seleciona doses, calcula devolução P4 e trava aplicadas (aplicada=%s)",
  async (applied) => {
    const fixture = await packageSale();
    const doses = fixture.doses;
    const sale = await fixture.sales.pay(fixture.sale.id, { method: "cash", amount: "240.00", tendered: "240.00" });
    if (applied) getCommerceStore(admin()).entitlements.find((d) => d.id === doses[0]!.id)!.status = "applied";
    mount(<CancellationForm sale={sale} onSave={vi.fn()} />);
    await screen.findByLabelText(new RegExp("dose 3 de 3"));
    const checks = screen.getAllByRole("checkbox").filter((c) => c.closest("label")?.textContent?.includes("dose"));
    if (applied) expect(checks[0]).toBeDisabled();
    for (const check of checks.slice(applied ? 1 : 0)) await userEvent.click(check);
    expect(screen.getByText(/^A devolver:/)).toHaveTextContent(applied ? "R$ 140,00" : "R$ 240,00");
    expect(
      packageRefund(
        sale.items[0]!,
        doses.map((d, i) => (applied && !i ? { ...d, status: "applied" } : d)),
        doses.slice(applied ? 1 : 0).map((d) => d.id),
      ),
    ).toBe(applied ? 14000n : 24000n);
  },
);
it("termo impresso usa versão gravada mesmo depois de nova publicação", async () => {
  const { api, sale, term } = await packageSale();
  const second = await api.draftTerm({ body: "Versão futura sintética que não vale para esta venda." });
  await api.publishTerm(second.id);
  mount(<PackagePrintPage id={sale.id} itemId={sale.items[0]!.id} />);
  await screen.findByText(term.body);
  expect(screen.queryByText(second.body)).not.toBeInTheDocument();
  expect(screen.getByText("Este documento não é nota fiscal")).toBeVisible();
});
it("preço cadastra e consulta histórico do pacote", async () => {
  const { pack } = await setupPackage();
  mount(<PricesPage />);
  await screen.findByRole("button", { name: `Histórico de ${pack.name}` });
  await userEvent.click(screen.getByRole("button", { name: "Novo preço" }));
  await screen.findByLabelText("Tipo do item");
  change("Tipo do item", "package");
  expect(await screen.findByRole("option", { name: pack.name })).toBeVisible();
});
it("detalhe liga ao termo e inclui os dados do pacote", async () => {
  const { sale } = await packageSale();
  mount(<SaleDetailPage id={sale.id} />);
  await screen.findByRole("link", { name: "Imprimir termo do pacote" });
  await screen.findByText("dose 3 de 3 · A aplicar");
});
it("leitor não vê ações administrativas do detalhe", async () => {
  const { pack } = await setupPackage();
  mount(<PackageDetailPage id={pack.id} />, reception());
  await screen.findByRole("heading", { name: pack.name });
  for (const name of ["Editar dados", "Nova versão (composição e condições)", "Desativar"])
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
});
it("avisos de termo ausente e vacina sem preço aparecem junto ao pacote", async () => {
  const { sale } = await packageSale(false);
  getCommerceStore(admin()).packageTerms = [];
  getCommerceStore(admin()).prices = getCommerceStore(admin()).prices.filter((p) => p.itemKind !== "vaccine");
  mount(<SaleFormPage id={sale.id} />, reception());
  await screen.findByText(C.problemCodeInfo("package.vaccine_without_price").message);
  await screen.findByText(
    new RegExp(C.problemCodeInfo("package.term_missing").message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  );
});
it("composição alterada exige gravar o rascunho de novo", async () => {
  const { sale, api, pack, vaccines } = await packageSale(false);
  await api.createVersion(pack.id, {
    version: pack.version,
    items: [{ vaccineId: vaccines[0]!.id, doses: 2, intervalDays: 30 }],
  });
  mount(<SaleFormPage id={sale.id} />, reception());
  await screen.findByRole("button", { name: "Confirmar venda" });
  await userEvent.click(screen.getByRole("button", { name: "Confirmar venda" }));
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar operação" }));
  await screen.findByRole("button", { name: "Gravar o rascunho de novo" });
  await userEvent.click(screen.getByRole("button", { name: "Gravar o rascunho de novo" }));
  await screen.findByText("Composição versão 2 · Termo versão 1");
});
it("erros do pacote devolvidos pela API ficam no campo do item", async () => {
  const { sale } = await packageSale(false);
  mount(<SaleFormPage id={sale.id} />, reception());
  await screen.findByRole("button", { name: "Salvar rascunho" });
  getCommerceStore(admin()).packageTerms = [];
  await userEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
  await waitFor(() => expect(screen.getByLabelText("Pacote", { exact: true })).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getAllByText(C.problemCodeInfo("package.term_missing").message).length).toBeGreaterThan(0);
});
it("leitura paginada carrega mais pacotes sem descartar os anteriores", async () => {
  const { api, vaccines } = await setupPackage();
  for (let n = 0; n < 31; n++)
    await api.create({
      name: `Pacote adicional ${String(n).padStart(2, "0")}`,
      items: [{ vaccineId: vaccines[0]!.id, doses: 1 }],
    });
  mount(<PackageListPage />);
  const button = await screen.findByRole("button", { name: "Carregar mais" });
  await userEvent.click(button);
  await waitFor(() => expect(screen.getByText("32 registros carregados")).toBeVisible());
  expect(screen.getByRole("link", { name: "Pacote adicional 00" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Pacote sintético" })).toBeVisible();
});
it("erro de preço avulso aponta para o pacote no formulário", async () => {
  const { sale } = await packageSale(false);
  mount(<SaleFormPage id={sale.id} />, reception());
  await screen.findByRole("button", { name: "Salvar rascunho" });
  getCommerceStore(admin()).prices = getCommerceStore(admin()).prices.filter((p) => p.itemKind !== "vaccine");
  await userEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
  await waitFor(() => expect(screen.getByLabelText("Pacote", { exact: true })).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getAllByText(C.problemCodeInfo("package.vaccine_without_price").message).length).toBeGreaterThan(0);
});
it("pacote com devolução parcial não repete aviso de falta de pagamento", async () => {
  const { sale, doses } = await packageSale();
  mount(<PackageDoses doses={doses} sale={{ ...sale, paymentStatus: "partially_refunded" }} />);
  expect(screen.queryByText("A primeira dose só é aplicada com o pacote pago")).not.toBeInTheDocument();
});
