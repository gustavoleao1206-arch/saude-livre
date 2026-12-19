import { commercialUnitFromText, dosesPerCommercialUnit, gtin14, NFE_TRANSFER_CFOPS } from '@sl/contracts';

/*
 * A NF-e de transferência contra o envio (ADR-0054): CFOP de transferência e, em cada lote, as mesmas doses. Regra pura: a
 * API já conferiu o emitente e o destinatário. Devolve o que não confere, uma frase por divergência.
 */

export interface TransferNoteItem {
  readonly itemNumber: number;
  readonly cfop: string | null;
  readonly gtin: string | null;
  readonly unit: string;
  readonly quantity: string;
  readonly lots: readonly { readonly lotNumber: string; readonly quantity: string }[];
}

export interface TransferSentLine {
  readonly lotNumber: string;
  readonly doses: number;
  readonly product: {
    readonly name: string;
    readonly gtin: string | null;
    readonly dosesPerVial: number;
    readonly vialsPerPack: number;
  };
}

/** Quantidade com 4 casas em décimos de milésimo, para somar sem arredondar. */
const ticks = (quantity: string): bigint => {
  const [whole = '0', fraction = ''] = quantity.split('.');
  return BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, '0').slice(0, 4));
};
const plural = (doses: number | string) => `${String(doses)} ${String(doses) === '1' ? 'dose' : 'doses'}`;
/** Doses em décimos de milésimo, como número legível ("12" ou "12,5"). */
const readable = (value: bigint): string => {
  const fraction = (value % 10_000n).toString().padStart(4, '0').replace(/0+$/, '');
  return `${(value / 10_000n).toString()}${fraction ? `,${fraction}` : ''}`;
};

/** O que a nota diz de um lote (ou de um produto sem lote na nota): doses certas e quantidades em unidade desconhecida. */
interface Noted {
  doses: bigint;
  unknown: bigint;
}

export function transferNoteProblems(
  items: readonly TransferNoteItem[],
  lines: readonly TransferSentLine[],
  sameState: boolean,
): string[] {
  const problems: string[] = [];
  const cfops = NFE_TRANSFER_CFOPS.filter((c) => c.startsWith(sameState ? '5' : '6'));
  const byLine = new Map<TransferSentLine, Noted>();
  const byGtin = new Map<string, Noted>();
  const add = <K>(map: Map<K, Noted>, key: K, unit: string, product: TransferSentLine['product'], quantity: bigint) => {
    const noted = map.get(key) ?? { doses: 0n, unknown: 0n };
    const known = commercialUnitFromText(unit);
    if (known) noted.doses += quantity * BigInt(dosesPerCommercialUnit(known, product));
    else noted.unknown += quantity;
    map.set(key, noted);
  };

  for (const item of items) {
    const label = `Item ${String(item.itemNumber)}`;
    if (!item.cfop || !cfops.includes(item.cfop as never)) {
      const accepted = cfops.map((c) => `${c.slice(0, 1)}.${c.slice(1)}`).join(' ou ');
      problems.push(`${label}: o CFOP não é de transferência (${accepted}).`);
    }
    const gtin = gtin14(item.gtin);
    if (item.lots.length > 0) {
      if (item.lots.reduce((sum, l) => sum + ticks(l.quantity), 0n) !== ticks(item.quantity))
        problems.push(`${label}: a soma dos lotes não é a quantidade do item.`);
      for (const lot of item.lots) {
        const sent = lines.filter((l) => l.lotNumber === lot.lotNumber);
        // O mesmo número de lote em duas apresentações: o GTIN decide.
        const line = sent.length > 1 ? sent.find((l) => gtin !== null && gtin14(l.product.gtin) === gtin) : sent[0];
        if (line) add(byLine, line, item.unit, line.product, ticks(lot.quantity));
        else problems.push(`Lote ${lot.lotNumber}: está na nota e não está no envio.`);
      }
      continue;
    }
    const line = gtin === null ? undefined : lines.find((l) => gtin14(l.product.gtin) === gtin);
    if (line) add(byGtin, gtin!, item.unit, line.product, ticks(item.quantity));
    else problems.push(`${label}: a nota não traz o lote nem o GTIN de uma vacina do envio.`);
  }

  const compare = (label: string, noted: Noted, doses: number, product: TransferSentLine['product']) => {
    const sent = BigInt(doses) * 10_000n;
    // Unidade desconhecida ("UN"): vale se bater como dose, frasco ou embalagem.
    const factors =
      noted.unknown === 0n
        ? [0]
        : (['dose', 'vial', 'pack'] as const).map((unit) => dosesPerCommercialUnit(unit, product));
    if (factors.some((factor) => noted.doses + noted.unknown * BigInt(factor) === sent)) return;
    problems.push(
      noted.unknown > 0n
        ? `${label}: a quantidade da nota não bate com ${plural(doses)} do envio.`
        : `${label}: a nota tem ${plural(readable(noted.doses))} e o envio tem ${plural(doses)}.`,
    );
  };
  const open: TransferSentLine[] = [];
  for (const line of lines) {
    const noted = byLine.get(line);
    if (noted) compare(`Lote ${line.lotNumber}`, noted, line.doses, line.product);
    else open.push(line);
  }
  for (const [gtin, noted] of byGtin) {
    const covered = open.filter((l) => gtin14(l.product.gtin) === gtin);
    const product = lines.find((l) => gtin14(l.product.gtin) === gtin)!.product;
    compare(
      product.name,
      noted,
      covered.reduce((sum, l) => sum + l.doses, 0),
      product,
    );
  }
  for (const line of open) {
    const gtin = gtin14(line.product.gtin);
    if (gtin === null || !byGtin.has(gtin)) problems.push(`Lote ${line.lotNumber}: está no envio e não está na nota.`);
  }
  return problems;
}
