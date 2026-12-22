import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { prepareZXingModule, writeBarcode } from 'zxing-wasm/writer';
import { readBarcodeDigits } from './barcode.js';

/**
 * (ADR-0064) A leitura do código de barras da foto. O código de teste é desenhado aqui mesmo, pelo gravador da própria
 * biblioteca (sem imagem guardada no repositório e sem documento real).
 */

/** Boleto: 44 dígitos em ITF (banco 237, com o DV geral conferido pelo `parsePaymentCode` de quem chama). */
const BOLETO_BARCODE = '23799739000002600033812860007827132950004633';
/** DANFE: a chave de acesso de 44 dígitos, em Code 128. */
const NFE_KEY = '26261112345678000195550010000969091000969098';
/** O GTIN da caixa da vacina, em ITF-14: o tamanho errado, para o filtro recusar. */
const GTIN14 = '17891234560017';

async function png(text: string, format: 'ITF' | 'Code128'): Promise<Buffer> {
  const result = await writeBarcode(text, { format, scale: 3 });
  if (result.error || !result.image) throw new Error(`não desenhou o código: ${result.error}`);
  return Buffer.from(await result.image.arrayBuffer());
}

beforeAll(async () => {
  // O gravador também busca o WebAssembly numa CDN por padrão: nos testes, o arquivo local (a leitura faz o mesmo).
  const wasm = await readFile(fileURLToPath(import.meta.resolve('zxing-wasm/writer/zxing_writer.wasm')));
  await prepareZXingModule({
    overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) },
    fireImmediately: true,
  });
}, 30_000);

describe('readBarcodeDigits', () => {
  it('lê o código de barras do boleto na foto (ITF, 44 dígitos)', async () => {
    expect(await readBarcodeDigits(await png(BOLETO_BARCODE, 'ITF'), 'image/jpeg')).toEqual([BOLETO_BARCODE]);
  });

  it('lê a chave de acesso da DANFE (Code 128, 44 dígitos)', async () => {
    expect(await readBarcodeDigits(await png(NFE_KEY, 'Code128'), 'image/png')).toEqual([NFE_KEY]);
  });

  it('recusa o código de outro tamanho, como o GTIN da caixa da vacina', async () => {
    expect(await readBarcodeDigits(await png(GTIN14, 'ITF'), 'image/png')).toEqual([]);
  });

  it('não lê o que o leitor de imagem não abre (WebP e PDF ficam com o caminho de sempre)', async () => {
    const image = await png(BOLETO_BARCODE, 'ITF');
    expect(await readBarcodeDigits(image, 'image/webp')).toEqual([]);
    expect(await readBarcodeDigits(image, 'application/pdf')).toEqual([]);
  });

  it('devolve a lista vazia sem estourar quando a imagem não presta', async () => {
    expect(await readBarcodeDigits(Buffer.from('nem imagem é'), 'image/jpeg')).toEqual([]);
    expect(await readBarcodeDigits(Buffer.alloc(0), 'image/png')).toEqual([]);
  });

  it('não acha código numa imagem sem código', async () => {
    // PNG 1x1 branco.
    const blank = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    expect(await readBarcodeDigits(blank, 'image/png')).toEqual([]);
  });
});
