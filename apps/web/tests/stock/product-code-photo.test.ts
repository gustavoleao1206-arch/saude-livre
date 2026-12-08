// Leitura dos códigos da foto do frasco ou da caixa (0.51.0, ADR-0045 etapa 2): o `BarcodeDetector` do navegador é
// trocado por um falso; a função nunca lança e só pede os formatos que o navegador lê.
import { afterEach, describe, expect, it, vi } from "vitest";
import { barcodePhotoReaderAvailable, detectProductCodes } from "@/features/stock/data";

const GS = String.fromCharCode(29);
const photo = new Blob(["foto"], { type: "image/jpeg" });

function install(found: string[], supported = ["data_matrix", "qr_code", "ean_13", "code_128"], fails = false) {
  const asked: string[][] = [];
  class FakeDetector {
    constructor(options: { formats: string[] }) {
      asked.push(options.formats);
    }
    static getSupportedFormats = async () => supported;
    async detect() {
      if (fails) throw new Error("falhou");
      return found.map((rawValue) => ({ rawValue }));
    }
  }
  const close = vi.fn();
  vi.stubGlobal("BarcodeDetector", FakeDetector);
  vi.stubGlobal("createImageBitmap", async () => ({ close }));
  return { asked, close };
}

afterEach(() => vi.unstubAllGlobals());

describe("códigos da foto do frasco", () => {
  it("devolve os textos sem repetir, pede só os formatos suportados e fecha a imagem", async () => {
    const code = `01078912345678951727063010LOTE-A${GS}21S1`;
    const { asked, close } = install([code, code, "7891234567895"]);
    expect(barcodePhotoReaderAvailable()).toBe(true);
    expect(await detectProductCodes(photo)).toEqual([code, "7891234567895"]);
    expect(asked).toEqual([["data_matrix", "qr_code", "ean_13", "code_128"]]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("sem leitor no navegador, sem formato útil ou com erro, devolve vazio sem lançar", async () => {
    expect(barcodePhotoReaderAvailable()).toBe(false);
    expect(await detectProductCodes(photo)).toEqual([]);
    install(["x"], ["aztec"]);
    expect(await detectProductCodes(photo)).toEqual([]);
    install(["x"], undefined, true);
    expect(await detectProductCodes(photo)).toEqual([]);
  });
});
