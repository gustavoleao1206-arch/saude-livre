import { describe, expect, it } from 'vitest';
import {
  BANK_STATEMENT_MAX_BYTES,
  bankAmountCents,
  type BankMatchCandidate,
  BankReconciliationCreateRequestSchema,
  bankStatementMismatch,
  bankTitleMatch,
  joinBankStatements,
  type KnownBankLine,
  maskBankText,
  matchBankLines,
  newBankLines,
  readBankStatement,
  statementGaps,
} from './index.js';

const bytes = (text: string) => new TextEncoder().encode(text);
const latin = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const line = (o: {
  on?: string;
  amount?: string;
  fit?: string;
  memo?: string;
  type?: string;
  name?: string;
  check?: string;
}) =>
  `<STMTTRN><TRNTYPE>${o.type ?? 'CREDIT'}<DTPOSTED>${o.on ?? '20261205'}120000[-3:BRT]<TRNAMT>${o.amount ?? '150.00'}<FITID>${o.fit ?? '1'}` +
  `${o.check ? `<CHECKNUM>${o.check}` : ''}${o.name ? `<NAME>${o.name}` : ''}<MEMO>${o.memo ?? 'PIX RECEBIDO'}</STMTTRN>`;
const ofx = (lines: string, o: { account?: string; list?: string; balance?: string; currency?: string } = {}) =>
  `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX><SIGNONMSGSRSV1><SONRS><LANGUAGE>POR</SONRS></SIGNONMSGSRSV1>` +
  `<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STMTRS><CURDEF>${o.currency ?? 'BRL'}` +
  `<BANKACCTFROM>${o.account ?? '<BANKID>0341<BRANCHID>1234<ACCTID>56789-0'}<ACCTTYPE>CHECKING</BANKACCTFROM>` +
  `<BANKTRANLIST>${o.list ?? '<DTSTART>20261201<DTEND>20261219'}${lines}</BANKTRANLIST>` +
  `${o.balance ?? '<LEDGERBAL><BALAMT>1500.25<DTASOF>20261219</LEDGERBAL>'}</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
const read = (text: string) => {
  const result = readBankStatement(bytes(text));
  if (!result.ok) throw new Error(result.problem);
  return result.statements[0]!;
};

describe('leitor de OFX', () => {
  it('lê o OFX 1 (SGML) com conta, período, saldo e lançamentos', () => {
    const file = read(
      ofx(line({ amount: '150.00' }) + line({ amount: '-12,90', fit: '2', memo: 'TARIFA PACOTE', type: 'FEE' })),
    );
    expect(file).toMatchObject({ bankId: '0341', branch: '1234', accountNumber: '56789-0' });
    expect([file.periodStart, file.periodEnd]).toEqual(['2026-12-01', '2026-12-19']);
    expect(file.balance).toEqual({ cents: 150025n, on: '2026-12-19' });
    expect(file.lines.map((l) => [l.postedOn, l.cents, l.fitId, l.memo])).toEqual([
      ['2026-12-05', 15000n, '1', 'PIX RECEBIDO'],
      ['2026-12-05', -1290n, '2', 'TARIFA PACOTE'],
    ]);
  });

  it('lê o OFX 2 (XML), com entidades e campos fechados', () => {
    const file = read(`<?xml version="1.0" encoding="UTF-8"?><?OFX OFXHEADER="200" VERSION="211"?>
      <OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL</CURDEF>
      <BANKACCTFROM><BANKID>260</BANKID><ACCTID>1234567-8</ACCTID></BANKACCTFROM>
      <BANKTRANLIST><DTSTART>20261201000000[-3:GMT]</DTSTART><DTEND>20261231000000[-3:GMT]</DTEND>
      <STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261210000000[-3:GMT]</DTPOSTED><TRNAMT>-89.90</TRNAMT><FITID>abc</FITID>
      <MEMO>Compra &amp; servi&#231;o</MEMO></STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`);
    expect(file.lines).toEqual([
      { postedOn: '2026-12-10', cents: -8990n, fitId: 'abc', type: 'DEBIT', memo: 'Compra & serviço', reference: null },
    ]);
    expect(file.balance).toBeNull();
  });

  it('lê o arquivo em Windows-1252 mesmo sem a declaração certa', () => {
    const result = readBankStatement(latin(ofx(line({ memo: 'PAGAMENTO CART\u00c3O' }))));
    expect(result.ok && result.statements[0]!.lines[0]!.memo).toBe('PAGAMENTO CARTÃO');
  });

  it('deixa de fora as linhas de saldo e de valor zero', () => {
    const file = read(
      ofx(
        line({ memo: 'SALDO ANTERIOR' }) + line({ amount: '0.00' }) + line({ memo: 'PIX SALDO DE SERVIÇO', fit: '9' }),
      ),
    );
    expect(file.lines.map((l) => l.fitId)).toEqual(['9']);
    expect(file.skipped).toBe(2);
  });

  it('usa o tipo quando o banco manda tudo positivo', () => {
    const positive = read(ofx(line({}) + line({ type: 'DEBIT', amount: '30.00', fit: '2' })));
    expect(positive.lines.map((l) => l.cents)).toEqual([15000n, -3000n]);
    const signed = read(ofx(line({ amount: '-1.00' }) + line({ type: 'DEBIT', amount: '30.00', fit: '2' })));
    expect(signed.lines.map((l) => l.cents)).toEqual([-100n, 3000n]);
  });

  it('a tarifa positiva sozinha é um estorno, não uma saída', () => {
    const file = read(ofx(line({}) + line({ type: 'FEE', amount: '12.00', fit: '2', memo: 'ESTORNO TARIFA' })));
    expect(file.lines.map((l) => l.cents)).toEqual([15000n, 1200n]);
  });

  it('lê o texto em CDATA como texto comum', () => {
    const memo = '<![CDATA[PIX <ANA> & CIA]]>';
    expect(read(ofx(line({ memo }) + line({ memo: '<![CDATA[SEM FIM', fit: '2' }))).lines[0]!.memo).toBe(
      'PIX <ANA> & CIA',
    );
  });

  it('a referência sem letra nem número é vazia, e o invisível sai do texto', () => {
    const file = read(
      ofx(
        line({ check: '-' }) +
          line({ check: '000\u00ad123', fit: '2' }) +
          line({ check: '529.982.247-25', fit: 'E52998224725', memo: 'TA\u200bRIFA' }),
      ),
    );
    expect(file.lines.map((l) => l.reference)).toEqual([null, '000123', '•••.•••.•••-25']);
    expect(file.lines[2]).toMatchObject({ fitId: 'E•••.•••.•••-25', memo: 'TARIFA' });
  });

  it('o período trocado volta para a ordem', () => {
    const file = read(ofx('', { list: '<DTSTART>20261210<DTEND>20261201' }));
    expect([file.periodStart, file.periodEnd]).toEqual(['2026-12-01', '2026-12-10']);
  });

  it('o limite de lançamentos é do arquivo, somando os extratos', () => {
    const body = ofx(line({}).repeat(2600));
    const statement = /<STMTTRNRS>.*<\/STMTTRNRS>/s.exec(body)![0];
    expect(readBankStatement(bytes(body)).ok).toBe(true);
    expect(readBankStatement(bytes(body.replace('</BANKMSGSRSV1>', `${statement}</BANKMSGSRSV1>`)))).toEqual({
      ok: false,
      problem: 'too_many_lines',
    });
  });

  it('junta os extratos da mesma conta sem repetir os dias em comum nem esconder os que faltam', () => {
    const part = (from: string, to: string, ...fits: string[]) =>
      read(
        ofx(fits.map((fit) => line({ fit, on: to, memo: `PIX ${fit}` })).join(''), {
          list: `<DTSTART>${from}<DTEND>${to}`,
        }),
      );
    const joined = joinBankStatements([part('20261201', '20261210', 'a'), part('20261205', '20261210', 'a', 'b')]);
    expect(joined?.lines.map((l) => l.fitId)).toEqual(['a', 'b']);
    expect([joined?.periodStart, joined?.periodEnd]).toEqual(['2026-12-01', '2026-12-10']);
    expect(joinBankStatements([part('20261001', '20261031', 'a'), part('20261201', '20261210', 'b')])).toBeNull();
  });

  it('junta nome e histórico sem repetir', () => {
    const file = read(
      ofx(line({ name: 'CIELO', memo: 'Cielo vendas débito' }) + line({ name: 'PIX', memo: 'Fulana', fit: '2' })),
    );
    expect(file.lines.map((l) => l.memo)).toEqual(['Cielo vendas débito', 'PIX · Fulana']);
  });

  it('alarga o período que não cobre os lançamentos', () => {
    const file = read(
      ofx(line({ on: '20261203' }) + line({ on: '20261218', fit: '2' }), { list: '<DTSTART>20261210<DTEND>20261210' }),
    );
    expect([file.periodStart, file.periodEnd]).toEqual(['2026-12-03', '2026-12-18']);
  });

  it.each([
    ['not_ofx', 'Data;Valor\n05/12/2026;150,00'],
    ['not_ofx', '<OFX></OFX>'],
    [
      'credit_card',
      '<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>',
    ],
    ['no_account', ofx(line({}), { account: '<BANKID>341' })],
    ['currency', ofx(line({}), { currency: 'USD' })],
    ['invalid_line', ofx(line({ on: '20261332' }))],
    ['invalid_line', ofx(line({ amount: '1.234' }))],
    ['too_many_lines', ofx(line({}).repeat(5001))],
  ])('recusa com %s', (problem, text) => {
    expect(readBankStatement(bytes(text))).toEqual({ ok: false, problem });
  });

  it('recusa o arquivo grande antes de ler', () => {
    expect(readBankStatement(new Uint8Array(BANK_STATEMENT_MAX_BYTES + 1))).toEqual({
      ok: false,
      problem: 'too_large',
    });
  });
});

describe('valores do banco', () => {
  it.each([
    ['1234.56', 123456n],
    ['-1234,5', -123450n],
    ['1.234,56', 123456n],
    ['1,234.56', 123456n],
    ['+100', 10000n],
    ['10.5000', 1050n],
    ['1.234.567,00', 123456700n],
    ['1.234', null],
    ['1.500', null],
    ['25,000', null],
    ['1234.500', 123450n],
    ['0.500', 50n],
    ['1,234.500', 123450n],
    ['12,34,56', null],
    ['1.23.456,00', null],
    ['abc', null],
    ['', null],
    ['10.999', null],
  ])('%s', (text, cents) => expect(bankAmountCents(text)).toBe(cents));
});

describe('dados pessoais no histórico do banco', () => {
  it('mascara CPF, e-mail e telefone, e deixa o CNPJ e o número do documento', () => {
    expect(maskBankText('PIX 529.982.247-25 FULANA')).toBe('PIX •••.•••.•••-25 FULANA');
    expect(maskBankText('PIX 52998224725')).toBe('PIX •••.•••.•••-25');
    expect(maskBankText('CHAVE fulana@exemplo.com.br')).toBe('CHAVE •••@•••');
    expect(maskBankText('CHAVE +5582999990000 e (82) 99999-1234')).toBe('CHAVE •••••-0000 e •••••-1234');
    expect(maskBankText('82999990000')).toBe('•••••-0000');
    for (const cpf of ['00052998224725', '529982247-25', '529 982 247 25', '052998224725'])
      expect(maskBankText(`PIX ${cpf} ANA`)).toBe('PIX •••.•••.•••-25 ANA');
    for (const phone of ['82 99999-8888', '+55 82 99999-8888', '82 999998888', '(82)99999 8888', '5582999998888'])
      expect(maskBankText(`PIX ${phone}`)).toBe('PIX •••••-8888');
    expect(maskBankText('FIXO (82) 3333-4444 e 82 3333-4444')).toBe('FIXO •••••-4444 e •••••-4444');
    expect(maskBankText('PIX joao.silva@gmail')).toBe('PIX •••@•••');
    expect(maskBankText('TED 11.222.333/0001-81 DOC 11222333000181 NR 12345678901')).toBe(
      'TED 11.222.333/0001-81 DOC 11222333000181 NR 12345678901',
    );
  });
});

describe('conta do extrato', () => {
  const account = { bankCode: '341', branch: '1234', accountNumber: '56789-0' };
  it.each([
    [{ bankId: '0341', branch: '1234', accountNumber: '56789-0' }, null],
    [{ bankId: '341', branch: null, accountNumber: '1234567890' }, null],
    [{ bankId: null, branch: null, accountNumber: '0000567890' }, null],
    [{ bankId: '341', branch: '1234', accountNumber: '56789' }, null],
    [{ bankId: '001', branch: '1234', accountNumber: '56789-0' }, 'bank'],
    [{ bankId: '341', branch: '1234', accountNumber: '56780-0' }, 'account'],
    [{ bankId: '341', branch: null, accountNumber: '9999567890' }, 'account'],
  ] as const)('%j', (file, expected) => expect(bankStatementMismatch(file, account)).toBe(expected));

  it('aceita o dígito X como zero', () => {
    const bb = { bankCode: '001', branch: '1234-5', accountNumber: '12345-X' };
    expect(bankStatementMismatch({ bankId: '1', branch: null, accountNumber: '123450' }, bb)).toBeNull();
    expect(bankStatementMismatch({ bankId: '1', branch: null, accountNumber: '12345X' }, bb)).toBeNull();
  });

  it('recusa a conta sem número no cadastro', () => {
    const empty = { bankCode: null, branch: null, accountNumber: null };
    expect(bankStatementMismatch({ bankId: '341', branch: null, accountNumber: '1' }, empty)).toBe('account');
  });
});

describe('lançamentos repetidos entre arquivos', () => {
  const l = (fitId: string, memo = 'PIX', cents = 15000n, postedOn = '2026-12-05'): KnownBankLine => ({
    fitId,
    memo,
    cents,
    postedOn,
  });

  it('o mês reenviado não duplica, mesmo com outra numeração', () => {
    expect(newBankLines([l('1'), l('2')], [l('1'), l('2')])).toEqual([]);
    expect(newBankLines([l('1'), l('2')], [l('7'), l('8')])).toEqual([]);
  });

  it('dois iguais no mesmo dia entram os dois', () => {
    expect(newBankLines([], [l('1'), l('2')])).toEqual([0, 1]);
    expect(newBankLines([l('1')], [l('5'), l('6')])).toHaveLength(1);
  });

  it('a numeração que recomeça não troca um lançamento por outro', () => {
    expect(newBankLines([l('3', 'PIX ANA'), l('4', 'PIX BIA')], [l('2', 'PIX ANA'), l('3', 'PIX BIA')])).toEqual([]);
  });

  it('reconhece o lançamento cujo histórico o banco mudou', () => {
    expect(newBankLines([l('A1', 'PIX PENDENTE')], [l('A1', 'PIX RECEBIDO')])).toEqual([]);
    expect(newBankLines([l('', 'PIX PENDENTE')], [l('', 'PIX RECEBIDO')])).toEqual([0]);
  });
});

describe('sugestões', () => {
  const c = (key: string, on: string, cents = 15000n, from = -5, to = 5): BankMatchCandidate => ({
    key,
    on,
    cents,
    from,
    to,
  });
  const b = (id: string, on: string, cents = 15000n) => ({ id, on, cents });

  it('liga o único par do mesmo valor dentro da janela', () => {
    expect(matchBankLines([b('l1', '2026-12-05')], [c('m1', '2026-12-03')])).toEqual([{ lineId: 'l1', key: 'm1' }]);
    expect(matchBankLines([b('l1', '2026-12-05')], [c('m1', '2026-11-20')])).toEqual([]);
    expect(matchBankLines([b('l1', '2026-12-05')], [c('m1', '2026-12-05', -15000n)])).toEqual([]);
  });

  it('com quantidades iguais no dia, liga todos; com sobra, nenhum', () => {
    const lines = [b('l1', '2026-12-05'), b('l2', '2026-12-05')];
    expect(matchBankLines(lines, [c('m1', '2026-12-05'), c('m2', '2026-12-05')])).toHaveLength(2);
    expect(matchBankLines(lines, [c('m1', '2026-12-05'), c('m2', '2026-12-05'), c('m3', '2026-12-05')])).toEqual([]);
  });

  it('não escolhe entre dois candidatos nem entre dois lançamentos', () => {
    expect(matchBankLines([b('l1', '2026-12-05')], [c('m1', '2026-12-04'), c('m2', '2026-12-06')])).toEqual([]);
    expect(matchBankLines([b('l1', '2026-12-04'), b('l2', '2026-12-06')], [c('m1', '2026-12-05')])).toEqual([]);
  });

  it('a conta do balcão conta da venda, e as outras, do vencimento', () => {
    const dates = { issuedOn: '2026-12-01', dueOn: '2026-12-10' };
    expect(bankTitleMatch({ origin: 'counter_pix', ...dates })).toEqual({ on: '2026-12-01', from: 0, to: 3 });
    expect(bankTitleMatch({ origin: 'manual', ...dates })).toEqual({ on: '2026-12-10', from: -5, to: 5 });
    expect(bankTitleMatch({ origin: 'manual', ...dates, dueOn: null }).on).toBe('2026-12-01');
  });

  it('respeita a janela de cada origem', () => {
    expect(matchBankLines([b('l1', '2026-12-05')], [c('d1', '2026-12-06', 15000n, 0, 10)])).toEqual([]);
  });
});

describe('dias sem extrato', () => {
  it('acha só os buracos do meio', () => {
    expect(
      statementGaps([
        { from: '2026-12-11', to: '2026-12-20' },
        { from: '2026-11-01', to: '2026-11-30' },
        { from: '2026-12-01', to: '2026-12-05' },
        { from: '2026-12-02', to: '2026-12-03' },
      ]),
    ).toEqual([{ from: '2026-12-06', to: '2026-12-10' }]);
    expect(statementGaps([])).toEqual([]);
  });
});

describe('pedido de conciliação', () => {
  const id = (n: number) => `00000000-0000-7000-8000-00000000000${n}`;
  const parse = (lineIds: string[], resolution: unknown) =>
    BankReconciliationCreateRequestSchema.safeParse({ accountId: id(1), items: [{ lineIds, resolution }] });

  it('aceita vários lançamentos só onde faz sentido', () => {
    expect(parse([id(2), id(3)], { kind: 'match', movementIds: [id(4)] }).success).toBe(true);
    expect(parse([id(2), id(3)], { kind: 'deposit', transferId: id(4) }).success).toBe(false);
    expect(parse([id(2)], { kind: 'offset' }).success).toBe(false);
  });

  it('pede a explicação de "outro motivo" e não aceita o motivo automático', () => {
    expect(parse([id(2)], { kind: 'ignored', reason: 'other' }).success).toBe(false);
    expect(parse([id(2)], { kind: 'ignored', reason: 'other', note: 'Teste do banco' }).success).toBe(true);
    expect(parse([id(2)], { kind: 'ignored', reason: 'before_opening' }).success).toBe(false);
  });

  it('não aceita o mesmo lançamento em dois destinos', () => {
    const resolution = { kind: 'ignored', reason: 'duplicate' };
    const items = [
      { lineIds: [id(2)], resolution },
      { lineIds: [id(2)], resolution },
    ];
    expect(BankReconciliationCreateRequestSchema.safeParse({ accountId: id(1), items }).success).toBe(false);
  });
});
