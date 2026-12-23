import { z } from 'zod';
import { isValidCnpj } from './br.js';

/*
 * NF-e (modelo 55) no recebimento de vacinas (M04 2.4.5). Regras puras, usadas pela API e pela
 * leitura do XML no navegador (`apps/web/src/lib/nfe`, do Claude).
 *
 * Chave de acesso (44 posições): cUF(2) AAMM(4) CNPJ do emitente(14) modelo(2) série(3)
 * número(9) tipo de emissão(1) código numérico(8) dígito verificador(1).
 * CNPJ alfanumérico (IN RFB 2.229/2024): as 14 posições do emitente aceitam letras em 12 delas, e
 * o dígito verificador da chave usa o valor ASCII − 48 de cada caractere, como no CNPJ
 * (A CONFIRMAR na nota técnica vigente da SEFAZ antes da homologação da etapa 3).
 */

/** Códigos IBGE das UFs (cUF). */
const IBGE_UF_CODES = new Set([
  11, 12, 13, 14, 15, 16, 17, 21, 22, 23, 24, 25, 26, 27, 28, 29, 31, 32, 33, 35, 41, 42, 43, 50, 51, 52, 53,
]);

export const NFE_ACCESS_KEY_PATTERN = /^\d{6}[0-9A-Z]{12}\d{2}\d{24}$/;

/** Remove espaços e pontuação da chave digitada e põe em maiúsculas. */
export const normalizeNfeAccessKey = (value: string): string => value.replace(/[\s.\-/]/g, '').toUpperCase();

/** Dígito verificador da chave (módulo 11, pesos 2 a 9 da direita para a esquerda). */
export const nfeAccessKeyCheckDigit = (first43: string): number => {
  let sum = 0;
  let weight = 2;
  for (let i = first43.length - 1; i >= 0; i -= 1) {
    sum += (first43.charCodeAt(i) - 48) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
};

export interface NfeAccessKeyParts {
  ufCode: number;
  /** "AAMM" da emissão. */
  yearMonth: string;
  issuerCnpj: string;
  model: string;
  series: number;
  number: number;
  emissionType: number;
}

/** Decompõe uma chave válida (normalizada); `null` se a chave não for válida. */
export function parseNfeAccessKey(value: string): NfeAccessKeyParts | null {
  const key = normalizeNfeAccessKey(value);
  if (!NFE_ACCESS_KEY_PATTERN.test(key)) return null;
  if (nfeAccessKeyCheckDigit(key.slice(0, 43)) !== Number(key[43])) return null;
  const ufCode = Number(key.slice(0, 2));
  const month = Number(key.slice(4, 6));
  const issuerCnpj = key.slice(6, 20);
  const model = key.slice(20, 22);
  const emissionType = Number(key.slice(34, 35));
  if (!IBGE_UF_CODES.has(ufCode) || month < 1 || month > 12 || model !== '55' || emissionType < 1) return null;
  if (!isValidCnpj(issuerCnpj)) return null;
  return {
    ufCode,
    yearMonth: key.slice(2, 6),
    issuerCnpj,
    model,
    series: Number(key.slice(22, 25)),
    number: Number(key.slice(25, 34)),
    emissionType,
  };
}

export const isValidNfeAccessKey = (value: string): boolean => parseNfeAccessKey(value) !== null;

/** Chave na ENTRADA: com ou sem espaços; sai normalizada. */
export const NfeAccessKeySchema = z
  .string({ error: 'Informe a chave de acesso da NF-e' })
  .max(64, { message: 'Chave de acesso inválida', abort: true })
  .overwrite(normalizeNfeAccessKey)
  .refine(isValidNfeAccessKey, 'Chave de acesso inválida: confira os 44 caracteres')
  .meta({
    description: 'Chave de acesso da NF-e (44 posições)',
    example: '27261111222333000181550010000012341000012342',
  });
/** Chave nas RESPOSTAS. */
export const NfeAccessKeyValueSchema = z.string().regex(NFE_ACCESS_KEY_PATTERN);

/**
 * A chave confere com o que foi digitado da nota: emitente, série e número (2.4.5). Devolve o
 * campo divergente, ou `null` se tudo confere.
 */
export function nfeKeyMismatch(
  key: string,
  invoice: { issuerCnpj: string; series: number; number: number },
): 'issuerCnpj' | 'series' | 'number' | null {
  const parts = parseNfeAccessKey(key);
  if (!parts) return null;
  if (parts.issuerCnpj !== invoice.issuerCnpj) return 'issuerCnpj';
  if (parts.series !== invoice.series) return 'series';
  if (parts.number !== invoice.number) return 'number';
  return null;
}

// ---------------------------------------------------------------- lotes

/** Número do lote normalizado: maiúsculas, sem espaços nem separadores nas pontas. */
export const normalizeLotNumber = (value: string): string => value.normalize('NFC').toUpperCase().replace(/\s+/g, '');

export const LOT_NUMBER_PATTERN = /^[0-9A-Z][0-9A-Z./-]{0,29}$/;

/** Lote na ENTRADA. */
export const LotNumberSchema = z
  .string({ error: 'Informe o lote' })
  .max(60, { message: 'Lote inválido', abort: true })
  .overwrite(normalizeLotNumber)
  .regex(LOT_NUMBER_PATTERN, 'Use até 30 letras, números, ponto, barra ou hífen');

/**
 * Validade impressa como "mês/ano" vira o último dia do mês (2.4.5). Aceita "MM/AAAA" e "AAAA-MM";
 * devolve "AAAA-MM-DD" ou `null` se não reconhecer.
 */
export function expiryFromMonthYear(value: string): string | null {
  const text = value.trim();
  const m = /^(\d{1,2})\/(\d{4})$/.exec(text) ?? null;
  const iso = /^(\d{4})-(\d{1,2})$/.exec(text) ?? null;
  const year = m ? Number(m[2]) : iso ? Number(iso[1]) : NaN;
  const month = m ? Number(m[1]) : iso ? Number(iso[2]) : NaN;
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12 || year < 2000) return null;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year)}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- unidade comercial

/** Unidade em que a nota ou o pedido informa a quantidade. O saldo é sempre em doses. */
export const COMMERCIAL_UNITS = ['pack', 'vial', 'dose'] as const;
export const CommercialUnitSchema = z.enum(COMMERCIAL_UNITS, { error: 'Selecione a unidade' });
export type CommercialUnit = z.infer<typeof CommercialUnitSchema>;
export const COMMERCIAL_UNIT_LABELS: Record<CommercialUnit, string> = {
  pack: 'Embalagem',
  vial: 'Frasco',
  dose: 'Dose',
};

/** Doses por unidade comercial, a partir dos fatores da apresentação (copiados no item). */
export const dosesPerCommercialUnit = (
  unit: CommercialUnit,
  product: { dosesPerVial: number; vialsPerPack: number },
): number =>
  unit === 'dose' ? 1 : unit === 'vial' ? product.dosesPerVial : product.dosesPerVial * product.vialsPerPack;

/** A unidade comercial pelo texto da nota (`uCom`); nula quando o texto não diz ("UN", por exemplo). */
export function commercialUnitFromText(text: string): CommercialUnit | null {
  const unit = text.trim().toUpperCase();
  if (/^(CX|CAIXA|EMB|PACK)$/.test(unit)) return 'pack';
  if (/^(FR|FRASCO|VIAL)$/.test(unit)) return 'vial';
  if (/^(DOSE|DOS|DOSES)$/.test(unit)) return 'dose';
  return null;
}

// ---------------------------------------------------------------- rascunho lido do XML

/**
 * Um item do rascunho da nota. Os valores vêm como texto decimal com ponto ("10.0000", "1234.56"), como no XML; o que
 * a nota não traz vem `"0.00"` (valores), nulo (GTIN, código ANVISA, fabricação) ou vazio (validade).
 * `rastro` (lote, validade, fabricação, quantidade na unidade comercial) e `med` (código ANVISA) vêm do grupo do item.
 */
export const NfeDraftItemSchema = z
  .object({
    itemNumber: z.number().int().min(1),
    /** O GTIN da embalagem comercial (`cEAN`). O da unidade tributável só entra aqui quando ela é a mesma da comercial. */
    gtin: z.string().nullable(),
    /** (0.93.0, ADR-0070) O código de barras como veio, quando não é um GTIN válido ("SEM GTIN" e vazio não contam). */
    invalidGtin: z.string().nullable().optional(),
    /** (0.93.0) A unidade tributável da nota, quando difere da comercial: serve de pista, nunca de identificação. */
    taxable: z
      .object({ gtin: z.string().nullable(), unitText: z.string(), quantity: z.string() })
      .nullable()
      .optional(),
    /**
     * (0.51.0, ADR-0045 etapa 2) Código do produto no fornecedor (`cProd`), NCM e CFOP, quando a leitura traz (o XML
     * traz; a leitura da DANFE, ainda não).
     */
    supplierCode: z.string().nullable().optional(),
    ncm: z.string().nullable().optional(),
    cfop: z.string().nullable().optional(),
    description: z.string(),
    anvisaCode: z.string().nullable(),
    /** uCom como veio na nota (ex.: "CX", "FR", "DOSE"). */
    commercialUnitText: z.string(),
    quantity: z.string(),
    unitPrice: z.string(),
    productValue: z.string(),
    discount: z.string(),
    freight: z.string(),
    insurance: z.string(),
    other: z.string(),
    ipi: z.string(),
    icmsSt: z.string(),
    /** Destaques fiscais do XML para conferência. Não somar novamente ao custo de aquisição. */
    taxDetails: z.array(z.object({ label: z.string(), amount: z.string() })).optional(),
    lots: z.array(
      z.object({
        lotNumber: z.string(),
        quantity: z.string(),
        manufacturedOn: z.string().nullable(),
        /** AAAA-MM-DD; vazio quando a nota não traz. */
        expiresOn: z.string(),
      }),
    ),
  })
  .meta({ id: 'NfeDraftItem' });
export type NfeDraftItem = z.infer<typeof NfeDraftItemSchema>;

/**
 * O que a leitura da nota extrai para PRÉ-PREENCHER o recebimento: a do XML, no navegador (`lib/nfe`), e, desde a
 * 0.41.0, a da foto ou do PDF da DANFE, na API (`POST /stock/receipts/read-document`). Nada disto é confiado pela API:
 * o formulário é conferido e enviado como `StockReceiptCreateRequest`. Na leitura da DANFE, o que não foi lido vem vazio
 * (`accessKey`, `issuedOn`, o emitente e o nome), zero (`number`, `series`) ou `"0.00"` (`total`); o destinatário não
 * lido é o CNPJ da unidade que recebe.
 */
export const NfeDraftSchema = z
  .object({
    accessKey: z.string(),
    number: z.number().int().min(0),
    series: z.number().int().min(0),
    issuedOn: z.string(),
    issuerCnpj: z.string(),
    issuerName: z.string(),
    recipientCnpj: z.string(),
    /** vNF, em reais com 2 casas. */
    total: z.string(),
    items: z.array(NfeDraftItemSchema),
    /** (4b) Duplicatas (`cobr/dup`): número, vencimento (AAAA-MM-DD) e valor. */
    installments: z.array(z.object({ number: z.string(), dueOn: z.string(), amount: z.string() })),
    /** Avisos da leitura (campo ausente, unidade não reconhecida), em pt-BR. Nunca citam o que foi lido. */
    warnings: z.array(z.string()),
  })
  .meta({ id: 'NfeDraft' });
export type NfeDraft = z.infer<typeof NfeDraftSchema>;
