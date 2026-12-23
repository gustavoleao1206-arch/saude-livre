import { describe, expect, it } from 'vitest';
import {
  type Block,
  corporateContract,
  digitalContract,
  formatted,
  recognizedPages,
  SAMPLE_CLIENT,
  SAMPLE_CLINIC,
} from '../../../test/support/contract-documents.js';
import { type ContractReading, type FactKey, readContract } from './contract-reading.js';
import { pdfLayout, wordBox } from './pdf-layout.js';
import { parsePdf } from './pdf-text.js';

const fixture = { client: SAMPLE_CLIENT, clinic: SAMPLE_CLINIC };
function read(blocks: readonly Block[]): ContractReading {
  const parsed = parsePdf(digitalContract(blocks));
  if (!parsed.ok) throw new Error(parsed.reason);
  return readContract(
    pdfLayout(parsed.pdf, { frames: true }).map((page, i) => ({
      number: i + 1,
      words: page.words.map((w) => ({ ...w, box: wordBox(w, page.frame!) })),
    })),
  );
}
const values = (r: ContractReading, key: FactKey): string[] => (r.facts[key] ?? []).map((f) => f.value);
const party = (r: ContractReading, cnpj: string) => {
  const p = r.parties.find((x) => x.cnpj === cnpj)!;
  return {
    role: p.roleText,
    hint: p.hint,
    ...Object.fromEntries(Object.entries(p.fields).map(([k, f]) => [k, f.value])),
  };
};
const prices = (r: ContractReading) => r.prices.map((p) => [p.description, p.itemKind, p.quantity, p.price] as const);

describe('um convênio completo, com a tabela em duas folhas', () => {
  const r = read(corporateContract(fixture));

  it('acha os termos com a página e o trecho', () => {
    expect(r.kind).toBe('contract');
    const single = Object.fromEntries(Object.entries(r.facts).map(([k, v]) => [k, v.map((f) => f.value)]));
    expect(single).toMatchObject({
      externalNumber: ['045/2026'],
      kind: ['agreement'],
      object: [
        'O presente contrato tem por objeto a prestação de serviços de vacinação aos colaboradores da CONTRATANTE, com os preços do Anexo I.',
      ],
      signedOn: ['2026-12-10'],
      startsOn: ['2027-01-01'],
      endsOn: ['2027-12-31'],
      payer: ['company'],
      paymentMethod: ['boleto'],
      paymentTermDays: ['28'],
      paymentTermEvent: ['invoice_issue'],
      lateFinePercent: ['2.00'],
      lateInterestPercent: ['1.00'],
      adjustmentIndex: ['IPCA'],
      adjustmentMonths: ['12'],
      renewal: ['amendment'],
      renewalNoticeDays: ['30'],
      renewalNeedsPriceTable: ['true'],
      terminationNoticeDays: ['60'],
    });
    expect(single.beneficiaries).toHaveLength(1);
    expect(single.eligibility).toHaveLength(1);
    expect(r.facts.discountNotes).toBeUndefined();
    const start = r.facts.startsOn![0]!;
    expect(start.source).toMatchObject({ page: 1, confidence: 100 });
    expect(start.source.quote).toContain('vigorará de 01/01/2027 a 31/12/2027');
    expect(start.source.boxes[0]!.y).toBeGreaterThan(0.2);
    expect(start.source.boxes[0]!.y).toBeLessThan(0.8);
  });

  it('separa as partes pelo papel, com a qualificação de cada uma', () => {
    expect(party(r, SAMPLE_CLIENT.cnpj)).toMatchObject({
      role: 'CONTRATANTE',
      hint: 'client',
      corporateName: SAMPLE_CLIENT.name,
      stateRegistration: '24.123.456-7',
      street: 'Avenida das Indústrias',
      number: '1500',
      complement: 'Galpão 3',
      district: 'Distrito Industrial',
      city: 'Maceió',
      uf: 'AL',
      postalCode: '57082000',
      email: 'contato@horizonte.exemplo',
      representativeName: 'Carlos Exemplo da Silva',
      representativeRole: 'Diretor Financeiro',
    });
    expect(party(r, SAMPLE_CLINIC.cnpj)).toMatchObject({ role: 'CONTRATADA', hint: 'provider', district: 'Serraria' });
  });

  it('lê as quarenta linhas da tabela, cada uma na página dela', () => {
    expect(r.prices).toHaveLength(40);
    expect(r.prices[0]).toMatchObject({
      description: 'Vacina Exemplo 01',
      price: '90.00',
      listPrice: '100.00',
      discountPercent: '10.00',
      issue: null,
    });
    expect(r.prices[39]).toMatchObject({ description: 'Vacina Exemplo 40', price: '125.10' });
    expect(new Set(r.prices.map((p) => p.source.page)).size).toBeGreaterThan(1);
    expect(r.annexes).toMatchObject({ cited: [{ label: 'Anexo I', prices: true }], present: ['Anexo I'] });
  });

  it('não guarda o CPF nem o RG de quem assina', () => {
    const all = JSON.stringify(r);
    expect(all).not.toContain('529.982.247-25');
    expect(all).not.toContain('1234567 SSP');
  });
});

describe('partes', () => {
  it('a clínica vem primeiro e o papel vem depois do nome', () => {
    const r = read([
      { title: 'INSTRUMENTO PARTICULAR DE PRESTAÇÃO DE SERVIÇOS' },
      `Pelo presente instrumento, de um lado, ${SAMPLE_CLINIC.name}, inscrita no CNPJ nº ${formatted(SAMPLE_CLINIC.cnpj)}, com sede na Rua das Flores, 10, Serraria, Maceió - AL, doravante denominada simplesmente CONTRATADA, e, de outro lado, ${SAMPLE_CLIENT.name}, inscrita no CNPJ nº ${formatted(SAMPLE_CLIENT.cnpj)}, com sede em Maceió/AL, doravante denominada CONTRATANTE, têm entre si justo e contratado o seguinte:`,
      { title: 'CLÁUSULA 1ª – DO OBJETO' },
      'Vacinação dos colaboradores da CONTRATANTE.',
      { title: 'CLÁUSULA 2ª – DO PRAZO' },
      'O contrato vigora por prazo indeterminado, a partir de 1º de fevereiro de 2027.',
    ]);
    expect(party(r, SAMPLE_CLINIC.cnpj)).toMatchObject({
      hint: 'provider',
      corporateName: SAMPLE_CLINIC.name,
      street: 'Rua das Flores',
      number: '10',
      district: 'Serraria',
    });
    const client = party(r, SAMPLE_CLIENT.cnpj) as Record<string, unknown>;
    expect(client).toMatchObject({ hint: 'client', corporateName: SAMPLE_CLIENT.name, city: 'Maceió', uf: 'AL' });
    // O endereço incompleto fica incompleto.
    expect(client.street).toBeUndefined();
    expect(client.postalCode).toBeUndefined();
    expect(values(r, 'startsOn')).toEqual(['2027-02-01']);
    expect(values(r, 'indefinite')).toEqual(['true']);
    expect(values(r, 'endsOn')).toEqual([]);
  });

  it('sem papel escrito, a parte aparece sem papel', () => {
    const r = read([
      { title: 'CONTRATO DE VACINAÇÃO' },
      `${SAMPLE_CLIENT.name}, CNPJ ${formatted(SAMPLE_CLIENT.cnpj)}, e ${SAMPLE_CLINIC.name}, CNPJ ${formatted(SAMPLE_CLINIC.cnpj)}, firmam este contrato.`,
      { title: 'CLÁUSULA PRIMEIRA' },
      'Vacinação.',
    ]);
    expect(r.parties.map((p) => [p.cnpj, p.hint])).toEqual([
      [SAMPLE_CLIENT.cnpj, null],
      [SAMPLE_CLINIC.cnpj, null],
    ]);
  });
});

describe('vigência e contradições', () => {
  const clauses = (...blocks: Block[]) =>
    read([{ title: 'CONTRATO DE VACINAÇÃO Nº 7' }, { title: 'CLÁUSULA PRIMEIRA – DO PRAZO' }, ...blocks]);

  it('duas datas de fim aparecem as duas, com o trecho', () => {
    const r = read(
      corporateContract(fixture, {
        extra: [{ title: 'CLÁUSULA QUINTA – DISPOSIÇÕES' }, '5.1. A vigência deste contrato encerra-se em 30/11/2027.'],
      }),
    );
    expect(values(r, 'endsOn')).toEqual(['2027-12-31', '2027-11-30']);
    expect(r.facts.endsOn![1]!.source.quote).toContain('encerra-se em 30/11/2027');
  });

  it('prazo em meses calcula o fim e avisa', () => {
    const r = clauses('O contrato terá vigência de 12 (doze) meses, com início em 15 de março de 2027.');
    expect(values(r, 'startsOn')).toEqual(['2027-03-15']);
    expect(r.facts.endsOn![0]).toMatchObject({ value: '2028-03-14' });
    expect(r.facts.endsOn![0]!.note).toContain('12 meses a partir de 15/03/2027');
  });

  it('sem fim escrito, não inventa prazo indeterminado', () => {
    const r = clauses(
      'O contrato entra em vigor em 10/01/2027.',
      'Findo o prazo, poderá ser prorrogado por prazo indeterminado.',
    );
    expect(values(r, 'startsOn')).toEqual(['2027-01-10']);
    expect(values(r, 'endsOn')).toEqual([]);
    expect(values(r, 'indefinite')).toEqual([]);
  });

  it('renovação automática é o que o texto diz', () => {
    const r = clauses(
      'A vigência será de 01/01/2027 a 31/12/2027, renovando-se automaticamente por iguais períodos, salvo aviso com 45 dias de antecedência.',
    );
    expect(values(r, 'renewal')).toEqual(['automatic']);
    expect(values(r, 'renewalNoticeDays')).toEqual(['45']);
  });
});

describe('quem paga', () => {
  const pay = (text: string) =>
    read([{ title: 'CONTRATO DE CONVÊNIO' }, { title: 'CLÁUSULA PRIMEIRA – DO PAGAMENTO' }, text]);

  it('o beneficiário, na clínica', () => {
    const r = pay(
      'O pagamento será efetuado diretamente pelo beneficiário, no ato da aplicação, em cartão, PIX ou dinheiro, em até 3 (três) parcelas no cartão.',
    );
    expect(values(r, 'payer')).toEqual(['beneficiary']);
    expect(r.facts.paymentMethod![0]).toMatchObject({ value: 'other' });
    expect(r.facts.paymentMethod![0]!.note).toContain('PIX');
    expect(values(r, 'installments')).toEqual(['3']);
  });

  it('prazo maior que o aceito fica como está escrito', () => {
    const r = pay(
      'A CONTRATANTE pagará as faturas em 240 (duzentos e quarenta) dias após o recebimento da nota fiscal.',
    );
    expect(values(r, 'payer')).toEqual(['company']);
    expect(r.facts.paymentTermDays![0]).toMatchObject({ value: '240', printed: '240 (duzentos e quarenta) dias' });
    expect(values(r, 'paymentTermEvent')).toEqual(['invoice_receipt']);
  });
});

describe('preços', () => {
  const annex = (block: Block, ...more: Block[]) => read([{ title: 'ANEXO I – TABELA DE PREÇOS' }, ...more, block]);

  it('dose avulsa e pacote em colunas diferentes são duas linhas', () => {
    const r = annex({
      table: {
        columns: [60, 250, 330, 440],
        header: ['Imunizante', 'Doses', 'Valor da dose avulsa', 'Valor do pacote'],
        rows: [
          ['Hepatite B', '3', 'R$ 250,00', 'R$ 690,00'],
          ['Influenza tetravalente', '1', 'R$ 90,00', '-'],
        ],
      },
    });
    expect(prices(r)).toEqual([
      ['Hepatite B', 'vaccine', 1, '250.00'],
      ['Hepatite B', 'package', 3, '690.00'],
      ['Influenza tetravalente', null, 1, '90.00'],
    ]);
  });

  it('seções de dose avulsa e de pacotes', () => {
    const r = annex(
      {
        table: {
          columns: [60, 420],
          header: ['Descrição', 'Valor'],
          rows: [
            ['DOSES AVULSAS', ''],
            ['Hepatite B', 'R$ 250,00'],
            ['PACOTES', ''],
            ['Hepatite B – 3 doses', 'R$ 690,00'],
          ],
        },
      },
      'Tabela válida de 01/01/2027 a 30/06/2027.',
    );
    expect(prices(r)).toEqual([
      ['Hepatite B', 'vaccine', 1, '250.00'],
      ['Hepatite B – 3 doses', 'package', 3, '690.00'],
    ]);
    expect(values(r, 'tableValidFrom')).toEqual(['2027-01-01']);
    expect(values(r, 'tableValidTo')).toEqual(['2027-06-30']);
    expect(values(r, 'startsOn')).toEqual([]);
  });

  it('sem dizer se o valor é da dose ou do pacote, avisa', () => {
    const r = annex({
      table: { columns: [60, 420], header: ['Vacina', 'Preço'], rows: [['Hepatite B (3 doses)', 'R$ 690,00']] },
    });
    expect(r.prices[0]).toMatchObject({ itemKind: null, quantity: 3, price: '690.00' });
    expect(r.prices[0]!.issue).toContain('Confira se o valor é de cada dose ou do pacote');
  });

  it('desconto sem o preço final é calculado uma vez só, com aviso', () => {
    const r = annex({
      table: {
        columns: [60, 300, 420],
        header: ['Vacina', 'Preço de tabela', 'Desconto'],
        rows: [['Febre amarela', 'R$ 200,00', '15%']],
      },
    });
    expect(r.prices[0]).toMatchObject({ price: '170.00', listPrice: '200.00', discountPercent: '15.00' });
    expect(r.prices[0]!.issue).toContain('Preço calculado');
  });

  it('preço no meio da cláusula', () => {
    const r = read([
      { title: 'CONTRATO DE CONVÊNIO' },
      { title: 'CLÁUSULA TERCEIRA – DOS PREÇOS' },
      '3.1. A dose avulsa da vacina contra Hepatite B custará R$ 250,00 e o pacote de 3 (três) doses, R$ 690,00.',
      '3.2. A multa mínima é de R$ 50,00 por dose não aplicada.',
    ]);
    expect(prices(r)).toEqual([
      ['Hepatite B', 'vaccine', 1, '250.00'],
      ['Pacote Hepatite B', 'package', 3, '690.00'],
    ]);
  });

  it('nome em duas linhas e forma de pagamento', () => {
    const r = annex({
      table: {
        columns: [60, 200, 330],
        header: ['Vacina', 'Preço por dose', 'Forma de pagamento'],
        rows: [
          ['Meningocócica conjugada ACWY para adolescentes e adultos', 'R$ 350,00', 'Cartão em até 3 vezes'],
          ['Tríplice viral', 'R$ 120,00', 'PIX'],
        ],
      },
    });
    expect(prices(r)).toEqual([
      ['Meningocócica conjugada ACWY para adolescentes e adultos', null, 1, '350.00'],
      ['Tríplice viral', null, 1, '120.00'],
    ]);
    expect(r.prices[0]!.paymentMethod).toBe('Cartão em até 3 vezes');
  });
});

describe('aditivo e anexos', () => {
  it('o aditivo muda só o que está escrito', () => {
    const r = read([
      { title: 'PRIMEIRO TERMO ADITIVO AO CONTRATO DE CONVÊNIO Nº 045/2026' },
      `CONTRATANTE: ${SAMPLE_CLIENT.name}, inscrita no CNPJ sob o nº ${formatted(SAMPLE_CLIENT.cnpj)}.`,
      `CONTRATADA: ${SAMPLE_CLINIC.name}, inscrita no CNPJ sob o nº ${formatted(SAMPLE_CLINIC.cnpj)}.`,
      { title: 'CLÁUSULA PRIMEIRA – DOS PREÇOS' },
      'A partir de 01/07/2027, o pacote de 3 (três) doses da vacina contra Hepatite B passa a custar R$ 720,00.',
      'Fica excluída da tabela de preços a vacina contra Dengue.',
      { title: 'CLÁUSULA SEGUNDA – DA RATIFICAÇÃO' },
      'As demais cláusulas do contrato assinado em 10/12/2026 continuam iguais.',
      'Maceió/AL, 15 de junho de 2027.',
    ]);
    expect(r.kind).toBe('amendment');
    expect(values(r, 'contractRef')).toEqual(['045/2026']);
    expect(values(r, 'amendmentNumber')).toEqual(['1º']);
    expect(values(r, 'effectiveOn')).toEqual(['2027-07-01']);
    expect(values(r, 'signedOn')).toEqual(['2027-06-15']);
    expect(values(r, 'startsOn')).toEqual([]);
    expect(prices(r)).toEqual([
      ['Pacote Hepatite B', 'package', 3, '720.00'],
      ['Dengue', null, 1, null],
    ]);
    expect(r.prices[1]!.removed).toBe(true);
  });

  it('anexo citado que não veio', () => {
    const r = read(corporateContract(fixture, { annex: false }));
    expect(r.prices).toEqual([]);
    expect(r.annexes).toMatchObject({ cited: [{ label: 'Anexo I', prices: true }], present: [] });
  });
});

describe('páginas do reconhecimento de imagem', () => {
  it('dão os mesmos campos, com a certeza da leitura', () => {
    const r = readContract(
      recognizedPages(corporateContract(fixture)).map((page, i) => ({
        number: i + 1,
        words: page.words.map((w) => ({
          ...w,
          box: { x: w.x0 / 1240, y: w.top / 1754, w: (w.x1 - w.x0) / 1240, h: (w.bottom - w.top) / 1754 },
        })),
      })),
    );
    expect(values(r, 'endsOn')).toEqual(['2027-12-31']);
    expect(r.facts.endsOn![0]!.source.confidence).toBe(91);
    expect(r.prices).toHaveLength(40);
    expect(r.parties.map((p) => p.cnpj)).toEqual([SAMPLE_CLIENT.cnpj, SAMPLE_CLINIC.cnpj]);
  });
});
