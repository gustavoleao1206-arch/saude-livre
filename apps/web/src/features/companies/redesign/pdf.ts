"use client";
// Referência: ADR-0067.
//
// O leitor de PDF da tela de conferência (pdfjs-dist, só no navegador e só quando um documento abre). Desenha as páginas num
// canvas, para marcar o trecho de onde cada campo saiu. Não executa script, formulário nem link do PDF, e o arquivo vem da
// API, nunca de fora.
import type { PDFDocumentProxy } from "pdfjs-dist";

export interface OpenPdf {
  doc: PDFDocumentProxy;
  close: () => void;
}

/** Os decodificadores das páginas escaneadas (JBIG2 e JPEG 2000), servidos pelo próprio site. */
const decoders: Record<string, () => URL> = {
  "jbig2.wasm": () => new URL("pdfjs-dist/wasm/jbig2.wasm", import.meta.url),
  "openjpeg.wasm": () => new URL("pdfjs-dist/wasm/openjpeg.wasm", import.meta.url),
};
class Decoders {
  async fetch({ filename }: { kind: string; filename: string }) {
    const url = decoders[filename]?.();
    if (!url) throw new Error("Decodificador não disponível");
    const response = await fetch(url);
    if (!response.ok) throw new Error("Decodificador não disponível");
    return new Uint8Array(await response.arrayBuffer());
  }
}

export async function openPdf(file: Blob): Promise<OpenPdf> {
  const [pdfjs, buffer] = await Promise.all([import("pdfjs-dist"), file.arrayBuffer()]);
  const port = new Worker(new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url), { type: "module" });
  const worker = pdfjs.PDFWorker.create({ port });
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    worker,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
    // O desenho fica na página: sem um segundo worker nem canvas fora da tela.
    disableWorkerRendering: true,
    BinaryDataFactory: Decoders,
    enableXfa: false,
  });
  const close = () => {
    void task.destroy().finally(() => {
      worker.destroy();
      port.terminate();
    });
  };
  try {
    return { doc: await task.promise, close };
  } catch (error) {
    close();
    throw error;
  }
}
