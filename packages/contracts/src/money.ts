import { z } from 'zod';

/*
 * Valores em reais (0.4.0). No banco `numeric(14,2)` (valores) e `numeric(14,4)` (preço unitário e
 * custo por dose); na API `Prisma.Decimal`; no contrato, texto decimal com ponto, sem separador de
 * milhar ("1234.50"). Nunca `number`: o arredondamento de ponto flutuante muda centavos.
 * As contas puras daqui usam inteiros (BigInt) em centavos ou décimos de milésimo.
 */

/** Valor em reais: até 12 dígitos inteiros e 2 decimais (`numeric(14,2)`). */
export const MONEY_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;
/** Preço unitário ou custo por dose: até 10 dígitos inteiros e 4 decimais (`numeric(14,4)`). */
export const UNIT_PRICE_PATTERN = /^\d{1,10}(\.\d{1,4})?$/;
/** Forma devolvida pela API: sempre com 2 casas. */
export const MONEY_VALUE_PATTERN = /^\d{1,12}\.\d{2}$/;
/** Forma devolvida pela API: sempre com 4 casas. */
export const UNIT_PRICE_VALUE_PATTERN = /^\d{1,10}\.\d{4}$/;

/** Valor em reais na ENTRADA ("1234.5" ou "1234.50"). */
export const MoneySchema = z
  .string({ error: 'Informe o valor' })
  .trim()
  .regex(MONEY_PATTERN, 'Use até 2 casas decimais, com ponto (ex.: 1234.50)')
  .meta({ description: 'Valor em reais, texto decimal com ponto', example: '1234.50' });
/** Valor em reais nas RESPOSTAS (sempre 2 casas). */
export const MoneyValueSchema = z.string().regex(MONEY_VALUE_PATTERN);

/** Preço unitário na ENTRADA (até 4 casas). */
export const UnitPriceSchema = z
  .string({ error: 'Informe o preço' })
  .trim()
  .regex(UNIT_PRICE_PATTERN, 'Use até 4 casas decimais, com ponto (ex.: 89.9000)')
  .meta({ description: 'Preço unitário, texto decimal com ponto', example: '89.9000' });
/** Preço unitário nas RESPOSTAS (sempre 4 casas). */
export const UnitPriceValueSchema = z.string().regex(UNIT_PRICE_VALUE_PATTERN);

const scaled = (value: string, places: number): bigint => {
  // O sinal vale para o número inteiro: "-5.50" é −550, não −5 + 50 (revisão da 4a).
  const negative = value.startsWith('-');
  const [int, frac = ''] = (negative ? value.slice(1) : value).split('.');
  const abs = BigInt(int || '0') * 10n ** BigInt(places) + BigInt((frac + '0'.repeat(places)).slice(0, places) || '0');
  return negative ? -abs : abs;
};

const formatScaled = (value: bigint, places: number): string => {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(places);
  const int = abs / base;
  const frac = (abs % base).toString().padStart(places, '0');
  return `${negative ? '-' : ''}${int.toString()}.${frac}`;
};

/** "1234.5" → 123450n (centavos); "-5.5" → −550n. Só para textos de dinheiro (com ou sem sinal). */
export const moneyToCents = (value: string): bigint => scaled(value, 2);
/** 123450n → "1234.50". */
export const centsToMoney = (cents: bigint): string => formatScaled(cents, 2);
/** "89.9" → 899000n (décimos de milésimo). Só para textos que casam com `UNIT_PRICE_PATTERN`. */
export const unitPriceToTicks = (value: string): bigint => scaled(value, 4);
/** 899000n → "89.9000". */
export const ticksToUnitPrice = (ticks: bigint): string => formatScaled(ticks, 4);

/** Divisão com arredondamento "meio para cima" (valores não negativos). */
const divRound = (numerator: bigint, denominator: bigint): bigint =>
  (numerator * 2n + denominator) / (denominator * 2n);

/**
 * Componentes do custo de aquisição de um item da nota (2.4.5). O que entra no custo fica a
 * confirmar com o contador (ROADMAP): a fórmula é produto − desconto + frete + seguro + outras
 * despesas + IPI + ICMS-ST.
 */
export interface AcquisitionCostParts {
  product: string;
  discount: string;
  freight: string;
  insurance: string;
  other: string;
  ipi: string;
  icmsSt: string;
}

/** Custo de aquisição do item em centavos (pode ser negativo se o desconto passar do resto). */
export const acquisitionCostCents = (parts: AcquisitionCostParts): bigint =>
  moneyToCents(parts.product) -
  moneyToCents(parts.discount) +
  moneyToCents(parts.freight) +
  moneyToCents(parts.insurance) +
  moneyToCents(parts.other) +
  moneyToCents(parts.ipi) +
  moneyToCents(parts.icmsSt);

/**
 * (0.93.0, ADR-0070 §2.6) O custo de uma linha da nota que foi recusada em parte. `parts` é o da linha inteira; o aceito é
 * proporcional às doses, com arredondamento meio para cima, e a soma das parcelas devolvidas fecha com ele no centavo.
 */
export function acceptedCostParts(parts: AcquisitionCostParts, accepted: number, total: number): AcquisitionCostParts {
  if (!Number.isInteger(accepted) || !Number.isInteger(total) || total < 1 || accepted < 0 || accepted > total)
    throw new RangeError('aceito e total inválidos');
  if (accepted === total) return parts;
  const portion = (cents: bigint) => divRound(cents * BigInt(accepted), BigInt(total));
  const names = ['product', 'discount', 'freight', 'insurance', 'other', 'ipi', 'icmsSt'] as const;
  const cents = Object.fromEntries(names.map((n) => [n, portion(moneyToCents(parts[n]))])) as Record<
    (typeof names)[number],
    bigint
  >;
  const line = acquisitionCostCents(parts);
  const target = line > 0n ? portion(line) : 0n;
  const sum = () => names.reduce((s, n) => (n === 'discount' ? s - cents[n] : s + cents[n]), 0n);
  // A sobra do arredondamento, de poucos centavos, fica na maior parcela.
  for (let diff = target - sum(); diff !== 0n; diff = target - sum()) {
    if (diff > 0n) cents.product += diff;
    else {
      const largest = names.filter((n) => n !== 'discount').reduce((a, b) => (cents[b] > cents[a] ? b : a));
      cents[largest] -= cents[largest] < -diff ? cents[largest] : -diff;
    }
  }
  return Object.fromEntries(names.map((n) => [n, centsToMoney(cents[n])])) as unknown as AcquisitionCostParts;
}

/** Custo por dose em décimos de milésimo de real, arredondado meio para cima. `doses` ≥ 1. */
export const costPerDoseTicks = (costCents: bigint, doses: number): bigint => {
  if (!Number.isInteger(doses) || doses < 1) throw new RangeError('doses deve ser inteiro positivo');
  if (costCents <= 0n) return 0n;
  return divRound(costCents * 100n, BigInt(doses));
};

/** Valor de uma linha de pedido: quantidade × preço unitário, arredondado para centavos. */
export const lineTotalCents = (quantity: number, unitPrice: string): bigint => {
  if (!Number.isInteger(quantity) || quantity < 0) throw new RangeError('quantidade deve ser inteira');
  return divRound(BigInt(quantity) * unitPriceToTicks(unitPrice), 100n);
};

/** Tolerância na conferência do total da nota com a soma dos itens (R$ 0,05). */
export const INVOICE_TOTAL_TOLERANCE_CENTS = 5n;

/**
 * Variação do preço da nota sobre o preço aprovado, em pontos percentuais com 1 casa
 * (ex.: 5.2 = 5,2% acima). `null` sem preço aprovado (bonificação, sem pedido).
 */
export const priceVariancePercent = (paidTicks: bigint, approvedTicks: bigint): number | null => {
  if (approvedTicks <= 0n) return null;
  const diff = paidTicks - approvedTicks;
  const tenths = divRound((diff < 0n ? -diff : diff) * 1000n, approvedTicks);
  return ((diff < 0n ? -1 : 1) * Number(tenths)) / 10;
};

/** Decisão 8: preço acima do aprovado além de 5% gera alerta (não bloqueia). */
export const PRICE_VARIANCE_ALERT_PERCENT = 5;

// ---------------------------------------------------------------- rateios da Etapa 4 (M05/M06, 0.5.0)

/** Percentual "2.49" em centésimos de ponto percentual (249n). Só para textos que casam com `PERCENT_PATTERN`. */
export const percentToBasisPoints = (percent: string): bigint => scaled(percent, 2);
/** 1500n → "15.00". */
export const basisPointsToPercent = (basisPoints: bigint): string => formatScaled(basisPoints, 2);

/** `percent` de um valor em centavos, arredondado meio para cima (taxa de cartão, desconto percentual). */
export const percentOfCents = (cents: bigint, percent: string): bigint => {
  if (cents < 0n) throw new RangeError('valor negativo');
  return divRound(cents * percentToBasisPoints(percent), 10000n);
};

/**
 * Percentual efetivo do desconto sobre a referência, com 2 casas, arredondado meio para cima
 * (alçada, 2.4.3). Referência zero → "0.00".
 */
export const effectiveDiscountPercent = (discountCents: bigint, referenceCents: bigint): string => {
  if (referenceCents <= 0n || discountCents <= 0n) return '0.00';
  return basisPointsToPercent(divRound(discountCents * 10000n, referenceCents));
};

/**
 * Rateia `totalCents` proporcionalmente aos pesos pelo MAIOR RESTO (2.4.3, N12): cada parte recebe o
 * piso proporcional, e os centavos que sobram vão às partes de maior resto (empate: a primeira). A
 * soma sempre fecha. Pesos não negativos; todos zero → tudo na primeira parte.
 */
export const allocateLargestRemainder = (totalCents: bigint, weights: readonly bigint[]): bigint[] => {
  if (weights.length === 0) return [];
  if (totalCents < 0n || weights.some((w) => w < 0n)) throw new RangeError('valores negativos');
  const sum = weights.reduce((a, b) => a + b, 0n);
  if (sum === 0n) return weights.map((_, i) => (i === 0 ? totalCents : 0n));
  const parts = weights.map((w) => (totalCents * w) / sum);
  const remainders = weights.map((w, i) => ({ i, r: (totalCents * w) % sum }));
  let left = totalCents - parts.reduce((a, b) => a + b, 0n);
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of remainders) {
    if (left === 0n) break;
    parts[i] = (parts[i] ?? 0n) + 1n;
    left -= 1n;
  }
  return parts;
};

/** Divide em `n` parcelas iguais; os centavos que sobram vão para a PRIMEIRA (2.4.9, 2.4.10). */
export const splitInstallments = (totalCents: bigint, n: number): bigint[] => {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('parcelas deve ser inteiro positivo');
  if (totalCents < 0n) throw new RangeError('valor negativo');
  const base = totalCents / BigInt(n);
  const rest = totalCents - base * BigInt(n);
  return Array.from({ length: n }, (_, i) => (i === 0 ? base + rest : base));
};

/**
 * Valor de `doses` doses canceladas de um item cujo total vigente é `itemTotalCents` com
 * `remainingDoses` doses (N12): proporcional, e quem cancela a última dose leva o saldo do item.
 */
export const cancelledDosesValue = (itemTotalCents: bigint, remainingDoses: number, doses: number): bigint => {
  if (!Number.isInteger(remainingDoses) || !Number.isInteger(doses) || doses < 1 || doses > remainingDoses) {
    throw new RangeError('doses fora do item');
  }
  if (doses === remainingDoses) return itemTotalCents;
  return (itemTotalCents * BigInt(doses)) / BigInt(remainingDoses);
};

/**
 * Quanto devolver ao reduzir o total da venda para `newTotalCents` (2.4.8, N2):
 * `max(0, pago − devolvido − devolução pendente − novo total)`.
 */
export const refundDueCents = (
  paidCents: bigint,
  refundedCents: bigint,
  pendingCents: bigint,
  newTotalCents: bigint,
): bigint => {
  const due = paidCents - refundedCents - pendingCents - newTotalCents;
  return due > 0n ? due : 0n;
};
