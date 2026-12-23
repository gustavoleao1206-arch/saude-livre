import { documentNumberKey, findDocumentCodes, type NfeKeyOk, type PaymentCodeOk } from '@sl/contracts';
import { elect, type PageReading, printedCodeIn, readPage } from './document-fields.js';
import { type DocumentLine, type DocumentPage, linesOf } from './document-layout.js';

/**
 * Os boletos de um arquivo, um por código (ADR-0071), com a página e o que está impresso em volta: valor, vencimento, quem
 * recebe, quem paga, documento e parcela. Usa as mesmas regras de `document-fields.ts` e também não inventa: o que não está
 * escrito sai nulo, e o código que não confere sai como está no papel, para a pessoa corrigir.
 */
export interface BoletoSlip {
  /** Nula quando o código veio do texto solto do arquivo, fora das páginas. */
  readonly page: number | null;
  readonly source: 'text' | 'image';
  /** A linha digitável; o texto impresso, quando os dígitos não conferem; vazio, quando não há linha. */
  readonly code: string;
  readonly valid: boolean;
  readonly printedAmount: string | null;
  readonly printedDueOn: string | null;
  readonly beneficiaryName: string | null;
  readonly beneficiaryCnpj: string | null;
  readonly payerCnpj: string | null;
  readonly documentRef: string | null;
  readonly parcelLabel: string | null;
  readonly nossoNumero: string | null;
  readonly series: string | null;
  /** A chave da NF-e que prova a nota: a da mesma página ou a única do arquivo, do mesmo emissor e número. */
  readonly nfeKey: string | null;
}

export interface NumberedPage extends DocumentPage {
  readonly number: number;
  readonly source: 'text' | 'image';
}

const lineText = (line: DocumentLine): string => line.words.map((w) => w.text).join(' ');
const pageOf = (lines: readonly DocumentLine[]): DocumentPage => ({ words: lines.flatMap((l) => l.words) });

/** O papel é um boleto, mesmo sem a linha digitável legível. */
const BOLETO_MARK = /NOSSO N[UÚ]MERO|FICHA DE COMPENSA|RECIBO DO (?:PAGADOR|SACADO)/i;

interface Piece {
  readonly code: PaymentCodeOk | null;
  readonly lines: readonly DocumentLine[];
}

/** Um pedaço da página por boleto: do código dele até o do próximo. Com um código só, a página inteira. */
function piecesOf(page: DocumentPage, today: string): Piece[] {
  const lines = linesOf(page);
  const codes = findDocumentCodes(lines.map(lineText).join('\n'), today).paymentCodes;
  if (codes.length <= 1) return [{ code: codes[0] ?? null, lines }];
  const at = new Map<string, number>();
  lines.forEach((line, i) => {
    for (const code of findDocumentCodes(lineText(line), today).paymentCodes)
      if (!at.has(code.barcode)) at.set(code.barcode, i);
  });
  // Algum código não está inteiro numa linha: não dá para dizer o que é de quem.
  if (at.size < codes.length) return codes.map((code) => ({ code, lines: [] }));
  const order = [...codes].sort((a, b) => at.get(a.barcode)! - at.get(b.barcode)!);
  return order.map((code, i) => {
    const next = order[i + 1];
    return { code, lines: lines.slice(i === 0 ? 0 : at.get(code.barcode)!, next ? at.get(next.barcode)! : undefined) };
  });
}

function partiesOf(read: PageReading, own: ReadonlySet<string>) {
  const cnpjOf = (role: 'beneficiary' | 'payer', test: (cnpj: string) => boolean) =>
    read.parties.find((p) => p.role === role && p.cnpj !== null && test(p.cnpj))?.cnpj ?? null;
  return {
    beneficiary: cnpjOf('beneficiary', (c) => !own.has(c)),
    // Quem paga é a própria rede: o CNPJ dela vale em qualquer lugar do boleto.
    payer: read.parties.find((p) => p.cnpj !== null && own.has(p.cnpj))?.cnpj ?? cnpjOf('payer', () => true),
  };
}

/** Os boletos das páginas lidas, na ordem do arquivo. A mesma página repetida aparece de novo: quem junta é a conferência. */
export function readBoletoSlips(
  pages: readonly NumberedPage[],
  options: { readonly today: string; readonly ownCnpjs: ReadonlySet<string> },
): BoletoSlip[] {
  const whole = pages.map((page) => ({ page, read: readPage(page, options.today) }));
  const keys = new Map<string, NfeKeyOk>();
  for (const { read } of whole)
    for (const k of read.nfeKeys) if (!options.ownCnpjs.has(k.issuerCnpj)) keys.set(k.key, k);
  const onlyKey = keys.size === 1 ? [...keys.values()][0]! : null;

  return whole.flatMap(({ page, read: all }) => {
    const pieces = piecesOf(page, options.today);
    return pieces.flatMap((piece): BoletoSlip[] => {
      const read = pieces.length === 1 ? all : readPage(pageOf(piece.lines), options.today);
      const value = (field: keyof PageReading['values']) => elect(read.values[field]).value;
      const printed = piece.code ? null : printedCodeIn(all.text);
      if (!piece.code && !printed && !BOLETO_MARK.test(all.text)) return [];
      const { beneficiary, payer } = partiesOf(read, options.ownCnpjs);
      const documentRef = value('documentNumber');
      const [printedAmount, printedDueOn] = [value('amount'), value('dueOn')];
      // Sem código e sem valor nem data não há o que conferir: é o verso, o comprovante ou uma carta.
      if (!piece.code && !printed && !printedAmount && !printedDueOn) return [];
      const here = all.nfeKeys.find((k) => keys.has(k.key)) ?? null;
      const proof =
        here ??
        (onlyKey &&
        onlyKey.issuerCnpj === beneficiary &&
        documentNumberKey(documentRef) === documentNumberKey(onlyKey.number)
          ? onlyKey
          : null);
      return [
        {
          page: page.number,
          source: page.source,
          code: piece.code?.digitableLine ?? printed ?? '',
          valid: piece.code !== null,
          printedAmount,
          printedDueOn,
          beneficiaryName: elect(read.beneficiary).value,
          beneficiaryCnpj: beneficiary,
          payerCnpj: payer,
          documentRef: documentRef?.slice(0, 40) ?? null,
          parcelLabel: value('parcel'),
          nossoNumero: value('ourNumber'),
          series: value('series'),
          nfeKey: proof?.key ?? null,
        },
      ];
    });
  });
}

/** Os códigos que só o texto corrido do arquivo tem (um PDF fora do padrão): sem página e sem o que está em volta. */
export function looseSlips(texts: readonly string[], known: readonly BoletoSlip[], today: string): BoletoSlip[] {
  const seen = new Set(known.map((s) => s.code));
  const found = new Map(
    texts.flatMap((t) => findDocumentCodes(t, today).paymentCodes).map((c) => [c.digitableLine, c] as const),
  );
  return [...found.keys()]
    .filter((line) => !seen.has(line))
    .map((code) => ({
      page: null,
      source: 'text',
      code,
      valid: true,
      printedAmount: null,
      printedDueOn: null,
      beneficiaryName: null,
      beneficiaryCnpj: null,
      payerCnpj: null,
      documentRef: null,
      parcelLabel: null,
      nossoNumero: null,
      series: null,
      nfeKey: null,
    }));
}
