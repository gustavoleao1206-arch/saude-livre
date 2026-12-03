import { describe, expect, it } from 'vitest';
import { decodeCsv, parseCsvRecords, readCsvRows } from './csv.js';
import { enrichmentReasons, legacyCpf, legacyPhone, mapLegacyRow, parseLegacyDate, titleCaseName } from './rows.js';

const TODAY = '2026-11-28';
const row = (values: Record<string, string>) => new Map(Object.entries(values));
// CPFs fictícios com o dígito verificador certo (não são de ninguém conhecido).
const CPF = '52998224725';
const CPF_ZERO = '04812345600';

describe('leitor de CSV (MIG-01)', () => {
  it('aspas, aspas dobradas, quebra de linha dentro de aspas e separador do cabeçalho', () => {
    expect(parseCsvRecords('a;b\r\n"x;1";"di""z"\n"linha\ncom quebra";\n\n')).toEqual([
      ['a', 'b'],
      ['x;1', 'di"z'],
      ['linha\ncom quebra', ''],
    ]);
    expect(parseCsvRecords('a,b\n1,2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('UTF-8 com BOM ou Windows-1252', () => {
    expect(decodeCsv(new TextEncoder().encode('﻿Situação'))).toBe('Situação');
    expect(decodeCsv(new Uint8Array([0x53, 0x69, 0x74, 0x75, 0x61, 0xe7, 0xe3, 0x6f]))).toBe('Situação');
  });

  it('colunas pela chave sem acento e linhas com o número no arquivo', () => {
    const { columns, rows } = readCsvRows(new TextEncoder().encode('CLICODIGO;Óbito provável\n7; Sim \n'));
    expect(columns).toEqual(['clicodigo', 'obito provavel']);
    expect(rows).toEqual([
      {
        line: 2,
        values: new Map([
          ['clicodigo', '7'],
          ['obito provavel', 'Sim'],
        ]),
      },
    ]);
  });

  it('aspas sem fechamento: erro com a linha, sem o conteúdo', () => {
    expect(() => parseCsvRecords('a;b\n"aberto;1\n')).toThrow(/linha 2/);
  });
});

describe('conversão das colunas (MIG-01)', () => {
  it('D3: nome em maiúsculas vira "Maria da Silva"; nome já misto fica', () => {
    expect(titleCaseName('  MARIA  DAS DORES DOS SANTOS-LIMA ')).toBe('Maria das Dores dos Santos-Lima');
    expect(titleCaseName("JOANA D'ARC E SILVA")).toBe("Joana D'Arc e Silva");
    expect(titleCaseName('Maria de Souza')).toBe('Maria de Souza');
  });

  it('datas em dd/mm/aaaa, ISO e número do Excel', () => {
    expect(parseLegacyDate('05/03/2019')).toBe('2019-03-05');
    expect(parseLegacyDate('5/3/2019 00:00:00')).toBe('2019-03-05');
    expect(parseLegacyDate('2019-03-05')).toBe('2019-03-05');
    expect(parseLegacyDate('43529')).toBe('2019-03-05');
    // (ADR-0033) A célula de data e hora do XLSX: o número de série com a fração da hora.
    expect(parseLegacyDate('43529.75')).toBe('2019-03-05');
    expect(parseLegacyDate('31/02/2019')).toBeNull();
    expect(parseLegacyDate('ontem')).toBeNull();
  });

  it('CPF: zeros à esquerda que o Excel tira voltam; notação científica e CNPJ não servem', () => {
    expect(legacyCpf('529.982.247-25')).toEqual({ cpf: CPF, present: true });
    expect(legacyCpf(CPF_ZERO.slice(1))).toEqual({ cpf: CPF_ZERO, present: true });
    expect(legacyCpf('5,29982E+10')).toEqual({ cpf: null, present: true });
    expect(legacyCpf('11.222.333/0001-81')).toEqual({ cpf: null, present: true });
    expect(legacyCpf('')).toEqual({ cpf: null, present: false });
  });

  it('D4: celular antigo de 8 dígitos ganha o 9; fixo não muda', () => {
    expect(legacyPhone('(82) 8877-1100')).toBe('+5582988771100');
    expect(legacyPhone('082 98877-1100')).toBe('+5582988771100');
    expect(legacyPhone('55 82 98877 1100')).toBe('+5582988771100');
    expect(legacyPhone('(82) 3322-1100')).toBe('+558233221100');
    expect(legacyPhone('123')).toBeNull();
  });

  it('enriquecimento: só os motivos, pelo nome da coluna', () => {
    expect(
      enrichmentReasons(
        row({
          'obito provavel': 'Sim',
          'situacao do cpf': 'Suspensa',
          'nascimento confere': 'Não',
          'conferencia do nome (receita)': 'Divergente',
        }),
      ).sort(),
    ).toEqual(['cpf_situacao_receita', 'nascimento_diverge_receita', 'nome_diverge_receita', 'obito_provavel']);
    expect(enrichmentReasons(row({ 'obito provavel': 'Não', 'situacao do cpf': 'Regular' }))).toEqual([]);
  });

  it('enriquecimento: os valores da planilha enriquecida de 20/11/2026 que não são problema', () => {
    // A coluna "Situação do CPF" diz se o número estava bem escrito; a situação na Receita é a "Situação cadastral".
    for (const ok of ['OK', 'Corrigido (zeros à esquerda)', 'Sem CPF (não consultado)', 'CNPJ (não consultado)']) {
      expect(enrichmentReasons(row({ 'situacao do cpf': ok }))).toEqual([]);
    }
    expect(enrichmentReasons(row({ 'situacao cadastral (receita)': 'REGULAR' }))).toEqual([]);
    for (const ok of [
      'NÃO CONSULTADO — menor de 12 anos',
      'CONFERE',
      'SEM DADOS NA ASSERTIVA',
      'CONFERE (mesma data de nascimento; primeiro nome diferente no cadastro)',
    ]) {
      expect(enrichmentReasons(row({ 'conferencia do nome (receita)': ok }))).toEqual([]);
    }
    expect(enrichmentReasons(row({ 'nascimento confere': 'Sim' }))).toEqual([]);
  });

  it('enriquecimento: os valores da planilha enriquecida de 20/11/2026 que pedem conferência', () => {
    for (const irregular of ['TITULAR FALECIDO', 'PENDENTE DE REGULARIZACAO', 'Suspensa', 'Cancelada', 'Nula']) {
      expect(enrichmentReasons(row({ 'situacao cadastral (receita)': irregular }))).toEqual(['cpf_situacao_receita']);
    }
    expect(enrichmentReasons(row({ 'nascimento confere': 'Não' }))).toEqual(['nascimento_diverge_receita']);
    for (const diverge of ['Não', 'N', 'Não confere', 'Divergente']) {
      expect(enrichmentReasons(row({ 'conferencia do nome (receita)': diverge }))).toEqual(['nome_diverge_receita']);
    }
  });

  it('adulto sem CPF fica de fora; menor sem CPF entra como "ainda sem CPF"; sem consentimento', () => {
    const adulto = mapLegacyRow(
      2,
      row({ clicodigo: '1', clinome: 'ADULTO TESTE', clidatanascimento: '01/01/1980' }),
      TODAY,
    );
    expect(adulto).toMatchObject({ exclusion: 'adulto_sem_cpf', input: null });
    const menor = mapLegacyRow(
      3,
      row({ clicodigo: '2', clinome: 'CRIANCA TESTE', clidatanascimento: '01/01/2020', clicpfcnpj: '000' }),
      TODAY,
    );
    expect(menor).toMatchObject({ exclusion: null, minor: true, review: ['menor_cpf_invalido'] });
    expect(menor.input).toMatchObject({ cpf: null, cpfPending: true, sex: null, guardians: [], initialConsents: [] });
  });

  it('campos inválidos saem com aviso; médico e indicação não entram', () => {
    const r = mapLegacyRow(
      4,
      row({
        clicodigo: '3',
        clinome: 'ADULTO COMPLETO',
        clidatanascimento: '01/01/1980',
        clicpfcnpj: CPF,
        clecelular: '82988771100',
        cliemail: 'sem-arroba',
        clicartaosus: '123',
        climedico: 'DR FICTICIO',
        cliindicadopor: 'INDICACAO FICTICIA',
      }),
      TODAY,
    );
    expect(r.exclusion).toBeNull();
    expect(r.warnings.sort()).toEqual(['cartao_sus', 'email']);
    expect(JSON.stringify(r.input)).not.toMatch(/FICTICI/i);
    expect(r.input).toMatchObject({ cpf: CPF, email: null, cns: null, phones: [{ number: '+5582988771100' }] });
  });
});
