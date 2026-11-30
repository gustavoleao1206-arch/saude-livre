import { addDays, isValidCns } from '@sl/contracts';

/**
 * Relatório SINTÉTICO de pacientes no formato do SuaERPWeb, com as colunas do enriquecimento (MIG-01). Nenhum dado
 * vem do arquivo real: nomes inventados, CPFs e cartões SUS só com o dígito verificador certo.
 */

const withCheckDigits = (base: number[]): string => {
  const dv = (ds: number[]) => {
    const r = (ds.reduce((acc, d, i) => acc + d * (ds.length + 1 - i), 0) * 10) % 11;
    return r === 10 ? 0 : r;
  };
  const d1 = dv(base);
  return `${base.join('')}${String(d1)}${String(dv([...base, d1]))}`;
};

/** CPF fictício válido e determinístico (começa de 1 a 9). */
export function fakeCpf(seed: number): string {
  return withCheckDigits(
    String(100_000_000 + ((seed * 7_919_311) % 899_999_999))
      .split('')
      .map(Number),
  );
}

/** CPF fictício válido que começa com 0 (o Excel tira esse zero). */
export const fakeCpfWithLeadingZero = (seed: number): string =>
  withCheckDigits(`0${String(10_000_000 + (seed % 89_999_999))}`.split('').map(Number));

/** Cartão SUS fictício (começa com 7) válido. */
export function fakeCns(seed: number): string {
  for (let i = 0; ; i++) {
    const candidate = `7${String(10_000_000_000_000 + seed * 1_000 + i).padStart(14, '0')}`.slice(0, 15);
    if (isValidCns(candidate)) return candidate;
  }
}

const HEADER = [
  'CLICODIGO',
  'CLINOME',
  'CLIDATANASCIMENTO',
  'CLIDATACADASTRO',
  'CLETELEFONE',
  'CLECELULAR',
  'CLECELULAR2',
  'CLIMEDICO',
  'CLIINDICADOPOR',
  'CLICONHECEUCOMO',
  'CLEBAIRRO',
  'CIDNOME',
  'CLICPFCNPJ',
  'CLICARTAOSUS',
  'CLINOMEMAE',
  'CLIEMAIL',
  'Situação do CPF',
  'Conferência do nome (Receita)',
  'Nascimento confere',
  'Situação cadastral (Receita)',
  'Óbito provável',
];

type Row = Partial<Record<(typeof HEADER)[number], string>>;

const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export interface SyntheticReport {
  readonly csv: string;
  /** Nomes e CPFs usados, para conferir que nada disso aparece na saída. */
  readonly secrets: readonly string[];
  readonly cpfs: { readonly adult: string; readonly padded: string };
}

/**
 * 16 linhas, cada uma com um caso (`today` é o dia da unidade):
 *  1 adulto completo (celular antigo sem o 9)            9 sem código → fora
 *  2 mesmo CPF da 1, outro código → liga                10 código da 1 repetido → fora
 *  3 adulto sem CPF → fora                              11 CPF sem o zero à esquerda (Excel) → entra
 *  4 adulto com CPF inválido → fora                     12 e-mail e cartão SUS inválidos → entra sem eles
 *  5 menor sem CPF → "ainda sem CPF"                    13 adulto sem telefone → revisão
 *  6 menor com CPF inválido → revisão                   14 mesmo nome e nascimento da 5 → provável duplicidade
 *  7 óbito provável → revisão                           15 CPF da 11 com outro nome → CPF de outra pessoa
 *  8 CPF suspenso na Receita → revisão                  16 sem CPF e sem nascimento → fora
 */
export function syntheticReport(today: string): SyntheticReport {
  const adultBirth = br('1980-05-10');
  const minorBirth = br(addDays(today, -5 * 365));
  const cpf1 = fakeCpf(1);
  // Um CPF que começa com 0, para o Excel "perder" o zero.
  const padded = fakeCpfWithLeadingZero(11);
  const rows: Row[] = [
    {
      CLICODIGO: '101',
      CLINOME: 'PACIENTE SINTETICO DA SILVA',
      CLIDATANASCIMENTO: adultBirth,
      CLIDATACADASTRO: '15/03/2019',
      CLECELULAR: '(82) 8877-1100',
      CLETELEFONE: '(82) 3322-1100',
      CLEBAIRRO: 'PONTA VERDE',
      CIDNOME: 'MACEIO',
      CLICPFCNPJ: cpf1,
      CLICARTAOSUS: fakeCns(1),
      CLINOMEMAE: 'MAE SINTETICA DA SILVA',
      CLIEMAIL: 'paciente.um@example.test',
      CLIMEDICO: 'MEDICO FICTICIO',
      'Situação do CPF': 'Regular',
    },
    { CLICODIGO: '102', CLINOME: 'PACIENTE SINTETICO SILVA', CLIDATANASCIMENTO: adultBirth, CLICPFCNPJ: cpf1 },
    { CLICODIGO: '103', CLINOME: 'ADULTO SEM DOCUMENTO', CLIDATANASCIMENTO: adultBirth, CLECELULAR: '82988770003' },
    {
      CLICODIGO: '104',
      CLINOME: 'ADULTO DOCUMENTO ERRADO',
      CLIDATANASCIMENTO: adultBirth,
      CLICPFCNPJ: '123.456.789-00',
      CLECELULAR: '82988770004',
    },
    {
      CLICODIGO: '105',
      CLINOME: 'CRIANCA SINTETICA DOS SANTOS',
      CLIDATANASCIMENTO: minorBirth,
      CLINOMEMAE: 'MAE DA CRIANCA DOS SANTOS',
      CLECELULAR: '82988770005',
    },
    {
      CLICODIGO: '106',
      CLINOME: 'CRIANCA DOCUMENTO ERRADO',
      CLIDATANASCIMENTO: minorBirth,
      CLICPFCNPJ: '111.111.111-11',
    },
    {
      CLICODIGO: '107',
      CLINOME: 'PESSOA FALECIDA FICTICIA',
      CLIDATANASCIMENTO: br('1940-01-01'),
      CLICPFCNPJ: fakeCpf(107),
      CLECELULAR: '82988770007',
      'Óbito provável': 'Sim',
    },
    {
      CLICODIGO: '108',
      CLINOME: 'PESSOA CPF SUSPENSO',
      CLIDATANASCIMENTO: adultBirth,
      CLICPFCNPJ: fakeCpf(108),
      CLECELULAR: '82988770008',
      'Situação do CPF': 'Suspensa',
    },
    { CLICODIGO: '', CLINOME: 'SEM CODIGO NENHUM', CLIDATANASCIMENTO: adultBirth, CLICPFCNPJ: fakeCpf(109) },
    { CLICODIGO: '101', CLINOME: 'CODIGO REPETIDO', CLIDATANASCIMENTO: adultBirth, CLICPFCNPJ: fakeCpf(110) },
    {
      CLICODIGO: '111',
      CLINOME: 'PESSOA ZERO PERDIDO',
      CLIDATANASCIMENTO: adultBirth,
      CLICPFCNPJ: padded.replace(/^0+/, ''),
      CLECELULAR: '82988770011',
    },
    {
      CLICODIGO: '112',
      CLINOME: 'PESSOA CAMPOS RUINS',
      CLIDATANASCIMENTO: adultBirth,
      CLICPFCNPJ: fakeCpf(112),
      CLECELULAR: '82988770012',
      CLIEMAIL: 'sem-arroba',
      CLICARTAOSUS: '123',
    },
    { CLICODIGO: '113', CLINOME: 'ADULTO SEM TELEFONE', CLIDATANASCIMENTO: adultBirth, CLICPFCNPJ: fakeCpf(113) },
    {
      CLICODIGO: '114',
      CLINOME: 'CRIANCA SINTETICA DOS SANTOS',
      CLIDATANASCIMENTO: minorBirth,
      CLINOMEMAE: 'MAE DA CRIANCA DOS SANTOS',
    },
    {
      CLICODIGO: '115',
      CLINOME: 'OUTRO HOMEM QUALQUER',
      CLIDATANASCIMENTO: adultBirth,
      CLICPFCNPJ: padded,
      CLECELULAR: '82988770015',
    },
    { CLICODIGO: '116', CLINOME: 'SEM NADA DE DOCUMENTO', CLECELULAR: '82988770016' },
  ];
  const quote = (v: string) => (/[;"\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  const lines = [HEADER.join(';'), ...rows.map((r) => HEADER.map((h) => quote(r[h] ?? '')).join(';'))];
  const secrets = rows.flatMap((r) =>
    [r.CLINOME, r.CLINOMEMAE, r.CLICPFCNPJ, r.CLIEMAIL].filter((v): v is string => !!v && v.length > 3),
  );
  return { csv: `\uFEFF${lines.join('\r\n')}\r\n`, secrets, cpfs: { adult: cpf1, padded } };
}
