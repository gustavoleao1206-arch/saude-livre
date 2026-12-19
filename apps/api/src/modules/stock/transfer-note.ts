import {
  commercialUnitFromText,
  consumableQuantityText,
  type ConsumableUnit,
  dosesPerCommercialUnit,
  gtin14,
  NFE_TRANSFER_CFOPS,
} from '@sl/contracts';

/*
 * A NF-e de transferência contra o envio (ADR-0054): CFOP de transferência e, em cada lote, as mesmas doses. Regra pura: a
 * API já conferiu o emitente e o destinatário. Devolve o que não confere, uma frase por divergência.
 *
 * (§12) O insumo não tem lote: quem envia diz qual item da nota o traz, e a quantidade confere na unidade de controle.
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

/** O insumo do envio e o item da nota que o traz. */
export interface TransferSentConsumable {
  readonly name: string;
  readonly unit: ConsumableUnit;
  readonly gtin: string | null;
  readonly quantity: number;
  readonly noteItemNumber: number | null;
}

/** Como a nota escreve a própria unidade de controle: aí a quantidade é a mesma, sem embalagem no meio. */
const SAME_UNIT: Record<ConsumableUnit, RegExp> = {
  unit: /^(un|und|uni|unid|unidade|pc|p[cç]|pe[cç]a)s?\.?$/i,
  pair: /^(par|pr|pares)\.?$/i,
  pack: /^(pct|pcte|pacote|pt)s?\.?$/i,
  box: /^(cx|caixa)s?\.?$/i,
  roll: /^(rl|rol|rolo)s?\.?$/i,
  bottle: /^(fr|frs|fco|frasco)s?\.?$/i,
};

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
  consumables: readonly TransferSentConsumable[] = [],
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
    // O item de um insumo é conferido abaixo, com a quantidade dele.
    if (consumables.some((c) => c.noteItemNumber === item.itemNumber)) continue;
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
    else
      problems.push(`${label}: não traz o lote nem o GTIN de uma vacina do envio, nem foi escolhido para um insumo.`);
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
  for (const sent of consumables) {
    const item = items.find((i) => i.itemNumber === sent.noteItemNumber);
    if (!item) {
      problems.push(`${sent.name}: escolha o item da nota que traz este insumo.`);
      continue;
    }
    const gtin = gtin14(sent.gtin);
    if (gtin !== null && gtin14(item.gtin) !== null && gtin14(item.gtin) !== gtin) {
      problems.push(`${sent.name}: o código de barras do item ${String(item.itemNumber)} da nota é de outro produto.`);
      continue;
    }
    const noted = ticks(item.quantity);
    const quantity = BigInt(sent.quantity) * 10_000n;
    // Em embalagem, cada uma leva a mesma quantidade inteira da unidade de controle.
    const matches = SAME_UNIT[sent.unit].test(item.unit.trim())
      ? noted === quantity
      : noted > 0n && quantity % noted === 0n;
    if (!matches) {
      const text = `${readable(noted)} ${item.unit.trim()}`.trim();
      problems.push(
        `${sent.name}: a nota tem ${text} no item ${String(item.itemNumber)} e o envio tem ${consumableQuantityText(sent.quantity, sent.unit)}.`,
      );
    }
  }
  return problems;
}
