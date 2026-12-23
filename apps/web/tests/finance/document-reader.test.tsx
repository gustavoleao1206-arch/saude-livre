import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { createFinanceMock } from "@/mocks/commerce/finance";
import * as financeData from "@/features/finance/data";
import * as suppliersData from "@/features/suppliers/data";
import { createSuppliersMock } from "@/mocks/supplies/suppliers";
import { TitlesPage, TitleDetailPage } from "@/features/finance/titles";
import { RecurringDetailPage } from "@/features/finance/recurring";
import { emptyFinanceDraft } from "@/features/finance/document-reading-data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
import { admin, cid, reset } from "../commerce/fixtures";

const fake = vi.hoisted(() => ({
  read: vi.fn(),
  status: vi.fn(),
  toStore: vi.fn(),
  matches: vi.fn(),
  link: vi.fn(),
  attach: vi.fn(),
  attachments: vi.fn(),
  attachmentFile: vi.fn(),
}));
vi.mock("@/features/finance/document-reading-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/finance/document-reading-data")>()),
  createDocumentReadingData: () => fake,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/financeiro/pagar",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
  for (const f of Object.values(fake)) f.mockReset();
  fake.status.mockResolvedValue(status());
  fake.toStore.mockImplementation((file: File) => Promise.resolve({ file, sha256: "a".repeat(64) }));
  fake.matches.mockResolvedValue([]);
  fake.attach.mockResolvedValue({});
  fake.attachments.mockResolvedValue([]);
});
const status = (extra: Partial<C.DocumentReadingStatus> = {}): C.DocumentReadingStatus => ({
  aiEnabled: true,
  ocrEnabled: false,
  monthlyLimit: 300,
  usedThisMonth: 2,
  estimatedCostUsd: "0.10",
  ...extra,
});
function mount(node: ReactNode = <TitlesPage direction="payable" />, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
function draft(extra: Partial<C.FinanceTitleDocumentDraft> = {}): C.FinanceTitleDocumentDraft {
  return {
    ...emptyFinanceDraft({ source: "ai", kind: "boleto", warnings: ["amount_from_code"] }),
    description: "Conta sintética",
    documentNumber: "123",
    amount: "159.90",
    dueOn: "2026-12-20",
    supplier: { supplierId: null, name: "Fornecedor sintético novo", cnpj: "12345678000195", cpfMasked: null },
    filled: ["description", "documentNumber", "amount", "dueOn", "supplier"],
    ...extra,
  };
}
const pdf = (name = "conta.pdf") => new File(["sintético"], name, { type: "application/pdf" });
const choose = (file: File) =>
  fireEvent.change(screen.getByLabelText("Arquivo do documento"), { target: { files: [file] } });
async function upload(file = pdf(), label = "Ler documento") {
  await waitFor(() => expect(screen.getByRole("button", { name: label })).toBeEnabled());
  await userEvent.click(screen.getByRole("button", { name: label }));
  choose(file);
  await waitFor(() => expect(screen.queryByRole("list", { name: "Etapas da leitura" })).not.toBeInTheDocument());
}
function code() {
  const dueFactor = 1000 + (Date.parse("2026-12-20") - Date.parse("2025-02-22")) / 86400000;
  const body = `3419${dueFactor}0000015990${"1".repeat(25)}`;
  let sum = 0,
    weight = 2;
  for (let i = body.length - 1; i >= 0; i--) {
    sum += Number(body[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const dv = 11 - (sum % 11);
  const parsed = C.parsePaymentCode(
    `${body.slice(0, 4)}${dv === 0 || dv >= 10 ? 1 : dv}${body.slice(4)}`,
    "2026-12-03",
  );
  if (!parsed.ok) throw Error("Código sintético inválido");
  return parsed.digitableLine;
}
it.each(["receivable", "payable"] as const)("leitor respeita direção %s e permissão na unidade", async (direction) => {
  const mounted = mount(<TitlesPage direction={direction} />);
  await screen.findByRole("button", { name: "Lançamento manual" });
  expect(screen.queryByRole("button", { name: "Ler documento" }) !== null).toBe(direction === "payable");
  mounted.unmount();
  const s = admin();
  s.networkPermissions = s.networkPermissions.filter((p) => p !== "finance.write");
  s.permissions = s.permissions.filter((p) => p !== "finance.write");
  mount(<TitlesPage direction={direction} />, s);
  expect(screen.queryByRole("button", { name: "Ler documento" })).not.toBeInTheDocument();
});
it.each([
  new File(["x"], "conta.exe"),
  new File([], "conta.pdf"),
  new File([new Uint8Array(5 * 1024 * 1024 + 1)], "conta.pdf"),
])("recusa arquivo antes da chamada", async (file) => {
  mount();
  await upload(file);
  expect(fake.read).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Preencher manualmente" }));
  expect(within(screen.getByRole("dialog")).getByLabelText("Descrição")).toHaveValue("");
});
it("anuncia leitura, preenche sem salvar, marca campos e mostra avisos e cadastro", async () => {
  let resolve!: (value: C.FinanceTitleDocumentDraft) => void;
  fake.read.mockReturnValue(
    new Promise<C.FinanceTitleDocumentDraft>((r) => {
      resolve = r;
    }),
  );
  mount();
  await userEvent.click(await screen.findByRole("button", { name: "Ler documento" }));
  choose(pdf());
  expect(screen.getByRole("status")).toHaveTextContent("Enviando…");
  const { onStage } = fake.read.mock.calls[0]![1] as { onStage: (stage: string) => void };
  act(() => onStage("reading"));
  expect(screen.getByRole("status")).toHaveTextContent("Lendo…");
  expect(screen.getByRole("button", { name: "Cancelar" })).toBeVisible();
  resolve(draft({ installments: 3 }));
  await screen.findByRole("dialog", { name: "Conferir lançamento" });
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByLabelText(/Descrição/)).toHaveValue("Conta sintética");
  expect(dialog.getByLabelText(/Valor/)).toHaveValue("159,90");
  expect(dialog.getByLabelText(/Vencimento/)).toHaveValue("2026-12-20");
  expect(dialog.getByLabelText("Parcelas (1 a 60)")).toHaveValue(1);
  expect(dialog.getAllByText("lido do documento")).toHaveLength(5);
  expect(dialog.getByText(C.DOCUMENT_READING_WARNING_LABELS.several_installments)).toBeVisible();
  expect(dialog.getByText(/Lido com inteligência artificial:/)).toBeVisible();
  expect(dialog.getByRole("button", { name: "Cadastrar este fornecedor" })).toBeVisible();
  expectNoCnpjHref();
  expect(dialog.getByRole("button", { name: "Lançar títulos" })).toBeEnabled();
});
it("liga o CNPJ ao fornecedor ativo da lista e ignora categoria inexistente", async () => {
  const supplier = (await createSuppliersMock(admin()).list({})).items[0]!;
  fake.read.mockResolvedValue(
    draft({
      supplier: { supplierId: null, name: supplier.corporateName, cnpj: supplier.cnpj, cpfMasked: null },
      categoryId: cid(999999),
      filled: ["supplier", "categoryId"],
    }),
  );
  mount();
  await upload();
  const d = within(await screen.findByRole("dialog"));
  expect(d.getByLabelText(/Fornecedor/)).toHaveValue(supplier.id);
  expect(d.getByLabelText("Categoria")).toHaveValue("");
  expect(d.queryByRole("button", { name: "Cadastrar este fornecedor" })).not.toBeInTheDocument();
});
it.each(["document.file_invalid", "validation_failed"] as const)(
  "erro %s oferece preenchimento manual",
  async (error) => {
    fake.read.mockRejectedValue(new ProblemError(problemFromCode(error, { detail: "Motivo sintético" })));
    mount();
    await upload();
    expect(
      await screen.findByText(
        error === "document.file_invalid" ? "Motivo sintético" : C.problemCodeInfo(error).message,
      ),
    ).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Preencher manualmente" }));
    const form = within(screen.getByRole("dialog"));
    expect(form.getByLabelText(/^Descrição/)).toHaveValue("");
    // A data de hoje pareceria lida do documento.
    expect(form.getByLabelText(/^Vencimento/)).toHaveValue("");
  },
);
it("status limitado avisa uma vez; falha não impede leitor", async () => {
  fake.status.mockResolvedValue(status({ monthlyLimit: 2, usedThisMonth: 2 }));
  const mounted = mount();
  await userEvent.click(await screen.findByRole("button", { name: "Ler documento" }));
  expect(await screen.findByText(/chegou ao limite deste mês/)).toBeVisible();
  expect(fake.status).toHaveBeenCalledTimes(1);
  mounted.unmount();
  fake.status.mockRejectedValue(new Error("falha"));
  mount();
  await waitFor(() => expect(screen.getByRole("button", { name: "Ler documento" })).toBeEnabled());
});
it("código válido preenche campos vazios, inválido mostra motivo e parcelas desabilitam", async () => {
  mount();
  await userEvent.click(screen.getByRole("button", { name: "Lançamento manual" }));
  const d = within(await screen.findByRole("dialog"));
  fireEvent.change(d.getByLabelText("Vencimento"), { target: { value: "" } });
  fireEvent.change(d.getByLabelText("Código de pagamento"), { target: { value: code() } });
  expect(d.getByLabelText("Valor")).toHaveValue("159,90");
  expect(d.getByLabelText("Vencimento")).toHaveValue("2026-12-20");
  fireEvent.change(d.getByLabelText("Código de pagamento"), { target: { value: "123" } });
  expect(d.getByLabelText("Código de pagamento")).toHaveAttribute("aria-invalid", "true");
  expect(d.getAllByText("O código precisa ter 44, 47 ou 48 dígitos").length).toBeGreaterThan(0);
  fireEvent.change(d.getByLabelText("Parcelas (1 a 60)"), { target: { value: "2" } });
  expect(d.getByLabelText("Código de pagamento")).toBeDisabled();
  expect(d.getByText("Com parcelas, lance o código de cada boleto na parcela dele.")).toBeVisible();
});
it("copia apenas os dígitos no detalhe e anuncia sucesso", async () => {
  const api = createFinanceMock(admin());
  const title = await api.title(cid(1043));
  vi.spyOn(financeData, "createFinanceData").mockReturnValue({
    ...api,
    title: async () => ({ ...title, paymentCode: code() }),
  });
  const user = userEvent.setup();
  const copy = vi.spyOn(navigator.clipboard, "writeText");
  mount(<TitleDetailPage id={title.id} />);
  await user.click(await screen.findByRole("button", { name: "Copiar código" }));
  expect(copy).toHaveBeenCalledWith(code());
  expect(screen.getByText("Código copiado.")).toHaveAttribute("role", "status");
});
it.each([true, false])("despesa fixa com título do mês=%s", async (hasTitle) => {
  const api = createFinanceMock(admin());
  const title = await api.title(cid(1043));
  const update = vi.spyOn(api, "updateTitle");
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(api);
  fake.read.mockResolvedValue(
    draft({
      paymentCode: code(),
      recurringMatch: {
        recurringPayableId: cid(9000),
        description: "Aluguel sintético",
        title: hasTitle ? { id: title.id, dueOn: "2026-12-20", amount: title.amount, version: title.version } : null,
      },
    }),
  );
  mount();
  await upload();
  const d = within(await screen.findByRole("dialog"));
  expect(d.getByText(/Esta conta é da despesa fixa "Aluguel sintético"\./)).toBeVisible();
  if (hasTitle) {
    expect(d.getByRole("button", { name: "Lançar como conta avulsa" })).toBeVisible();
    await userEvent.click(d.getByRole("button", { name: /Atualizar a conta de dezembro de 2026/ }));
    await d.findByRole("button", { name: "Salvar título" });
    expect(d.getByLabelText(/Valor/)).toHaveValue(title.amount.replace(".", ","));
    await userEvent.click(d.getByLabelText("Conferi os dados e confirmo esta operação"));
    await userEvent.click(d.getByRole("button", { name: "Salvar título" }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0]![1]).toMatchObject({ dueOn: "2026-12-20", paymentCode: code() });
    expect(update.mock.calls[0]![1]).not.toHaveProperty("amount");
  } else expect(d.getByText(/A conta deste mês ainda não foi gerada\./)).toBeVisible();
});
it("detalhe da despesa fixa usa o mesmo leitor", async () => {
  const api = createFinanceMock(admin());
  const model = await api.createRecurringPayable({
    unitId: admin().activeUnitId!,
    counterparty: { kind: "other", name: "Contraparte sintética" },
    categoryId: cid(407),
    description: "Despesa fixa sintética",
    amount: "10",
    firstDueOn: "2026-12-01",
  });
  expect(model).toBeDefined();
  fake.read.mockResolvedValue(draft());
  mount(<RecurringDetailPage id={model.id} />);
  await screen.findByRole("button", { name: "Ler a conta do mês" });
  await upload(new File(["sintético"], "conta.png", { type: "image/png" }), "Ler a conta do mês");
  expect(await screen.findByRole("dialog")).toBeVisible();
});

it.each([1, 2])(
  "salva rascunho conferido com %s parcela(s) e só envia código para uma parcela",
  async (installments) => {
    const api = createFinanceMock(admin());
    const create = vi.spyOn(api, "createTitle");
    vi.spyOn(financeData, "createFinanceData").mockReturnValue(api);
    fake.read.mockResolvedValue(
      draft({
        categoryId: cid(407),
        paymentCode: code(),
        filled: ["categoryId", "paymentCode", "amount", "dueOn", "description"],
      }),
    );
    mount();
    await upload();
    const d = within(await screen.findByRole("dialog"));
    expect(create).not.toHaveBeenCalled();
    fireEvent.change(d.getByLabelText("Parcelas (1 a 60)"), { target: { value: String(installments) } });
    await userEvent.click(d.getByLabelText("Conferi os dados e confirmo esta operação"));
    await userEvent.click(d.getByRole("button", { name: "Lançar títulos" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]![0]).toMatchObject({
      amount: "159.90",
      dueOn: "2026-12-20",
      installments,
      paymentCode: installments === 1 ? code() : null,
    });
  },
);
it("não substitui valor e vencimento digitados ao colar o código", async () => {
  mount();
  await userEvent.click(screen.getByRole("button", { name: "Lançamento manual" }));
  const d = within(await screen.findByRole("dialog"));
  fireEvent.change(d.getByLabelText("Valor"), { target: { value: "200,00" } });
  fireEvent.change(d.getByLabelText("Vencimento"), { target: { value: "2027-01-10" } });
  fireEvent.change(d.getByLabelText("Código de pagamento"), { target: { value: code() } });
  expect(d.getByLabelText("Valor")).toHaveValue("200,00");
  expect(d.getByLabelText("Vencimento")).toHaveValue("2027-01-10");
});
it("atualização a conferir usa valor lido e permite apagar o código", async () => {
  const api = createFinanceMock(admin());
  const original = await api.title(cid(1043));
  const title = { ...original, status: "to_review" as const, paymentCode: code() };
  vi.spyOn(api, "title").mockResolvedValue(title);
  const update = vi.spyOn(api, "updateTitle").mockResolvedValue(title);
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(api);
  fake.read.mockResolvedValue(
    draft({
      paymentCode: code(),
      recurringMatch: {
        recurringPayableId: cid(9000),
        description: "Aluguel",
        title: { id: title.id, dueOn: "2026-12-20", amount: title.amount, version: title.version },
      },
    }),
  );
  mount();
  await upload();
  const d = within(await screen.findByRole("dialog"));
  await userEvent.click(d.getByRole("button", { name: /Atualizar a conta de/ }));
  await d.findByRole("button", { name: "Salvar título" });
  expect(d.getByLabelText(/Valor/)).toHaveValue("159,90");
  fireEvent.change(d.getByLabelText(/^Código de pagamento/), { target: { value: "" } });
  await userEvent.click(d.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(d.getByRole("button", { name: "Salvar título" }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(title.id, expect.objectContaining({ amount: "159.90", paymentCode: null })),
  );
});
it("lançar como avulsa não atualiza o título encontrado e respeita suppliers.manage", async () => {
  fake.read.mockResolvedValue(
    draft({
      recurringMatch: {
        recurringPayableId: cid(9000),
        description: "Aluguel",
        title: { id: cid(1043), dueOn: "2026-12-20", amount: "10.00", version: 1 },
      },
    }),
  );
  const s = admin();
  s.networkPermissions = s.networkPermissions.filter((p) => p !== "suppliers.manage");
  mount(<TitlesPage direction="payable" />, s);
  await upload();
  const d = within(await screen.findByRole("dialog"));
  await userEvent.click(d.getByRole("button", { name: "Lançar como conta avulsa" }));
  expect(d.getByRole("button", { name: "Lançar títulos" })).toBeVisible();
  expect(d.getByLabelText(/Descrição/)).toHaveValue("Conta sintética");
  expect(d.queryByRole("button", { name: "Cadastrar este fornecedor" })).not.toBeInTheDocument();
});

function expectNoCnpjHref() {
  for (const element of document.querySelectorAll("[href]")) {
    const href = decodeURIComponent(element.getAttribute("href")!);
    expect(href).not.toContain("12345678000195");
    expect(href).not.toContain(C.formatCnpj("12345678000195"));
  }
}
function editTitleFields(d: ReturnType<typeof within>) {
  fireEvent.change(d.getByLabelText(/Descrição/), { target: { value: "Descrição conferida pela pessoa" } });
  fireEvent.change(d.getByLabelText(/Valor/), { target: { value: "200,00" } });
  fireEvent.change(d.getByLabelText(/Vencimento/), { target: { value: "2027-01-10" } });
  fireEvent.change(d.getByLabelText("Categoria"), { target: { value: cid(407) } });
  fireEvent.change(d.getByLabelText(/^Código de pagamento/), { target: { value: code() } });
  fireEvent.change(d.getByLabelText(/Número do documento/), { target: { value: "DOC-EDITADO" } });
}
function expectTitleFields(d: ReturnType<typeof within>) {
  expect(d.getByLabelText(/Descrição/)).toHaveValue("Descrição conferida pela pessoa");
  expect(d.getByLabelText(/Valor/)).toHaveValue("200,00");
  expect(d.getByLabelText(/Vencimento/)).toHaveValue("2027-01-10");
  expect(d.getByLabelText("Categoria")).toHaveValue(cid(407));
  expect(d.getByLabelText(/^Código de pagamento/)).toHaveValue(C.formatDigitableLine(code()));
  expect(d.getByLabelText(/Número do documento/)).toHaveValue("DOC-EDITADO");
}
it("cadastra no mesmo diálogo, preserva o título e recarrega fornecedores para a próxima leitura", async () => {
  const api = createFinanceMock(admin());
  const createTitle = vi.spyOn(api, "createTitle");
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(api);
  const suppliers = createSuppliersMock(admin());
  const createSupplier = vi.spyOn(suppliers, "create");
  const listSuppliers = vi.spyOn(suppliers, "list");
  vi.spyOn(suppliersData, "createSuppliersData").mockReturnValue(suppliers);
  fake.read.mockResolvedValue(draft());
  mount();
  await upload();
  const dialog = await screen.findByRole("dialog", { name: "Conferir lançamento" });
  const d = within(dialog);
  const originalUrl = window.location.href;
  expect(d.getByText(C.DOCUMENT_READING_WARNING_LABELS.supplier_not_registered)).toBeVisible();
  editTitleFields(d);
  expectNoCnpjHref();
  await userEvent.click(d.getByRole("button", { name: "Cadastrar este fornecedor" }));
  expect(screen.getAllByRole("dialog")).toEqual([dialog]);
  expect(d.queryByLabelText(/Descrição/)).not.toBeInTheDocument();
  expect(d.getByLabelText("CNPJ")).toHaveValue(C.formatCnpj("12345678000195"));
  await waitFor(() => expect(d.getByLabelText("Razão social")).toHaveValue("EMPRESA SIMULADA 0001 LTDA"));
  expect(d.getByLabelText("Nome fantasia")).toHaveValue("SIMULADA 0001");
  expectNoCnpjHref();
  await userEvent.click(d.getByRole("button", { name: "Salvar" }));
  expect(await d.findByText("Fornecedor cadastrado.")).toHaveAttribute("role", "status");
  const supplier = (await createSupplier.mock.results[0]!.value) as C.Supplier;
  expectTitleFields(d);
  expect(d.getByLabelText("Tipo de contraparte")).toHaveValue("supplier");
  expect(d.getByLabelText(/Fornecedor/)).toHaveValue(supplier.id);
  expect(d.getByRole("option", { name: supplier.corporateName })).toHaveValue(supplier.id);
  expect(d.queryByText(C.DOCUMENT_READING_WARNING_LABELS.supplier_not_registered)).not.toBeInTheDocument();
  expect(d.queryByText(/Fornecedor sintético novo/)).not.toBeInTheDocument();
  expect(d.queryByRole("button", { name: "Cadastrar este fornecedor" })).not.toBeInTheDocument();
  expectNoCnpjHref();
  expect(window.location.href).toBe(originalUrl);
  expect(fake.read).toHaveBeenCalledTimes(1);
  expect(createTitle).not.toHaveBeenCalled();
  const callsBeforeSave = listSuppliers.mock.calls.length;
  await userEvent.click(d.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(d.getByRole("button", { name: "Lançar títulos" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(createTitle).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      description: "Descrição conferida pela pessoa",
      amount: "200.00",
      dueOn: "2027-01-10",
      categoryId: cid(407),
      paymentCode: code(),
      counterparty: { kind: "supplier", supplierId: supplier.id },
    }),
  );
  await waitFor(() => expect(listSuppliers.mock.calls.length).toBeGreaterThan(callsBeforeSave));
  await upload();
  const next = within(await screen.findByRole("dialog"));
  expect(next.getByLabelText(/Fornecedor/)).toHaveValue(supplier.id);
  expect(next.queryByRole("button", { name: "Cadastrar este fornecedor" })).not.toBeInTheDocument();
  expect(next.queryByText(C.DOCUMENT_READING_WARNING_LABELS.supplier_not_registered)).not.toBeInTheDocument();
});
it("voltar ao lançamento preserva os campos e permite continuar sem repetir a leitura", async () => {
  fake.read.mockResolvedValue(draft());
  mount();
  await upload();
  const dialog = await screen.findByRole("dialog", { name: "Conferir lançamento" });
  const d = within(dialog);
  editTitleFields(d);
  await userEvent.click(d.getByRole("button", { name: "Cadastrar este fornecedor" }));
  await d.findByText(C.CNPJ_LOOKUP_SOURCE_LABELS.simulated);
  await userEvent.click(d.getByRole("button", { name: "Voltar ao lançamento" }));
  expect(screen.getByRole("dialog")).toBe(dialog);
  expectTitleFields(d);
  expect(d.getByLabelText(/Descrição/)).toHaveFocus();
  expect(d.getByLabelText("Tipo de contraparte")).toHaveValue("other");
  expect(d.getByText(C.DOCUMENT_READING_WARNING_LABELS.supplier_not_registered)).toBeVisible();
  expect(d.getByRole("button", { name: "Cadastrar este fornecedor" })).toBeVisible();
  expect(fake.read).toHaveBeenCalledTimes(1);
  expectNoCnpjHref();
});
it.each([null, "123"])("não oferece cadastro para CNPJ inválido ou ausente: %s", async (cnpj) => {
  fake.read.mockResolvedValue(
    draft({ supplier: { supplierId: null, name: "Sem CNPJ válido", cnpj, cpfMasked: null } }),
  );
  mount();
  await upload();
  const d = within(await screen.findByRole("dialog"));
  expect(d.queryByRole("button", { name: "Cadastrar este fornecedor" })).not.toBeInTheDocument();
});
