import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { createFinanceMock } from "@/mocks/commerce/finance";
import * as financeData from "@/features/finance/data";
import { TitlesPage, TitleDetailPage } from "@/features/finance/titles";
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

let api: ReturnType<typeof createFinanceMock>;
let title: C.FinanceTitle;
beforeEach(async () => {
  vi.restoreAllMocks();
  reset();
  for (const f of Object.values(fake)) f.mockReset();
  fake.status.mockResolvedValue({
    aiEnabled: false,
    ocrEnabled: false,
    monthlyLimit: 0,
    usedThisMonth: 0,
    estimatedCostUsd: "0.00",
  });
  fake.toStore.mockImplementation((file: File) => Promise.resolve({ file, sha256: "a".repeat(64) }));
  fake.matches.mockResolvedValue([]);
  fake.attach.mockResolvedValue({});
  fake.attachments.mockResolvedValue([]);
  api = createFinanceMock(admin());
  title = {
    ...(await api.title(cid(1043))),
    description: "Nota fiscal nº 4521 (série 1)",
    status: "to_review",
    amount: "1200.00",
    openAmount: "1200.00",
    settledAmount: "0.00",
    dueOn: null,
    documentNumber: "4521",
    paymentCode: null,
    installments: 1,
  } as C.FinanceTitle;
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(api);
});

const draft = (extra: Partial<C.FinanceTitleDocumentDraft> = {}): C.FinanceTitleDocumentDraft => ({
  ...emptyFinanceDraft({ source: "local", kind: "boleto", warnings: [] }),
  description: "Boleto 4521",
  documentNumber: "4521",
  amount: "1200.00",
  dueOn: "2027-01-15",
  filled: ["description", "documentNumber", "amount", "dueOn"],
  ...extra,
});
const match = (extra: Partial<C.FinanceDocumentMatch> = {}): C.FinanceDocumentMatch => ({
  title: title as C.FinanceDocumentMatch["title"],
  level: "exact",
  reasons: ["same_document_number", "same_amount", "no_due_date"],
  action: "link",
  replacesPaymentCode: false,
  parcel: 0,
  ...extra,
});
const file = (name = "boleto.pdf") => new File(["sintético"], name, { type: "application/pdf" });
async function read(chosen = file()) {
  render(
    <SessionProvider session={admin()}>
      <TitlesPage direction="payable" />
    </SessionProvider>,
  );
  const open = await screen.findByRole("button", { name: "Ler documento" });
  await waitFor(() => expect(open).toBeEnabled());
  await userEvent.click(open);
  fireEvent.change(screen.getByLabelText("Arquivo do documento"), { target: { files: [chosen] } });
  await waitFor(() => expect(screen.queryByRole("list", { name: "Etapas da leitura" })).not.toBeInTheDocument());
  return within(screen.getByRole("dialog"));
}
const confirm = (d: ReturnType<typeof within>) =>
  userEvent.click(d.getByLabelText("Conferi os dados e confirmo esta operação"));

it("boleto da nota sem vencimento: oferece vincular, completa a conta e guarda o arquivo, sem lançar outra", async () => {
  const create = vi.spyOn(api, "createTitle");
  fake.read.mockResolvedValue(draft());
  fake.matches.mockResolvedValue([match()]);
  fake.link.mockResolvedValue([{ ...title, dueOn: "2027-01-15" }]);
  const d = await read();
  expect(d.getByRole("heading", { name: "Encontramos a conta deste documento" })).toBeVisible();
  const card = within(d.getByRole("article", { name: title.description }));
  expect(card.getByText("Sem vencimento", { selector: "li" })).toBeVisible();
  expect(card.getByText(/O valor total da conta continua R\$\s1\.200,00/)).toBeVisible();
  expect(card.getByLabelText("Vencimento", { selector: "input" })).toHaveValue("2027-01-15");
  expect(fake.link).not.toHaveBeenCalled();
  await userEvent.click(card.getByRole("button", { name: "Vincular ao título existente" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(fake.link).toHaveBeenCalledExactlyOnceWith({
    documentNumber: "4521",
    titles: [
      {
        titleId: title.id,
        version: title.version,
        parcels: [{ dueOn: "2027-01-15", amount: "1200.00", paymentCode: null }],
      },
    ],
  });
  expect(fake.attach).toHaveBeenCalledExactlyOnceWith(title.id, expect.any(File));
  expect(create).not.toHaveBeenCalled();
  expect(screen.getByText(/Documento vinculado à conta que já existia\. O arquivo ficou guardado/)).toBeVisible();
});

it("boleto de valor diferente: pede para confirmar que é a mesma conta e mantém o valor dela", async () => {
  fake.read.mockResolvedValue(draft({ amount: "1180.00" }));
  fake.matches.mockResolvedValue([match({ reasons: ["same_document_number", "no_due_date"] })]);
  fake.link.mockResolvedValue([title]);
  const d = await read();
  await userEvent.click(d.getByRole("button", { name: "Vincular ao título existente" }));
  expect(await d.findByText("Confirme que é a mesma conta")).toBeVisible();
  expect(fake.link).not.toHaveBeenCalled();
  await userEvent.click(d.getByLabelText("É a mesma conta"));
  await userEvent.click(d.getByRole("button", { name: "Vincular ao título existente" }));
  await waitFor(() => expect(fake.link).toHaveBeenCalledTimes(1));
  expect((fake.link.mock.calls[0]![0] as C.FinanceTitleLinkDocumentRequest).titles[0]!.parcels[0]!.amount).toBe(
    "1200.00",
  );
});

it("duas parcelas da nota: divide a mesma conta e confere a soma", async () => {
  fake.read.mockResolvedValue(
    draft({
      parcels: [
        { dueOn: "2027-01-15", amount: "600.00", paymentCode: null },
        { dueOn: "2027-02-15", amount: "600.00", paymentCode: null },
      ],
    }),
  );
  fake.matches.mockResolvedValue([match({ action: "split", parcel: null, reasons: ["same_document_number"] })]);
  fake.link.mockResolvedValue([title, title]);
  const d = await read();
  const second = within(d.getByRole("group", { name: "Parcela 2" }));
  fireEvent.change(second.getByLabelText("Valor da parcela 2"), { target: { value: "500,00" } });
  await userEvent.click(d.getByRole("button", { name: "Dividir em 2 parcelas" }));
  expect(await d.findByText(/A soma precisa ser R\$\s1\.200,00/)).toBeVisible();
  expect(fake.link).not.toHaveBeenCalled();
  fireEvent.change(second.getByLabelText("Valor da parcela 2"), { target: { value: "600,00" } });
  await userEvent.click(d.getByRole("button", { name: "Dividir em 2 parcelas" }));
  await waitFor(() => expect(fake.link).toHaveBeenCalledTimes(1));
  expect((fake.link.mock.calls[0]![0] as C.FinanceTitleLinkDocumentRequest).titles[0]!.parcels).toEqual([
    { dueOn: "2027-01-15", amount: "600.00", paymentCode: null },
    { dueOn: "2027-02-15", amount: "600.00", paymentCode: null },
  ]);
});

it("um boleto de metade da nota: a outra metade fica numa parcela sem vencimento", async () => {
  fake.read.mockResolvedValue(draft({ amount: "600.00" }));
  fake.matches.mockResolvedValue([match({ action: "split", parcel: null })]);
  fake.link.mockResolvedValue([title, title]);
  const d = await read();
  await userEvent.click(d.getByRole("button", { name: "Dividir em 2 parcelas" }));
  await waitFor(() => expect(fake.link).toHaveBeenCalledTimes(1));
  expect((fake.link.mock.calls[0]![0] as C.FinanceTitleLinkDocumentRequest).titles[0]!.parcels).toEqual([
    { dueOn: "2027-01-15", amount: "600.00", paymentCode: null },
    { dueOn: null, amount: "600.00", paymentCode: null },
  ]);
});

it("documento já lançado: avisa, leva à conta e não oferece lançar de novo", async () => {
  fake.read.mockResolvedValue(draft());
  fake.matches.mockResolvedValue([
    match({ level: "duplicate", action: "none", reasons: ["same_file", "same_payment_code"] }),
  ]);
  const d = await read();
  expect(d.getByRole("heading", { name: "Este documento já está no sistema" })).toBeVisible();
  expect(d.getByRole("link", { name: title.description })).toHaveAttribute("href", `/financeiro/titulos/${title.id}`);
  expect(d.getByText("O arquivo já está guardado nesta conta.")).toBeVisible();
  expect(d.queryByRole("button", { name: /Vincular|lançar conta nova/ })).not.toBeInTheDocument();
});

it("na dúvida, mostra a candidata fechada e deixa lançar conta nova", async () => {
  fake.read.mockResolvedValue(draft());
  fake.matches.mockResolvedValue([match({ level: "possible", reasons: ["same_supplier", "same_amount"] })]);
  const d = await read();
  expect(d.getByRole("heading", { name: "Esta conta pode já existir" })).toBeVisible();
  expect(d.queryByRole("button", { name: "Vincular ao título existente" })).not.toBeInTheDocument();
  await userEvent.click(d.getByRole("button", { name: "Não é esta: lançar conta nova" }));
  expect(d.getByRole("button", { name: "Lançar títulos" })).toBeEnabled();
});

it("ler de novo mantém o que a pessoa corrigiu, mais de uma vez", async () => {
  fake.read.mockResolvedValue(draft());
  const d = await read();
  fireEvent.change(d.getByLabelText(/^Valor/), { target: { value: "1.150,00" } });
  for (let i = 0; i < 2; i++) {
    await userEvent.click(d.getByRole("button", { name: "Ler de novo" }));
    await waitFor(() => expect(d.getByLabelText(/^Valor/)).toHaveValue("1.150,00"));
    expect(d.getByLabelText(/^Vencimento/)).toHaveValue("2027-01-15");
  }
  expect(fake.read).toHaveBeenCalledTimes(3);
});

it("trocar por outro documento usa os dados do novo, sem as correções do anterior", async () => {
  fake.read.mockResolvedValueOnce(draft()).mockResolvedValueOnce(draft({ amount: "300.00" }));
  const d = await read();
  fireEvent.change(d.getByLabelText(/^Valor/), { target: { value: "1.150,00" } });
  await userEvent.click(d.getByRole("button", { name: "Trocar arquivo" }));
  fireEvent.change(d.getByLabelText("Arquivo do documento"), { target: { files: [file("outro.pdf")] } });
  await waitFor(() => expect(d.getByLabelText(/^Valor/)).toHaveValue("300,00"));
});

it("sem nada útil: diz o motivo, deixa tentar de novo e guarda o arquivo no preenchimento manual", async () => {
  fake.read.mockResolvedValue(emptyFinanceDraft({ source: "local", kind: "other", warnings: ["pdf_password"] }));
  const create = vi.spyOn(api, "createTitle");
  const d = await read();
  expect(d.getByRole("heading", { name: "Não foi possível ler o documento" })).toBeVisible();
  expect(d.getByRole("alert")).toHaveTextContent(C.DOCUMENT_READING_WARNING_LABELS.pdf_password);
  await userEvent.click(d.getByRole("button", { name: "Tentar novamente" }));
  await waitFor(() => expect(fake.read).toHaveBeenCalledTimes(2));
  await userEvent.click(await d.findByRole("button", { name: "Preencher manualmente" }));
  fireEvent.change(d.getByLabelText(/^Descrição/), { target: { value: "Conta sintética" } });
  fireEvent.change(d.getByLabelText(/^Valor/), { target: { value: "90,00" } });
  fireEvent.change(d.getByLabelText(/^Vencimento/), { target: { value: "2027-01-15" } });
  fireEvent.change(d.getByLabelText("Categoria"), { target: { value: cid(407) } });
  fireEvent.change(d.getByLabelText(/^Nome da contraparte/), { target: { value: "Contraparte sintética" } });
  await confirm(d);
  await userEvent.click(d.getByRole("button", { name: "Lançar títulos" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(fake.attach).toHaveBeenCalledTimes(1));
});

it("falha só ao guardar o arquivo: a conta não é lançada de novo ao repetir", async () => {
  fake.read.mockResolvedValue(draft());
  fake.matches.mockResolvedValue([match()]);
  fake.link.mockResolvedValue([title]);
  fake.attach.mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")));
  const d = await read();
  await userEvent.click(d.getByRole("button", { name: "Vincular ao título existente" }));
  await userEvent.click(await d.findByRole("button", { name: "Guardar o arquivo de novo" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(fake.link).toHaveBeenCalledTimes(1);
  expect(fake.attach).toHaveBeenCalledTimes(2);
});

it("cancelar a leitura não cria nada, e a resposta atrasada é ignorada", async () => {
  const create = vi.spyOn(api, "createTitle");
  let resolve!: (d: C.FinanceTitleDocumentDraft) => void;
  fake.read.mockReturnValue(new Promise((r) => (resolve = r)));
  render(
    <SessionProvider session={admin()}>
      <TitlesPage direction="payable" />
    </SessionProvider>,
  );
  await userEvent.click(await screen.findByRole("button", { name: "Ler documento" }));
  fireEvent.change(screen.getByLabelText("Arquivo do documento"), { target: { files: [file()] } });
  await userEvent.click(await screen.findByRole("button", { name: "Cancelar" }));
  resolve(draft());
  await Promise.resolve();
  expect(screen.getByRole("button", { name: "Escolher arquivo" })).toBeVisible();
  expect((fake.read.mock.calls[0]![1] as { signal: AbortSignal }).signal.aborted).toBe(true);
  expect(create).not.toHaveBeenCalled();
});

it("parcelas do documento viram uma conta por boleto, com a soma como total", async () => {
  const create = vi.spyOn(api, "createTitle");
  fake.read.mockResolvedValue(
    draft({
      amount: "1200.00",
      documentTotal: "1200.00",
      categoryId: cid(407),
      parcels: [
        { dueOn: "2027-01-15", amount: "600.00", paymentCode: null },
        { dueOn: "2027-02-15", amount: "600.00", paymentCode: null },
      ],
    }),
  );
  const d = await read();
  expect(d.getByText(/^Soma: R\$\s1\.200,00/)).toBeVisible();
  expect(d.queryByLabelText("Parcelas (1 a 60)")).not.toBeInTheDocument();
  fireEvent.change(d.getByLabelText("Categoria"), { target: { value: cid(407) } });
  fireEvent.change(d.getByLabelText(/^Nome da contraparte/), { target: { value: "Contraparte sintética" } });
  await confirm(d);
  await userEvent.click(d.getByRole("button", { name: "Lançar títulos" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(create.mock.calls[0]![0]).toMatchObject({
    amount: "1200.00",
    installments: 2,
    dueOn: "2027-01-15",
    parcels: [
      { dueOn: "2027-01-15", amount: "600.00" },
      { dueOn: "2027-02-15", amount: "600.00" },
    ],
  });
});

it("detalhe da conta lista os arquivos e abre a visualização", async () => {
  fake.attachments.mockResolvedValue([
    {
      id: cid(77),
      titleId: title.id,
      fileName: "boleto.pdf",
      contentType: "application/pdf",
      sizeBytes: 2048,
      created: { at: "2026-12-22T12:00:00.000Z", userId: cid(1), name: "Pessoa Sintética" },
    },
  ]);
  fake.attachmentFile.mockResolvedValue(new Blob(["x"]));
  render(
    <SessionProvider session={admin()}>
      <TitleDetailPage id={cid(1043)} />
    </SessionProvider>,
  );
  await userEvent.click(await screen.findByRole("button", { name: "Ver boleto.pdf" }));
  expect(await screen.findByRole("dialog", { name: "Documento da conta" })).toBeVisible();
  expect(fake.attachmentFile).toHaveBeenCalledWith(cid(77));
});
