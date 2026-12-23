import * as C from "@sl/contracts";

/** Um item de uma NF-e SINTÉTICA para o recebimento. Nenhum CNPJ, nome ou produto é real. */
export interface NoteItem {
  readonly name: string;
  readonly unit: string;
  readonly quantity: number;
  readonly value: string;
  readonly code?: string;
  readonly gtin?: string;
  readonly anvisa?: string;
  /** A unidade tributável, quando é outra que a comercial. */
  readonly taxable?: { readonly gtin?: string; readonly unit: string; readonly quantity: number };
  readonly lots?: readonly { readonly number: string; readonly quantity: number; readonly expiresOn: string }[];
}
export interface Note {
  readonly number: number;
  readonly items: readonly NoteItem[];
  readonly issuer?: string;
  readonly recipient?: string;
}
/** O primeiro fornecedor e a unidade ativa da massa fictícia (`@/mocks`). */
export const NOTE_SUPPLIER = "55667788000186";
export const NOTE_UNIT = "11222333000181";

export function noteKey(number: number, issuer = NOTE_SUPPLIER) {
  const prefix = `272612${issuer}55001${String(number).padStart(9, "0")}112345678`;
  return prefix + C.nfeAccessKeyCheckDigit(prefix);
}
export function noteXml({ number, items, issuer = NOTE_SUPPLIER, recipient = NOTE_UNIT }: Note): string {
  const key = noteKey(number, issuer);
  const total = C.centsToMoney(items.reduce((n, i) => n + C.moneyToCents(i.value), 0n));
  const lines = items.map((i, n) => {
    const lots = (i.lots ?? []).map(
      (l) =>
        `<rastro><nLote>${l.number}</nLote><qLote>${l.quantity.toFixed(3)}</qLote><dFab>2026-01-10</dFab><dVal>${l.expiresOn}</dVal></rastro>`,
    );
    const med = i.anvisa ? `<med><cProdANVISA>${i.anvisa}</cProdANVISA></med>` : "";
    const taxable = i.taxable
      ? `<cEANTrib>${i.taxable.gtin ?? "SEM GTIN"}</cEANTrib><uTrib>${i.taxable.unit}</uTrib><qTrib>${i.taxable.quantity.toFixed(4)}</qTrib>`
      : "";
    return (
      `<det nItem="${String(n + 1)}"><prod><cProd>${i.code ?? `P-${String(n + 1)}`}</cProd><cEAN>${i.gtin ?? "SEM GTIN"}</cEAN>` +
      `<xProd>${i.name}</xProd><NCM>30024120</NCM><CFOP>5102</CFOP><uCom>${i.unit}</uCom><qCom>${i.quantity.toFixed(4)}</qCom>` +
      `<vProd>${i.value}</vProd>${taxable}${lots.join("")}${med}</prod></det>`
    );
  });
  return (
    `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${key}" versao="4.00">` +
    `<ide><mod>55</mod><serie>1</serie><nNF>${String(number)}</nNF><dhEmi>2026-12-01T09:00:00-03:00</dhEmi></ide>` +
    `<emit><CNPJ>${issuer}</CNPJ><xNome>Emitente Fictício Ltda</xNome></emit><dest><CNPJ>${recipient}</CNPJ></dest>${lines.join("")}` +
    `<total><ICMSTot><vNF>${total}</vNF></ICMSTot></total></infNFe></NFe>` +
    `<protNFe versao="4.00"><infProt><chNFe>${key}</chNFe><cStat>100</cStat></infProt></protNFe></nfeProc>`
  );
}
/** Sete itens: dois com a unidade que a nota não explica ("UN" e "SER"), um com dois lotes e um insumo. */
export const sevenItems: readonly NoteItem[] = [
  {
    name: "VACINA SINTETICA UM CX C/10",
    unit: "CX",
    quantity: 2,
    value: "300.00",
    gtin: "7891234567895",
    lots: [
      { number: "UMA-1", quantity: 1, expiresOn: "2099-06-30" },
      { number: "UMA-2", quantity: 1, expiresOn: "2099-03-31" },
    ],
  },
  {
    name: "VACINA SINTETICA DOIS FRASCO MULTIDOSE",
    unit: "FR",
    quantity: 3,
    value: "270.00",
    anvisa: "1234567890121",
    lots: [{ number: "DOIS-1", quantity: 3, expiresOn: "2099-08-31" }],
  },
  {
    name: "VACINA SINTETICA TRES",
    unit: "UN",
    quantity: 10,
    value: "900.00",
    anvisa: "1234567890122",
    lots: [{ number: "TRES-1", quantity: 10, expiresOn: "2099-09-30" }],
  },
  {
    name: "VACINA SINTETICA QUATRO SERINGA PREENCHIDA",
    unit: "SER",
    quantity: 5,
    value: "500.00",
    anvisa: "1234567890123",
    lots: [{ number: "QUATRO-1", quantity: 5, expiresOn: "2099-10-31" }],
  },
  {
    name: "VACINA SINTETICA CINCO",
    unit: "DOSE",
    quantity: 4,
    value: "240.00",
    anvisa: "1234567890124",
    lots: [{ number: "CINCO-1", quantity: 4, expiresOn: "2099-11-30" }],
  },
  { name: "SERINGA DESCARTAVEL 3ML", unit: "UN", quantity: 100, value: "45.00", gtin: "7890000000017" },
  {
    name: "VACINA SINTETICA UM CX C/10",
    unit: "CX",
    quantity: 1,
    value: "150.00",
    gtin: "7891234567895",
    lots: [{ number: "UMA-3", quantity: 1, expiresOn: "2099-12-31" }],
  },
];
