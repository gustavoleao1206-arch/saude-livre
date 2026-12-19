import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import * as facade from "@/features/stock/data";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { StockAttachments } from "@/features/stock/attachments";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId } from "./fixtures";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-12-11T15:00:00Z";
});
async function setup(canUpload = true) {
  const api = createStockMock(admin());
  const p = (await api.pendingDisposals({ unitId })).items[0]!;
  const d = await api.createDisposal({
    unitId,
    movementIds: [p.movementId],
    destination: "health_authority",
    disposedOn: "2026-12-11",
  });
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  const upload = vi.spyOn(api, "uploadAttachment");
  const attachment: C.StockAttachment = {
    id: "90000000-0000-4000-8000-000000000001",
    ownerType: "disposal",
    ownerId: d.id,
    fileName: "Comprovante sintético.pdf",
    contentType: "application/pdf",
    sizeBytes: 1024,
    document: null,
    created: d.created,
  };
  return {
    api,
    upload,
    attachment,
    mount: () =>
      render(
        <SessionProvider session={admin()}>
          <StockAttachments ownerType="disposal" ownerId={d.id} canUpload={canUpload} />
        </SessionProvider>,
      ),
  };
}
const pdf = () => new File(["%PDF-1.4 sintético"], "comprovante.pdf", { type: "application/pdf" });
it("recusa tipo e tamanho antes de enviar; anuncia envio e atualiza a lista", async () => {
  const s = await setup();
  s.mount();
  await screen.findByText("Nenhum arquivo anexado.");
  const input = screen.getByLabelText("Escolher comprovante ou documento");
  fireEvent.change(input, { target: { files: [new File(["x"], "arquivo.html", { type: "text/html" })] } });
  expect(screen.getByRole("alert")).toHaveTextContent("Tipo recusado");
  const big = pdf();
  Object.defineProperty(big, "size", { value: C.STOCK_ATTACHMENT_MAX_BYTES + 1 });
  fireEvent.change(input, { target: { files: [big] } });
  expect(screen.getByRole("alert")).toHaveTextContent("no máximo 5 MB");
  expect(s.upload).not.toHaveBeenCalled();
  let done!: (a: C.StockAttachment) => void;
  s.upload.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  fireEvent.change(input, { target: { files: [pdf()] } });
  // Sem dizer o que o arquivo comprova, ele não é enviado: o Contábil precisa do laudo e da prova da inutilização.
  await userEvent.click(screen.getByRole("button", { name: "Enviar arquivo" }));
  expect(s.upload).not.toHaveBeenCalled();
  await userEvent.selectOptions(screen.getByLabelText("O que este arquivo comprova"), "destruction_proof");
  await userEvent.click(screen.getByRole("button", { name: "Enviar arquivo" }));
  expect(s.upload).toHaveBeenCalledWith(expect.objectContaining({ document: "destruction_proof" }), expect.any(File));
  expect(screen.getByText("Enviando arquivo…")).toHaveAttribute("aria-live", "polite");
  expect(screen.getByRole("button", { name: "Enviar arquivo" })).toBeDisabled();
  vi.spyOn(s.api, "attachments").mockResolvedValue({ items: [s.attachment] });
  done(s.attachment);
  expect(await screen.findByRole("cell", { name: s.attachment.fileName })).toBeVisible();
  expect(screen.getByText("Arquivo enviado.")).toBeVisible();
});
it("limite de cinco impede escolher e não mostra envio para leitor", async () => {
  const s = await setup();
  const five = (document: C.StockAttachmentDocument | null) => ({
    items: Array.from({ length: 5 }, (_, i) => ({
      ...s.attachment,
      id: `90000000-0000-4000-8000-00000000000${i}`,
      fileName: `${i}.pdf`,
      document,
    })),
  });
  // Os arquivos de antes do tipo do documento não contam: ainda cabem o laudo e a prova.
  const list = vi.spyOn(s.api, "attachments").mockResolvedValue(five(null));
  const old = s.mount();
  expect(await screen.findByText(/0 de 5 arquivos \(e 5 sem o tipo do documento\)/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Enviar arquivo" })).toBeInTheDocument();
  old.unmount();
  list.mockResolvedValue(five("other"));
  const view = s.mount();
  expect(await screen.findByText("Limite de 5 arquivos atingido.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Enviar arquivo" })).not.toBeInTheDocument();
  view.unmount();
  resetSuppliesStore();
  // O reset limpa o relógio da API fictícia; sem isto o descarte de 11/12 fica antes do movimento de hoje.
  suppliesMockControls.now = "2026-12-11T15:00:00Z";
  const read = await setup(false);
  read.mount();
  await screen.findByText("Nenhum arquivo anexado.");
  expect(screen.queryByLabelText("Escolher comprovante ou documento")).not.toBeInTheDocument();
});
it("baixa como arquivo, sem aba ou preview, e revoga a URL temporária", async () => {
  const s = await setup(false);
  vi.spyOn(s.api, "attachments").mockResolvedValue({ items: [s.attachment] });
  vi.spyOn(s.api, "downloadAttachment").mockResolvedValue({ blob: new Blob(["%PDF-1.4"]), fileName: "arquivo.pdf" });
  const create = vi.fn(() => "blob:arquivo-temporario"),
    revoke = vi.fn();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: create });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revoke });
  const open = vi.spyOn(window, "open").mockImplementation(() => null);
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe("arquivo.pdf");
    expect(this.target).toBe("");
  });
  s.mount();
  await userEvent.click(await screen.findByRole("button", { name: `Baixar ${s.attachment.fileName}` }));
  expect(click).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  expect(document.querySelector("iframe, object, embed")).toBeNull();
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:arquivo-temporario"));
});
it("descarte cancelado durante o envio bloqueia novos uploads e mantém o erro em texto", async () => {
  const s = await setup();
  s.upload.mockRejectedValue(new ProblemError(problemFromCode("stock.disposal_cancelled")));
  s.mount();
  await screen.findByText("Nenhum arquivo anexado.");
  fireEvent.change(screen.getByLabelText("Escolher comprovante ou documento"), { target: { files: [pdf()] } });
  await userEvent.selectOptions(screen.getByLabelText("O que este arquivo comprova"), "destruction_proof");
  await userEvent.click(screen.getByRole("button", { name: "Enviar arquivo" }));
  expect(await screen.findByText("Descarte cancelado: não é possível enviar arquivos.")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(C.problemCodeInfo("stock.disposal_cancelled").message);
  expect(screen.queryByRole("button", { name: "Enviar arquivo" })).not.toBeInTheDocument();
});
it("erro de conteúdo e limite concorrente da API aparecem em texto", async () => {
  const s = await setup();
  s.upload.mockRejectedValueOnce(new ProblemError(problemFromCode("stock.attachment_invalid")));
  s.mount();
  await screen.findByText("Nenhum arquivo anexado.");
  fireEvent.change(screen.getByLabelText("Escolher comprovante ou documento"), { target: { files: [pdf()] } });
  await userEvent.selectOptions(screen.getByLabelText("O que este arquivo comprova"), "destruction_proof");
  await userEvent.click(screen.getByRole("button", { name: "Enviar arquivo" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("stock.attachment_invalid").message);
  s.upload.mockRejectedValueOnce(new ProblemError(problemFromCode("stock.attachment_limit")));
  const read = vi.spyOn(s.api, "attachments");
  await userEvent.click(screen.getByRole("button", { name: "Enviar arquivo" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent(C.problemCodeInfo("stock.attachment_limit").message),
  );
  expect(read).toHaveBeenCalled();
});
