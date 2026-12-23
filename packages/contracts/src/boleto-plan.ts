import type {
  BoletoApprovalOutcome,
  BoletoCandidateReason,
  BoletoDraft,
  BoletoDraftRow,
  BoletoDraftRowValues,
  BoletoDraftTargetValues,
  BoletoIdentification,
  BoletoIssue,
  BoletoIssueCode,
  BoletoRowState,
  BoletoPlanParcel,
  FinanceObligationSummary,
} from './boleto-linking.js';
import { boletoIssueNeedsReason } from './boleto-linking.js';
import { isSameCompany } from './br.js';
import type { FinanceTitleOrigin, FinanceTitleStatus } from './finance.js';
import { FINANCE_TITLE_EDITABLE_ORIGINS, FINANCE_TITLE_PAYMENT_ONLY_ORIGINS } from './finance-titles.js';
import { centsToMoney, moneyToCents } from './money.js';
import { parsePaymentCode } from './payment-codes.js';

/*
 * (0.94.0, ADR-0071) A conta que decide a prévia dos boletos: funções puras, sem banco, iguais na API e na API fictícia. Só
 * preparam. Quem grava é a API, que refaz esta mesma conta com as linhas travadas.
 *
 * Regra central: os boletos distribuem o saldo que ainda não tem boleto. Nenhum caminho daqui muda o total, inventa data ou
 * valor, ou ajusta um valor lido para fechar a soma.
 */

/** O número da nota sem zeros à esquerda, pontos nem a parcela: "000.004.521", "NF 4521" e "4521/1" são o 4521. */
export function documentNumberKey(value: string | null): string | null {
  const digits = /\d+/.exec((value ?? '').replace(/(?<=\d)\.(?=\d)/g, ''))?.[0]?.replace(/^0+/, '');
  return digits ? digits : null;
}

/** O mesmo número de nota: "NF-e 04.521" e "4521/1" são; "Fatura 2026/11" e "Fatura 2026/12", não. */
export function sameDocumentNumber(a: string | null, b: string | null): boolean {
  const key = documentNumberKey(a);
  if (key === null || key !== documentNumberKey(b)) return false;
  const [rest, other] = [a, b].map((v) =>
    (v!.replace(/(?<=\d)\.(?=\d)/g, '').match(/\d+/g) ?? []).slice(1).map(Number).join('/'),
  );
  return !rest || !other || rest === other;
}

/** A parcela escrita no boleto: "2/3" e "002" são a 2; "4521/2" e "4521-2" também, no número do documento. */
export function boletoParcelNumber(parcelLabel: string | null, documentRef: string | null): number | null {
  const label = /^\D*0*(\d{1,3})(?:\s*(?:\/|de)\s*\d{1,3})?\s*$/i.exec(parcelLabel ?? '')?.[1];
  const reference = /\d{3,}\s*[/-]\s*0*(\d{1,3})\s*$/.exec(documentRef ?? '')?.[1];
  const number = Number(label ?? reference ?? 0);
  return number > 0 ? number : null;
}

// ---------------------------------------------------------------- entrada

/** O que a leitura achou ao lado do código. A pessoa vê, mas não edita. */
export interface BoletoReadings {
  readonly pages: readonly number[];
  readonly printedAmount: string | null;
  readonly printedDueOn: string | null;
  readonly series: string | null;
  /** A chave da NF-e do mesmo arquivo, quando só há uma. */
  readonly nfeKey: string | null;
}
export const NO_BOLETO_READINGS: BoletoReadings = {
  pages: [],
  printedAmount: null,
  printedDueOn: null,
  series: null,
  nfeKey: null,
};
export type BoletoPlanRow = BoletoDraftRowValues & { readonly read: BoletoReadings };

export interface BoletoPlanTitle {
  readonly id: string;
  readonly number: number;
  readonly amount: bigint;
  readonly settled: bigint;
  readonly writtenOff: bigint;
  /** A retenção prevista, dentro do valor. */
  readonly withheld: bigint;
  readonly dueOn: string | null;
  readonly status: FinanceTitleStatus;
  readonly approvalRequired: boolean;
  readonly version: number;
  /** O código de barras do código de pagamento da parcela. */
  readonly barcode: string | null;
  /** Tem registro de boleto valendo. */
  readonly boleto: boolean;
}

/** A compra: o título original e as parcelas dele. */
export interface BoletoPlanObligation {
  readonly id: string;
  readonly unitId: string;
  /** O CNPJ que comprou. */
  readonly entityCnpj: string | null;
  readonly supplierCnpj: string | null;
  readonly documentNumber: string | null;
  readonly series: string | null;
  readonly nfeKey: string | null;
  readonly origin: FinanceTitleOrigin;
  readonly recurring: boolean;
  readonly issuedOn: string;
  readonly titles: readonly BoletoPlanTitle[];
}

/** Onde um código de barras já está, pelo código da conta ou pelo registro do boleto. */
export interface BoletoPlanLink {
  readonly barcode: string;
  /** Nulo quando a pessoa não acessa a unidade da conta. */
  readonly obligationId: string | null;
  readonly label: string;
  /** Há registro de boleto valendo; sem ele, só o código está na conta. */
  readonly boleto: boolean;
}

export interface BoletoPlanInput {
  readonly rows: readonly BoletoPlanRow[];
  readonly obligations: readonly BoletoPlanObligation[];
  readonly unitId: string;
  /** A conta de onde a vinculação foi aberta. */
  readonly targetId: string | null;
  readonly targets: readonly BoletoDraftTargetValues[];
  readonly links: readonly BoletoPlanLink[];
  /** Códigos de barras que já foram trocados ou desvinculados. */
  readonly ended: ReadonlySet<string>;
  /** `AAAA-MM-DD`, na unidade. */
  readonly today: string;
}

// ---------------------------------------------------------------- saída

export interface BoletoRowPlan {
  readonly row: BoletoPlanRow;
  readonly codeState: 'valid' | 'invalid' | 'missing';
  readonly digitableLine: string | null;
  readonly barcode: string | null;
  readonly bankCode: string | null;
  readonly codeAmount: string | null;
  readonly codeDueOn: string | null;
  readonly amount: bigint | null;
  readonly dueOn: string | null;
  readonly principal: bigint | null;
  readonly issues: BoletoIssue[];
  state: BoletoRowState;
  readonly link: BoletoPlanLink | null;
}

/** Uma parcela depois do vínculo, com o que fazer para chegar nela. */
export interface BoletoPlanStep {
  readonly rowId: string | null;
  /** Nulo: nasce uma parcela, com a mesma identidade de `fromId`. */
  readonly titleId: string | null;
  readonly fromId: string;
  readonly amount: bigint;
  readonly dueOn: string | null;
  /** Só liga o boleto à parcela, que continua com o mesmo valor. */
  readonly attach: boolean;
}

export interface BoletoGroupPlan {
  readonly obligation: BoletoPlanObligation;
  readonly identification: BoletoIdentification;
  readonly rows: readonly BoletoRowPlan[];
  readonly state: 'ready' | 'confirm' | 'blocked';
  readonly mode: 'attach' | 'schedule';
  readonly openBefore: bigint;
  readonly alreadyLinked: bigint;
  readonly newAmount: bigint;
  readonly withoutBoleto: bigint;
  readonly remainder: bigint;
  readonly difference: bigint;
  readonly parcels: readonly BoletoPlanParcel[];
  readonly approval: BoletoApprovalOutcome;
  readonly losesApproval: boolean;
  readonly issues: readonly BoletoIssue[];
  /** As parcelas que recebem boleto ou mudam de valor. */
  readonly steps: readonly BoletoPlanStep[];
  /** Parcelas sem boleto que saem porque o saldo delas foi para outras. */
  readonly removed: readonly string[];
  /** Parcelas pagas em parte que fecham no valor já pago. */
  readonly closed: readonly string[];
}

export interface BoletoCandidatePlan {
  readonly obligation: BoletoPlanObligation;
  readonly reasons: readonly BoletoCandidateReason[];
  readonly selectable: boolean;
}

export interface BoletoLinkPlan {
  readonly rows: readonly BoletoRowPlan[];
  readonly groups: readonly BoletoGroupPlan[];
  readonly unassigned: readonly {
    readonly rowIds: readonly string[];
    readonly candidates: readonly BoletoCandidatePlan[];
  }[];
  /** Muda quando muda qualquer conta, versão, valor ou pendência da prévia. */
  readonly signature: string;
}

// ---------------------------------------------------------------- ferramentas

const EDITABLE = new Set<string>(FINANCE_TITLE_EDITABLE_ORIGINS);
const PAYMENT_ONLY = new Set<string>(FINANCE_TITLE_PAYMENT_ONLY_ORIGINS);
/** Com o vencimento mais longe de hoje que isto, o ciclo do código pode ser outro. */
const FAR_DUE_DAYS = 3 * 365;
const MAX_CANDIDATES = 8;

const brl = (cents: bigint): string => {
  const [whole = '0', fraction = '00'] = centsToMoney(cents < 0n ? -cents : cents).split('.');
  return `R$ ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${fraction}`;
};
const brDate = (date: string): string => date.split('-').reverse().join('/');
const daysApart = (a: string, b: string): number =>
  Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
const sum = (values: readonly bigint[]): bigint => values.reduce((total, v) => total + v, 0n);

export const boletoTitleOpen = (t: BoletoPlanTitle): bigint =>
  t.status === 'cancelled' ? 0n : t.amount - t.settled - t.writtenOff;
const valid = (o: BoletoPlanObligation) => o.titles.filter((t) => t.status !== 'cancelled');
const hasBoleto = (t: BoletoPlanTitle) => t.boleto || t.barcode !== null;
/** O saldo que ainda não tem boleto. */
const freeTitles = (o: BoletoPlanObligation) => valid(o).filter((t) => !hasBoleto(t) && boletoTitleOpen(t) > 0n);
export const obligationOpen = (o: BoletoPlanObligation): bigint => sum(o.titles.map(boletoTitleOpen));

/** A situação da compra, que resume as parcelas que valem. */
export function obligationStatus(
  titles: readonly { readonly status: FinanceTitleStatus; readonly settled: bigint }[],
): FinanceTitleStatus {
  const live = titles.filter((t) => t.status !== 'cancelled');
  if (live.length === 0) return 'cancelled';
  if (live.every((t) => t.status === 'settled')) return 'settled';
  if (live.some((t) => t.settled > 0n || t.status === 'settled')) return 'partially_settled';
  if (live.some((t) => t.status === 'to_review')) return 'to_review';
  return live.every((t) => t.status === 'approved') ? 'approved' : 'open';
}

const byDue = (a: { dueOn: string | null }, b: { dueOn: string | null }) =>
  (a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999');

const issueOf = (
  code: BoletoIssueCode,
  level: BoletoIssue['level'],
  rowId: string | null,
  detail: string | null,
  acknowledged = false,
): BoletoIssue => ({ code, level, rowId, detail, acknowledged: level === 'confirm' && acknowledged });
const pending = (issues: readonly BoletoIssue[]) =>
  issues.some((i) => i.level === 'block' || (i.level === 'confirm' && !i.acknowledged));

// ---------------------------------------------------------------- o boleto

/** O boleto sozinho: o código, o valor e a data que valem, e o que falta conferir nele. */
export function planBoletoRow(
  row: BoletoPlanRow,
  context: Pick<BoletoPlanInput, 'today' | 'ended'> & { readonly links: ReadonlyMap<string, BoletoPlanLink> },
): BoletoRowPlan {
  const issues: BoletoIssue[] = [];
  const add = (code: BoletoIssueCode, level: BoletoIssue['level'], detail: string | null = null, done?: boolean) =>
    issues.push(issueOf(code, level, row.id, detail, done ?? row.acknowledged.includes(code)));
  const typed = row.code.trim();
  const parsed = typed ? parsePaymentCode(typed, context.today) : null;
  const code = parsed?.ok ? parsed : null;
  if (typed && !code) add('code_invalid', 'block');
  if (!typed) add('code_missing', 'confirm');

  // O valor do código manda: a pessoa só informa o valor quando o código não o traz.
  const amount = code?.amount ? moneyToCents(code.amount) : row.amount ? moneyToCents(row.amount) : null;
  if (amount === null) add('amount_missing', 'block');
  if (code?.amount && row.read.printedAmount && row.read.printedAmount !== code.amount) {
    add(
      'amount_conflict',
      'confirm',
      `Impresso: ${brl(moneyToCents(row.read.printedAmount))} · Código: ${brl(moneyToCents(code.amount))}`,
    );
  }

  const codeDueOn = code?.dueOn ?? null;
  const dueOn = row.dueOn ?? codeDueOn ?? row.read.printedDueOn;
  const readings = [...new Set([codeDueOn, row.read.printedDueOn].filter((d) => d !== null))];
  if (dueOn === null) add('due_missing', 'block');
  else if (readings.length === 2) {
    add(
      'due_conflict',
      'confirm',
      `Impresso: ${brDate(row.read.printedDueOn!)} · Código: ${brDate(codeDueOn!)}`,
      row.dueConfirmed,
    );
  } else if (readings.length === 1 && dueOn !== readings[0]) {
    add('due_conflict', 'confirm', `Lido: ${brDate(readings[0]!)} · Informado: ${brDate(dueOn)}`, row.dueConfirmed);
  } else if (codeDueOn && row.read.printedDueOn === null && daysApart(codeDueOn, context.today) > FAR_DUE_DAYS) {
    add('due_ambiguous', 'confirm', brDate(codeDueOn), row.dueConfirmed);
  }
  if (dueOn !== null && dueOn < context.today) add('overdue', 'info', brDate(dueOn));
  if (row.read.pages.length > 1) add('repeated_page', 'info', `Páginas ${row.read.pages.join(', ')}`);

  const [interest, fine, discount, withheld] = [row.interest, row.fine, row.discount, row.withheld].map(
    moneyToCents,
  ) as [bigint, bigint, bigint, bigint];
  const principal = amount === null ? null : amount - interest - fine + discount + withheld;
  if (principal !== null && principal <= 0n) add('amount_invalid', 'block');
  if (interest + fine + discount + withheld > 0n && row.differenceReason === null) add('adjustment_reason', 'block');

  const barcode = code?.barcode ?? null;
  const link = barcode ? (context.links.get(barcode) ?? null) : null;
  if (barcode && !link && context.ended.has(barcode)) add('previously_replaced', 'confirm');
  return {
    row,
    codeState: code ? 'valid' : typed ? 'invalid' : 'missing',
    digitableLine: code?.digitableLine ?? null,
    barcode,
    bankCode: code?.bankCode ?? null,
    codeAmount: code?.amount ?? null,
    codeDueOn,
    amount,
    dueOn,
    principal: principal !== null && principal > 0n ? principal : null,
    issues,
    state: 'pending',
    link,
  };
}

// ---------------------------------------------------------------- a conta certa

const rowNumber = (r: BoletoRowPlan) => documentNumberKey(r.row.documentRef);
const sameNumber = (r: BoletoRowPlan, o: BoletoPlanObligation) =>
  sameDocumentNumber(r.row.documentRef, o.documentNumber);
/** A pessoa já disse que esta conta não é a do boleto. */
const rejected = (r: BoletoRowPlan, o: BoletoPlanObligation) => r.row.rejectedIds.includes(o.id);
const sameSeries = (r: BoletoRowPlan, o: BoletoPlanObligation) =>
  r.row.read.series === null || o.series === null || Number(r.row.read.series) === Number(o.series);
const payerFits = (r: BoletoRowPlan, o: BoletoPlanObligation) =>
  r.row.payerCnpj === null || o.entityCnpj === null || r.row.payerCnpj === o.entityCnpj;

/** Os boletos cabem no saldo sem boleto: a soma não passa, ou cada um é uma parcela. */
const amountsFit = (rows: readonly BoletoRowPlan[], o: BoletoPlanObligation): boolean => {
  if (rows.some((r) => r.principal === null)) return false;
  const total = sum(rows.map((r) => r.principal!));
  const net = freeTitles(o).some((t) => t.withheld > 0n && rows.length === 1 && total === t.amount - t.withheld);
  return net || (total > 0n && total <= sum(freeTitles(o).map(boletoTitleOpen)));
};

/** A prova de que o boleto é da conta, sem contar o valor. */
function proof(r: BoletoRowPlan, o: BoletoPlanObligation): BoletoIdentification | null {
  if (rejected(r, o) || !payerFits(r, o) || !sameSeries(r, o)) return null;
  if (r.row.read.nfeKey !== null && r.row.read.nfeKey === o.nfeKey) return 'nfe_key';
  if (r.row.beneficiaryCnpj === null || r.row.beneficiaryCnpj !== o.supplierCnpj || !sameNumber(r, o)) return null;
  return boletoParcelNumber(r.row.parcelLabel, r.row.documentRef) !== null && valid(o).length > 1
    ? 'parcel_reference'
    : 'supplier_number';
}

/** Pagas e canceladas aparecem para consulta, mas não recebem boleto. */
const selectable = (o: BoletoPlanObligation) => valid(o).length > 0 && obligationOpen(o) > 0n;

/** Sem número nem valor a favor, as mais recentes do fornecedor. O resto está na busca. */
const MAX_SUPPLIER_CANDIDATES = 3;
const CLUES: readonly BoletoCandidateReason[] = ['same_document_number', 'sum_is_balance', 'amounts_match_parcels'];

function candidatesFor(
  rows: readonly BoletoRowPlan[],
  obligations: readonly BoletoPlanObligation[],
): BoletoCandidatePlan[] {
  const amounts = rows.map((r) => r.principal);
  const total = amounts.some((a) => a === null) ? null : sum(amounts as bigint[]);
  const first = rows[0]!;
  const found = obligations.flatMap((obligation) => {
    if (rows.every((r) => rejected(r, obligation))) return [];
    const free = freeTitles(obligation);
    const reasons = new Set<BoletoCandidateReason>();
    if (rows.some((r) => sameNumber(r, obligation))) reasons.add('same_document_number');
    const cnpj = first.row.beneficiaryCnpj;
    if (cnpj && obligation.supplierCnpj === cnpj) reasons.add('same_supplier');
    else if (cnpj && obligation.supplierCnpj && isSameCompany(obligation.supplierCnpj, cnpj))
      reasons.add('same_company');
    if (total !== null && total > 0n && total === sum(free.map(boletoTitleOpen))) reasons.add('sum_is_balance');
    else if (total !== null && free.length > 1) {
      const left = free.map(boletoTitleOpen);
      const all = (amounts as bigint[]).every((a) => {
        const at = left.indexOf(a);
        if (at >= 0) left.splice(at, 1);
        return at >= 0;
      });
      if (all) reasons.add('amounts_match_parcels');
    }
    if (reasons.size === 0) return [];
    const waiting = free.some((t) => t.dueOn === null);
    // Só o fornecedor diz pouco: vale para a conta que ainda espera boleto e onde ele cabe.
    const clue = CLUES.some((c) => reasons.has(c));
    if (!clue && !(waiting && (total === null || total <= sum(free.map(boletoTitleOpen))))) return [];
    if (waiting) reasons.add('no_due_date');
    const score =
      (reasons.has('same_document_number') ? 8 : 0) +
      (reasons.has('same_supplier') ? 4 : 0) +
      (reasons.has('sum_is_balance') || reasons.has('amounts_match_parcels') ? 4 : 0) +
      (reasons.has('same_company') ? 2 : 0) +
      (selectable(obligation) ? 1 : 0);
    return [{ obligation, reasons: [...reasons], selectable: selectable(obligation), score, clue }];
  });
  // Com o número ou o valor a favor de alguma conta, as outras do mesmo fornecedor só atrapalham.
  const decided = found.some((c) => c.clue && c.selectable);
  return found
    .filter((c) => c.clue || !decided)
    .sort((a, b) => b.score - a.score || b.obligation.issuedOn.localeCompare(a.obligation.issuedOn))
    .slice(0, found.some((c) => c.clue) ? MAX_CANDIDATES : MAX_SUPPLIER_CANDIDATES)
    .map(({ score: _score, clue: _clue, ...candidate }) => candidate);
}

// ---------------------------------------------------------------- a distribuição

interface Distribution {
  steps: BoletoPlanStep[];
  removed: string[];
  closed: string[];
  mode: 'attach' | 'schedule';
  remainder: bigint;
  issues: BoletoIssue[];
}

function distribute(
  o: BoletoPlanObligation,
  rows: readonly BoletoRowPlan[],
  target: BoletoDraftTargetValues | null,
): Distribution {
  const issues: BoletoIssue[] = [];
  const steps: BoletoPlanStep[] = [];
  const result = (extra: Partial<Distribution> = {}): Distribution => ({
    steps,
    removed: [],
    closed: [],
    mode: 'attach',
    remainder: 0n,
    issues,
    ...extra,
  });
  /** Liga à parcela que existe. O vencimento passa a ser o do boleto: se havia outro, a pessoa confere. */
  const attach = (r: BoletoRowPlan, t: BoletoPlanTitle) => {
    if (t.dueOn !== null && r.dueOn !== null && t.dueOn !== r.dueOn) {
      issues.push(
        issueOf(
          'due_differs',
          'confirm',
          r.row.id,
          `Parcela: ${brDate(t.dueOn)} · Boleto: ${brDate(r.dueOn)}`,
          r.row.acknowledged.includes('due_differs'),
        ),
      );
    }
    steps.push({ rowId: r.row.id, titleId: t.id, fromId: t.id, amount: t.amount, dueOn: r.dueOn, attach: true });
  };

  let left = [...rows]
    .filter((r) => r.principal !== null)
    .sort((a, b) => byDue(a, b) || a.row.id.localeCompare(b.row.id));
  // O código que já está na parcela: falta só o registro do boleto.
  for (const r of left) {
    const t = r.barcode ? valid(o).find((x) => x.barcode === r.barcode && !x.boleto) : undefined;
    if (!t) continue;
    if (r.principal !== t.amount && r.principal !== t.amount - t.withheld) {
      issues.push(
        issueOf('parcel_amount_differs', 'block', r.row.id, `Boleto: ${brl(r.principal!)} · Parcela: ${brl(t.amount)}`),
      );
    }
    attach(r, t);
  }
  left = left.filter((r) => !steps.some((s) => s.rowId === r.row.id));

  // As parcelas que já existem, da combinação mais certa à menos certa.
  let free = freeTitles(o).sort((a, b) => a.number - b.number);
  const fits = (r: BoletoRowPlan, t: BoletoPlanTitle) =>
    t.settled === 0n && (r.principal === t.amount || (t.withheld > 0n && r.principal === t.amount - t.withheld));
  const label = (r: BoletoRowPlan, t: BoletoPlanTitle) =>
    boletoParcelNumber(r.row.parcelLabel, r.row.documentRef) === t.number;
  const passes: ((r: BoletoRowPlan, t: BoletoPlanTitle) => boolean)[] = [
    (r, t) => t.dueOn !== null && t.dueOn === r.dueOn && label(r, t),
    (r, t) => t.dueOn !== null && t.dueOn === r.dueOn,
    (r, t) => t.dueOn === null && label(r, t),
    (_, t) => t.dueOn === null,
    label,
    () => true,
  ];
  for (const pass of passes) {
    for (const r of [...left]) {
      const t = free.find((x) => fits(r, x) && pass(r, x));
      if (!t) continue;
      if (t.withheld > 0n && r.principal !== t.amount) {
        issues.push(issueOf('net_of_withholdings', 'info', r.row.id, `Retenção prevista: ${brl(t.withheld)}`));
      }
      attach(r, t);
      left = left.filter((x) => x !== r);
      free = free.filter((x) => x !== t);
    }
  }
  if (left.length === 0) return result();

  const total = sum(left.map((r) => r.principal!));
  const open = sum(free.map(boletoTitleOpen));
  if (total > open) {
    issues.push(
      issueOf('exceeds_balance', 'block', null, `Passa ${brl(total - open)} do saldo sem boleto (${brl(open)})`),
    );
    return result();
  }
  if (!EDITABLE.has(o.origin) || o.recurring) {
    issues.push(issueOf('target_locked', 'block', null, null));
    return result();
  }
  if (valid(o).some((t) => t.withheld > 0n)) {
    issues.push(issueOf('withholdings_split', 'block', null, null));
    return result();
  }
  // O saldo que espera boleto: as parcelas sem vencimento e o resto da que foi paga em parte.
  const waiting = free.filter((t) => t.dueOn === null || t.settled > 0n);
  let pool = waiting;
  if (total > sum(waiting.map(boletoTitleOpen))) {
    if (total !== open) {
      issues.push(
        issueOf('parcels_mismatch', 'block', null, `Boletos: ${brl(total)} · Saldo sem boleto: ${brl(open)}`),
      );
      return result();
    }
    pool = free;
    issues.push(
      issueOf(
        'parcels_reorganized',
        'confirm',
        null,
        `${free.length === 1 ? '1 parcela passa' : `${String(free.length)} parcelas passam`} a ${String(left.length)}`,
        target?.acknowledged.includes('parcels_reorganized') ?? false,
      ),
    );
  }
  const remainder = sum(pool.map(boletoTitleOpen)) - total;
  // Com um boleto ainda sem valor, a sobra é provisória: não se pede para confirmar um número que vai mudar.
  if (remainder > 0n && rows.every((r) => r.principal !== null)) {
    issues.push(
      issueOf(
        'remainder',
        'confirm',
        null,
        `Saldo sem boleto: ${brl(remainder)}`,
        target?.confirmedRemainder !== null &&
          target?.confirmedRemainder !== undefined &&
          moneyToCents(target.confirmedRemainder) === remainder,
      ),
    );
  }
  const items: { rowId: string | null; amount: bigint; dueOn: string | null }[] = left.map((r) => ({
    rowId: r.row.id,
    amount: r.principal!,
    dueOn: r.dueOn,
  }));
  // O resto de uma parcela que já tinha data continua com ela.
  if (remainder > 0n) items.push({ rowId: null, amount: remainder, dueOn: pool.length === 1 ? pool[0]!.dueOn : null });
  const reusable = pool.filter((t) => t.settled === 0n);
  items.forEach((item, i) => {
    const t = reusable[i];
    steps.push({ ...item, titleId: t?.id ?? null, fromId: (t ?? pool[0]!).id, attach: false });
  });
  return result({
    mode: 'schedule',
    remainder,
    removed: reusable.slice(items.length).map((t) => t.id),
    closed: pool.filter((t) => t.settled > 0n).map((t) => t.id),
  });
}

/** As parcelas como ficam, na ordem do vencimento. */
function resultingParcels(o: BoletoPlanObligation, d: Distribution): BoletoPlanParcel[] {
  const removed = new Set(d.removed);
  const closed = new Set(d.closed);
  const changed = new Map(d.steps.flatMap((s) => (s.titleId ? [[s.titleId, s] as const] : [])));
  const kept = valid(o)
    .filter((t) => !removed.has(t.id))
    .sort((a, b) => a.number - b.number)
    .map((t) => {
      const step = changed.get(t.id);
      const amount = closed.has(t.id) ? t.settled + t.writtenOff : (step?.amount ?? t.amount);
      const open = amount - t.settled - t.writtenOff;
      return {
        titleId: t.id,
        dueOn: step ? step.dueOn : t.dueOn,
        amount,
        open,
        rowId: step?.rowId ?? null,
        state: open <= 0n ? 'paid' : step?.rowId ? 'new_boleto' : hasBoleto(t) ? 'with_boleto' : 'without_boleto',
      } as const;
    });
  const born = d.steps
    .filter((s) => s.titleId === null)
    .map(
      (s) =>
        ({
          titleId: null,
          dueOn: s.dueOn,
          amount: s.amount,
          open: s.amount,
          rowId: s.rowId,
          state: s.rowId ? 'new_boleto' : 'without_boleto',
        }) as const,
    );
  return [...kept, ...born].map((p, i) => ({
    titleId: p.titleId,
    number: i + 1,
    dueOn: p.dueOn,
    amount: centsToMoney(p.amount),
    openAmount: centsToMoney(p.open),
    state: p.state,
    rowId: p.rowId,
  }));
}

function planGroup(
  obligation: BoletoPlanObligation,
  identification: BoletoIdentification,
  rows: readonly BoletoRowPlan[],
  target: BoletoDraftTargetValues | null,
  unitId: string,
): BoletoGroupPlan {
  const issues: BoletoIssue[] = [];
  const withRow = (r: BoletoRowPlan, code: BoletoIssueCode, level: BoletoIssue['level'], detail: string | null) =>
    issues.push(issueOf(code, level, r.row.id, detail, r.row.acknowledged.includes(code)));
  if (valid(obligation).length === 0) issues.push(issueOf('target_cancelled', 'block', null, null));
  else if (obligationOpen(obligation) <= 0n) issues.push(issueOf('target_settled', 'block', null, null));
  else if (!EDITABLE.has(obligation.origin) && !PAYMENT_ONLY.has(obligation.origin))
    issues.push(issueOf('target_locked', 'block', null, null));

  if (obligation.unitId !== unitId) {
    issues.push(issueOf('other_unit', 'confirm', null, null, target?.acknowledged.includes('other_unit')));
  }
  for (const r of rows) {
    const { payerCnpj, beneficiaryCnpj, documentRef } = r.row;
    if (payerCnpj && obligation.entityCnpj && payerCnpj !== obligation.entityCnpj) {
      if (isSameCompany(payerCnpj, obligation.entityCnpj)) withRow(r, 'payer_branch', 'confirm', null);
      else withRow(r, 'payer_other_company', 'block', null);
    }
    if (beneficiaryCnpj && obligation.supplierCnpj && beneficiaryCnpj !== obligation.supplierCnpj) {
      if (isSameCompany(beneficiaryCnpj, obligation.supplierCnpj)) withRow(r, 'beneficiary_branch', 'info', null);
      else withRow(r, 'beneficiary_differs', 'confirm', r.row.beneficiaryName);
    }
    if (rowNumber(r) && documentNumberKey(obligation.documentNumber) && !sameNumber(r, obligation)) {
      withRow(r, 'reference_differs', 'confirm', `Boleto: ${documentRef!} · Nota: ${obligation.documentNumber!}`);
    }
    if (r.dueOn && r.dueOn < obligation.issuedOn) {
      withRow(r, 'due_before_issue', 'confirm', `Emissão: ${brDate(obligation.issuedOn)}`);
    }
  }
  const blockedTarget = issues.some((i) => i.level === 'block' && i.rowId === null);
  const distribution: Distribution = blockedTarget
    ? { steps: [], removed: [], closed: [], mode: 'attach', remainder: 0n, issues: [] }
    : distribute(obligation, rows, target);
  issues.push(...distribution.issues);

  const all = [...rows.flatMap((r) => r.issues), ...issues];
  // A divergência aceita precisa do motivo escrito e devolve a conta para a aprovação de outra pessoa.
  const reasoned = all.filter((i) => boletoIssueNeedsReason(i.code) && i.acknowledged);
  const missingReason = reasoned.length > 0 && !target?.reason;
  const blocked = all.some((i) => i.level === 'block');
  const affected = new Set([
    ...distribution.steps.flatMap((s) => s.titleId ?? []),
    ...distribution.closed,
    ...distribution.removed,
  ]);
  const titles = valid(obligation).filter((t) => affected.has(t.id));
  const reorganizes = distribution.mode === 'schedule';
  const reviewing = titles.some((t) => t.status === 'to_review');
  const waits = reorganizes || reasoned.length > 0 || titles.some((t) => t.approvalRequired);
  const open = obligationOpen(obligation);
  const free = sum(freeTitles(obligation).map(boletoTitleOpen));
  // O boleto pelo líquido cobre a parcela inteira; o que já tem o código na conta não é valor novo.
  const covered = new Map(distribution.steps.flatMap((s) => (s.rowId ? [[s.rowId, s.amount] as const] : [])));
  const newAmount = sum(
    rows
      .filter((r) => r.barcode === null || !valid(obligation).some((t) => t.barcode === r.barcode))
      .map((r) => covered.get(r.row.id) ?? r.principal ?? 0n),
  );
  const linkedNow = sum(
    valid(obligation)
      .filter((t) => hasBoleto(t))
      .map(boletoTitleOpen),
  );
  const parcels = resultingParcels(obligation, distribution);
  return {
    obligation,
    identification,
    rows,
    state: blocked ? 'blocked' : pending(all) || missingReason ? 'confirm' : 'ready',
    mode: distribution.mode,
    openBefore: open,
    alreadyLinked: linkedNow,
    newAmount,
    withoutBoleto: sum(parcels.filter((p) => p.state === 'without_boleto').map((p) => moneyToCents(p.openAmount))),
    remainder: distribution.remainder,
    difference: free - newAmount,
    parcels,
    approval: reviewing ? 'review' : waits ? 'pending' : 'kept',
    losesApproval: (reorganizes || reasoned.length > 0) && titles.some((t) => t.status === 'approved'),
    issues,
    steps: distribution.steps,
    removed: distribution.removed,
    closed: distribution.closed,
  };
}

// ---------------------------------------------------------------- a prévia

/**
 * A prévia inteira: cada boleto na sua conta, quando há prova ou escolha, e as sugestões para os outros. Nenhum boleto vai
 * para duas contas, e valor ou soma iguais nunca bastam para vincular.
 */
export function planBoletoLinks(input: BoletoPlanInput): BoletoLinkPlan {
  const links = new Map(input.links.map((l) => [l.barcode, l]));
  const targets = new Map(input.targets.map((t) => [t.targetId, t]));
  const obligations = new Map(input.obligations.map((o) => [o.id, o]));
  const rows = input.rows.map((row) => planBoletoRow(row, { today: input.today, ended: input.ended, links }));

  const groups = new Map<string, { identification: BoletoIdentification; rows: BoletoRowPlan[] }>();
  const assign = (id: string, identification: BoletoIdentification, r: BoletoRowPlan) => {
    const group = groups.get(id);
    if (group) group.rows.push(r);
    else groups.set(id, { identification, rows: [r] });
  };
  const free: BoletoRowPlan[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.row.excluded) {
      r.state = 'excluded';
      continue;
    }
    if (r.barcode !== null) {
      if (seen.has(r.barcode)) {
        r.issues.push(issueOf('code_repeated', 'block', r.row.id, null));
        continue;
      }
      seen.add(r.barcode);
    }
    const chosen = r.row.targetId ?? input.targetId;
    if (r.link) {
      const elsewhere = chosen !== null && r.link.obligationId !== chosen;
      if (r.link.obligationId === null || elsewhere) {
        r.issues.push(issueOf('linked_elsewhere', 'block', r.row.id, r.link.label));
        continue;
      }
      if (r.link.boleto) {
        r.state = 'linked';
        continue;
      }
      if (obligations.has(r.link.obligationId)) {
        assign(r.link.obligationId, 'linked_code', r);
        continue;
      }
    }
    if (chosen !== null && obligations.has(chosen)) {
      assign(chosen, r.row.targetId ? 'person' : 'explicit_target', r);
      continue;
    }
    free.push(r);
  }

  // Prova documental: uma conta só, da unidade, com saldo, e valores que cabem nela.
  const proven = new Map<string, { identification: BoletoIdentification; rows: BoletoRowPlan[] }>();
  for (const r of free) {
    const found = input.obligations.flatMap((o) => {
      const identification = o.unitId === input.unitId ? proof(r, o) : null;
      return identification ? [{ o, identification }] : [];
    });
    const [only] = found;
    if (found.length !== 1 || !only || !selectable(only.o)) continue;
    const entry = proven.get(only.o.id) ?? { identification: only.identification, rows: [] };
    entry.rows.push(r);
    proven.set(only.o.id, entry);
  }
  for (const [id, entry] of proven) {
    const already = groups.get(id)?.rows ?? [];
    if (!amountsFit([...already, ...entry.rows], obligations.get(id)!)) continue;
    for (const r of entry.rows) {
      assign(id, entry.identification, r);
      free.splice(free.indexOf(r), 1);
    }
  }

  const clusters = new Map<string, BoletoRowPlan[]>();
  for (const r of free) {
    const key = `${r.row.beneficiaryCnpj ?? r.row.beneficiaryName ?? ''}|${rowNumber(r) ?? ''}`;
    clusters.set(key, [...(clusters.get(key) ?? []), r]);
  }
  const plans = [...groups].map(([id, g]) =>
    planGroup(obligations.get(id)!, g.identification, g.rows, targets.get(id) ?? null, input.unitId),
  );
  for (const plan of plans) {
    for (const r of plan.rows) {
      const own = [...r.issues, ...plan.issues.filter((i) => i.rowId === r.row.id)];
      r.state = pending(own) ? 'pending' : 'ready';
    }
  }
  return {
    rows,
    groups: plans,
    unassigned: [...clusters.values()].map((cluster) => ({
      rowIds: cluster.map((r) => r.row.id),
      candidates: candidatesFor(cluster, input.obligations),
    })),
    signature: JSON.stringify(
      plans.map((p) => [
        p.obligation.id,
        p.obligation.titles.map((t) => [t.id, t.version, t.boleto]),
        p.steps.map((s) => [s.rowId, s.titleId, String(s.amount), s.dueOn]),
        p.removed,
        p.closed,
        p.state,
        p.approval,
        p.issues.map((i) => [i.code, i.level, i.acknowledged, i.detail]),
        p.rows.map((r) => [r.barcode, String(r.amount), r.issues.map((i) => [i.code, i.acknowledged])]),
      ]),
    ),
  };
}

/**
 * A prévia como vai para a tela: os boletos, as contas, as sugestões e os totais, tudo do mesmo cálculo, para a soma e as
 * linhas nunca divergirem. A pendência do boleto fica na linha dele; a da conta, no grupo.
 */
export function describeBoletoPlan(
  plan: BoletoLinkPlan,
  summaryOf: (obligationId: string) => FinanceObligationSummary,
  files: readonly { readonly pages: number; readonly pagesRead: number }[],
): Pick<BoletoDraft, 'rows' | 'groups' | 'unassigned' | 'totals'> {
  const ofRow = new Map<string, BoletoIssue[]>();
  for (const i of plan.groups.flatMap((g) => g.issues))
    if (i.rowId) ofRow.set(i.rowId, [...(ofRow.get(i.rowId) ?? []), i]);
  const rows = plan.rows.map((r): BoletoDraftRow => {
    const { read, ...values } = r.row;
    return {
      ...values,
      pages: [...read.pages],
      codeState: r.codeState,
      digitableLine: r.digitableLine,
      bankCode: r.bankCode,
      codeAmount: r.codeAmount,
      codeDueOn: r.codeDueOn,
      printedAmount: read.printedAmount,
      printedDueOn: read.printedDueOn,
      effectiveAmount: r.amount === null ? null : centsToMoney(r.amount),
      effectiveDueOn: r.dueOn,
      principal: r.principal === null ? null : centsToMoney(r.principal),
      state: r.state,
      issues: [...r.issues, ...(ofRow.get(r.row.id) ?? [])],
      linkedTo: r.link?.obligationId ? { obligationId: r.link.obligationId, label: r.link.label } : null,
    };
  });
  const counted = plan.rows.filter((r) => r.state !== 'excluded' && !r.issues.some((i) => i.code === 'code_repeated'));
  return {
    rows,
    groups: plan.groups.map((g) => ({
      target: summaryOf(g.obligation.id),
      identification: g.identification,
      rowIds: g.rows.map((r) => r.row.id),
      state: g.state,
      mode: g.mode,
      openBefore: centsToMoney(g.openBefore),
      openAfter: centsToMoney(g.openBefore),
      alreadyLinked: centsToMoney(g.alreadyLinked),
      newAmount: centsToMoney(g.newAmount),
      withoutBoleto: centsToMoney(g.withoutBoleto),
      remainder: centsToMoney(g.remainder),
      difference: centsToMoney(g.difference),
      parcels: [...g.parcels],
      approval: g.approval,
      losesApproval: g.losesApproval,
      issues: g.issues.filter((i) => i.rowId === null),
    })),
    unassigned: plan.unassigned.map((u) => ({
      rowIds: [...u.rowIds],
      candidates: u.candidates.map((c) => ({
        target: summaryOf(c.obligation.id),
        reasons: [...c.reasons],
        selectable: c.selectable,
      })),
    })),
    totals: {
      codes: counted.filter((r) => r.codeState === 'valid').length,
      pages: files.reduce((total, f) => total + f.pages, 0),
      pagesRead: files.reduce((total, f) => total + f.pagesRead, 0),
      ready: counted.filter((r) => r.state === 'ready').length,
      identified: centsToMoney(sum(counted.map((r) => r.amount ?? 0n))),
      missingAmount: counted.filter((r) => r.amount === null).length,
      missingDue: counted.filter((r) => r.dueOn === null).length,
    },
  };
}
