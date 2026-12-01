import type { CsvColumn } from '../../../core/export/csv.js';

/*
 * Colunas dos CSV da exportação contábil (ADR-0032 §5). Uma linha por lançamento do mês; a coluna Tipo separa os
 * eventos. Os rótulos são a primeira linha de cada arquivo: mudar um rótulo muda o layout que o escritório importa.
 */

export interface NoteRow {
  number: string | null;
  accessKey: string | null;
  environment: string | null;
  status: 'Autorizada' | 'Cancelada';
  issuedOn: string | null;
  cancelledOn: string | null;
  unit: string;
  sale: number | null;
  serviceCode: string;
  amount: string;
  issRate: string;
  iss: string;
  cbsRate: string;
  cbs: string;
  ibsRate: string;
  ibs: string;
  takerKind: string;
  takerDocument: string | null;
  takerName: string | null;
  xml: 'Sim' | 'Não';
}

export const NOTE_COLUMNS: readonly CsvColumn<NoteRow>[] = [
  { label: 'Número', kind: 'text', value: (r) => r.number },
  { label: 'Chave de acesso', kind: 'text', value: (r) => r.accessKey },
  { label: 'Ambiente', kind: 'text', value: (r) => r.environment },
  { label: 'Situação', kind: 'text', value: (r) => r.status },
  { label: 'Data de emissão', kind: 'date', value: (r) => r.issuedOn },
  { label: 'Data do cancelamento', kind: 'date', value: (r) => r.cancelledOn },
  { label: 'Unidade', kind: 'text', value: (r) => r.unit },
  { label: 'Venda', kind: 'number', value: (r) => r.sale },
  { label: 'Código do serviço', kind: 'text', value: (r) => r.serviceCode },
  { label: 'Valor do serviço', kind: 'money', value: (r) => r.amount },
  { label: 'Alíquota do ISS (%)', kind: 'money', value: (r) => r.issRate },
  { label: 'ISS', kind: 'money', value: (r) => r.iss },
  { label: 'Alíquota da CBS (%)', kind: 'money', value: (r) => r.cbsRate },
  { label: 'CBS', kind: 'money', value: (r) => r.cbs },
  { label: 'Alíquota do IBS (%)', kind: 'money', value: (r) => r.ibsRate },
  { label: 'IBS', kind: 'money', value: (r) => r.ibs },
  { label: 'Tipo do tomador', kind: 'text', value: (r) => r.takerKind },
  { label: 'CPF ou CNPJ do tomador', kind: 'text', value: (r) => r.takerDocument },
  { label: 'Nome do tomador (empresa)', kind: 'text', value: (r) => r.takerName },
  { label: 'XML no pacote', kind: 'text', value: (r) => r.xml },
];

export interface ReceiptRow {
  date: string;
  type: string;
  unit: string;
  sale: number | null;
  note: string | null;
  method: string | null;
  acquirer: string | null;
  installments: number | null;
  origin: string | null;
  category: string | null;
  counterparty: string | null;
  counterpartyDocument: string | null;
  document: string | null;
  description: string | null;
  amount: string;
  interest: string | null;
  fine: string | null;
  discount: string | null;
  status: string | null;
}

export const RECEIPT_COLUMNS: readonly CsvColumn<ReceiptRow>[] = [
  { label: 'Data', kind: 'date', value: (r) => r.date },
  { label: 'Tipo', kind: 'text', value: (r) => r.type },
  { label: 'Unidade', kind: 'text', value: (r) => r.unit },
  { label: 'Venda', kind: 'number', value: (r) => r.sale },
  { label: 'Nota fiscal', kind: 'text', value: (r) => r.note },
  { label: 'Forma', kind: 'text', value: (r) => r.method },
  { label: 'Adquirente', kind: 'text', value: (r) => r.acquirer },
  { label: 'Parcelas', kind: 'number', value: (r) => r.installments },
  { label: 'Origem do título', kind: 'text', value: (r) => r.origin },
  { label: 'Categoria', kind: 'text', value: (r) => r.category },
  { label: 'Contraparte', kind: 'text', value: (r) => r.counterparty },
  { label: 'CPF ou CNPJ da contraparte', kind: 'text', value: (r) => r.counterpartyDocument },
  { label: 'Documento', kind: 'text', value: (r) => r.document },
  { label: 'Descrição', kind: 'text', value: (r) => r.description },
  { label: 'Valor', kind: 'money', value: (r) => r.amount },
  { label: 'Juros', kind: 'money', value: (r) => r.interest },
  { label: 'Multa', kind: 'money', value: (r) => r.fine },
  { label: 'Desconto', kind: 'money', value: (r) => r.discount },
  { label: 'Situação', kind: 'text', value: (r) => r.status },
];

export interface PayableRow {
  date: string;
  type: string;
  unit: string;
  counterparty: string | null;
  counterpartyDocument: string | null;
  document: string | null;
  description: string | null;
  category: string | null;
  origin: string | null;
  issuedOn: string | null;
  dueOn: string | null;
  installment: string | null;
  amount: string;
  interest: string | null;
  fine: string | null;
  discount: string | null;
  status: string | null;
}

export const PAYABLE_COLUMNS: readonly CsvColumn<PayableRow>[] = [
  { label: 'Data', kind: 'date', value: (r) => r.date },
  { label: 'Tipo', kind: 'text', value: (r) => r.type },
  { label: 'Unidade', kind: 'text', value: (r) => r.unit },
  { label: 'Contraparte', kind: 'text', value: (r) => r.counterparty },
  { label: 'CPF ou CNPJ da contraparte', kind: 'text', value: (r) => r.counterpartyDocument },
  { label: 'Documento', kind: 'text', value: (r) => r.document },
  { label: 'Descrição', kind: 'text', value: (r) => r.description },
  { label: 'Categoria', kind: 'text', value: (r) => r.category },
  { label: 'Origem', kind: 'text', value: (r) => r.origin },
  { label: 'Emissão', kind: 'date', value: (r) => r.issuedOn },
  { label: 'Vencimento', kind: 'date', value: (r) => r.dueOn },
  { label: 'Parcela', kind: 'text', value: (r) => r.installment },
  { label: 'Valor', kind: 'money', value: (r) => r.amount },
  { label: 'Juros', kind: 'money', value: (r) => r.interest },
  { label: 'Multa', kind: 'money', value: (r) => r.fine },
  { label: 'Desconto', kind: 'money', value: (r) => r.discount },
  { label: 'Situação', kind: 'text', value: (r) => r.status },
];

export interface LedgerRow {
  date: string;
  account: string;
  accountKind: string;
  bank: string | null;
  branch: string | null;
  accountNumber: string | null;
  unit: string | null;
  movement: string;
  amount: string;
  sale: number | null;
  id: string;
}

export const LEDGER_COLUMNS: readonly CsvColumn<LedgerRow>[] = [
  { label: 'Data', kind: 'date', value: (r) => r.date },
  { label: 'Conta', kind: 'text', value: (r) => r.account },
  { label: 'Tipo da conta', kind: 'text', value: (r) => r.accountKind },
  { label: 'Banco', kind: 'text', value: (r) => r.bank },
  { label: 'Agência', kind: 'text', value: (r) => r.branch },
  { label: 'Número da conta', kind: 'text', value: (r) => r.accountNumber },
  { label: 'Unidade', kind: 'text', value: (r) => r.unit },
  { label: 'Movimento', kind: 'text', value: (r) => r.movement },
  { label: 'Valor', kind: 'money', value: (r) => r.amount },
  { label: 'Venda', kind: 'number', value: (r) => r.sale },
  { label: 'Id do lançamento', kind: 'text', value: (r) => r.id },
];

export interface BalanceRow {
  account: string;
  accountKind: string;
  bank: string | null;
  branch: string | null;
  accountNumber: string | null;
  unit: string | null;
  opening: string;
  inflow: string;
  outflow: string;
  closing: string;
}

export const BALANCE_COLUMNS: readonly CsvColumn<BalanceRow>[] = [
  { label: 'Conta', kind: 'text', value: (r) => r.account },
  { label: 'Tipo da conta', kind: 'text', value: (r) => r.accountKind },
  { label: 'Banco', kind: 'text', value: (r) => r.bank },
  { label: 'Agência', kind: 'text', value: (r) => r.branch },
  { label: 'Número da conta', kind: 'text', value: (r) => r.accountNumber },
  { label: 'Unidade', kind: 'text', value: (r) => r.unit },
  { label: 'Saldo anterior', kind: 'money', value: (r) => r.opening },
  { label: 'Entradas', kind: 'money', value: (r) => r.inflow },
  { label: 'Saídas', kind: 'money', value: (r) => r.outflow },
  { label: 'Saldo final', kind: 'money', value: (r) => r.closing },
];
