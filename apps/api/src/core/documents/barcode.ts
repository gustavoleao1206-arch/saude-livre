import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';

/**
 * (ADR-0037, ADR-0064) Código de barras da FOTO, lido no servidor, de graça: a foto do boleto, da conta de consumo ou
 * da DANFE vira os dígitos do código, que seguem pelo mesmo caminho do texto do PDF (`findDocumentCodes`, com os
 * dígitos verificadores). Antes disso só o `BarcodeDetector` do navegador lia a foto, e ele não existe no Safari nem
 * no Firefox.
 *
 * O arquivo é DADO: fica em memória nesta requisição, nunca vai para log, auditoria ou disco, e o que volta daqui é só
 * uma lista de dígitos — quem chama confere. A leitura é local (WebAssembly no próprio container): nenhuma chamada
 * externa, nenhum custo e nenhum dado saindo da VPS.
 */

/** A foto pode trazer outros códigos (etiqueta, GTIN): só interessam os de 44 (barras), 47 e 48 dígitos. */
const CODE_LENGTHS = new Set([44, 47, 48]);

/** Tipos que o leitor de imagem do WebAssembly (stb_image) abre. O WebP não entra: volta sem código. */
const DECODABLE = new Set(['image/jpeg', 'image/png']);

const READER_OPTIONS: ReaderOptions = {
  /** Códigos lineares das contas brasileiras: boleto e arrecadação (ITF) e a chave da DANFE (Code 128). */
  formats: ['ITF', 'Code128'],
  /** Foto de papel: vale insistir, girar e tentar o negativo; sem isso quase nada é lido fora do escâner. */
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  /** A foto do celular chega com muito mais pixels do que o código precisa. */
  tryDownscale: true,
  maxNumberOfSymbols: 4,
};

/** O módulo sobe uma vez por processo (~1 MB de WebAssembly) e fica. */
let ready: Promise<void> | null = null;

/**
 * Sobe o WebAssembly com o arquivo do próprio `node_modules`. Sem isso a biblioteca o busca numa CDN (jsDelivr) na
 * primeira leitura: em produção isso seria uma chamada externa a cada subida, e um ponto de falha fora da VPS.
 */
async function ensureReady(): Promise<void> {
  ready ??= (async () => {
    const wasm = await readFile(fileURLToPath(import.meta.resolve('zxing-wasm/reader/zxing_reader.wasm')));
    const wasmBinary = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
    await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
  })().catch((error: unknown) => {
    ready = null;
    throw error;
  });
  return ready;
}

/**
 * Os dígitos dos códigos de barras da imagem, sem repetir e na ordem em que aparecem. Lista vazia quando o tipo não é
 * lido aqui, quando não há código legível ou quando o leitor falha: a leitura segue sem o código, como antes.
 */
export async function readBarcodeDigits(bytes: Buffer, mediaType: string): Promise<readonly string[]> {
  if (!DECODABLE.has(mediaType)) return [];
  try {
    await ensureReady();
    const results = await readBarcodes(new Uint8Array(bytes), READER_OPTIONS);
    const digits = new Set<string>();
    for (const result of results) {
      if (!result.isValid) continue;
      const only = result.text.replace(/\D/g, '');
      if (CODE_LENGTHS.has(only.length)) digits.add(only);
    }
    return [...digits];
  } catch {
    // Imagem corrompida, formato que o stb_image não abre ou falha do WebAssembly: segue sem o código.
    return [];
  }
}
