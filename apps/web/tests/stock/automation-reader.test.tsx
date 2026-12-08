import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as data from "@/features/stock/data";
import { CodeReader } from "@/features/stock/scan/code-reader";
beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(data, "barcodePhotoReaderAvailable").mockReturnValue(true);
});
it("Enter lê sem enviar o formulário, limpa o campo e anuncia apenas GTIN, lote e validade", () => {
  const onRead = vi.fn(),
    submit = vi.fn();
  render(
    <form method="post" onSubmit={submit}>
      <CodeReader onRead={onRead} />
    </form>,
  );
  const input = screen.getByLabelText("Código do frasco ou da caixa");
  fireEvent.change(input, { target: { value: "(01)07891234567895(17)271231(10)ABC(21)SERIE-SECRETA" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(submit).not.toHaveBeenCalled();
  expect(onRead).toHaveBeenCalledWith(
    expect.objectContaining({ reading: expect.objectContaining({ lot: "ABC", serial: "SERIE-SECRETA" }) }),
  );
  expect(input).toHaveValue("");
  expect(screen.getByText(/Última leitura/)).toHaveTextContent("31/12/2027");
  expect(screen.queryByText(/SERIE-SECRETA/)).not.toBeInTheDocument();
});
it.each([{ key: "GroupSeparator" }, { key: "]", ctrlKey: true }])("insere GS por $key", (event) => {
  const onRead = vi.fn();
  render(<CodeReader onRead={onRead} />);
  const input = screen.getByLabelText("Código do frasco ou da caixa") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "010789123456789510ABC" } });
  input.setSelectionRange(input.value.length, input.value.length);
  fireEvent.keyDown(input, event);
  expect(input.value.endsWith(String.fromCharCode(29))).toBe(true);
  fireEvent.change(input, { target: { value: input.value + "17271231" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onRead.mock.calls[0]![0].reading).toMatchObject({ lot: "ABC", expiresOn: "2027-12-31", problems: [] });
});
it.each([["(10)A"], ["(10)A", "(10)B"], []])("trata foto com códigos %j", async (...codes: string[]) => {
  // Cada linha do it.each é uma lista de argumentos; conserva os códigos lidos.
  vi.spyOn(data, "detectProductCodes").mockResolvedValue(codes);
  const onRead = vi.fn();
  render(<CodeReader onRead={onRead} />);
  const file = await screen.findByLabelText("Fotografar o código");
  expect(file).toHaveAttribute("capture", "environment");
  fireEvent.change(file, { target: { files: [new File(["foto"], "foto.jpg", { type: "image/jpeg" })] } });
  if (codes.length === 1) await waitFor(() => expect(onRead).toHaveBeenCalledOnce());
  else if (codes.length > 1) {
    const option = await screen.findByRole("button", { name: /Código 2:/ });
    expect(onRead).not.toHaveBeenCalled();
    fireEvent.click(option);
    expect(onRead.mock.calls[0]![0].reading.lot).toBe("B");
  } else {
    expect(
      await screen.findByText("Não achamos código na foto. Aproxime, ilumine e tente de novo, ou digite o lote."),
    ).toBeVisible();
    expect(onRead).not.toHaveBeenCalled();
  }
});
