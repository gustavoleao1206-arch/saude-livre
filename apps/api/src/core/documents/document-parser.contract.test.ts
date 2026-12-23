import { afterEach, describe, expect, it } from 'vitest';
import {
  contractPdf,
  corporateContract,
  digitalContract,
  SAMPLE_CLIENT,
  SAMPLE_CLINIC,
} from '../../../test/support/contract-documents.js';
import { DocumentParser, type DocumentParsing } from './document-parser.js';

/** O contrato aberto na thread de verdade, com os limites dela. */
describe('contrato na thread', () => {
  const parser = new DocumentParser({ stepMs: 20_000, heapMb: 320 });
  let open: DocumentParsing | null = null;
  afterEach(() => open?.close());
  const start = (): DocumentParsing => (open = parser.open(Date.now() + 30_000));

  it('abre, diz o que há em cada página e lê os campos', async () => {
    const parsing = start();
    const bytes = digitalContract(corporateContract({ client: SAMPLE_CLIENT, clinic: SAMPLE_CLINIC }));
    expect(await parsing.contract(bytes, 80)).toEqual({ problem: null, pages: ['text', 'text', 'text'], more: false });
    const reading = await parsing.contractFields([]);
    expect(reading?.facts.endsOn?.[0]?.value).toBe('2027-12-31');
    expect(reading?.prices).toHaveLength(40);
  });

  it('separa a página escaneada e entrega a imagem no lugar dela', async () => {
    const parsing = start();
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(400, 7)]);
    const bytes = contractPdf([
      [
        {
          x: 60,
          y: 90,
          text: 'CONTRATO DE VACINAÇÃO com texto digital na primeira página, e o resto escaneado, como acontece em muitos casos.',
        },
      ],
      { jpeg, width: 1240, height: 1754 },
    ]);
    expect(await parsing.contract(bytes, 80)).toMatchObject({ pages: ['text', 'image'] });
    const images = await parsing.contractImage(2, 80);
    expect(images).toHaveLength(1);
    expect(images![0]).toMatchObject({ format: 'jpeg', width: 1240, height: 1754, box: { x: 0, y: 0, w: 1, h: 1 } });
    expect(Buffer.from(images![0]!.data).equals(jpeg)).toBe(true);
    expect(await parsing.contractImage(1, 80)).toEqual([]);
  });

  it('para no limite de páginas e reconhece o arquivo com defeito', async () => {
    const page = [{ x: 60, y: 90, text: 'Texto de uma folha do contrato, igual em todas as folhas.' }];
    const parsing = start();
    const many = await parsing.contract(contractPdf(Array.from({ length: 5 }, () => page)), 3);
    expect(many).toMatchObject({ pages: ['text', 'text', 'text'], more: true });
    expect(await parsing.contract(Buffer.from('%PDF-1.4\nlixo'), 80)).toMatchObject({ problem: 'damaged' });
  });
});
