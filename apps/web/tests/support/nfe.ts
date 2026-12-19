import * as C from "@sl/contracts";

/** NF-e SINTÉTICA no leiaute 4.00 (ADR-0054). Nenhum CNPJ, nome ou produto é real. */
export const SUPPLIER = "44333222000100";

export interface FakeNfe {
  readonly number: number;
  readonly recipient: string;
  readonly issuer?: string;
  readonly issuedOn?: string;
  readonly accessKey?: string;
  readonly authorized?: boolean;
  /** CRT do emitente; padrão 3 (regime normal). */
  readonly taxRegime?: string;
  readonly description?: string;
  readonly ncm?: string;
  /** Conteúdo de `<imposto>`. */
  readonly taxes?: string;
  /** Duplicatas (`cobr/dup`). */
  readonly installments?: readonly { readonly dueOn: string; readonly amount: string }[];
}

/** Um item tributado só pela CBS e pelo IBS, com estes valores destacados. */
export const creditTaxes = (cbs: string, ibs: string): string =>
  "<ICMS><ICMS40><CST>40</CST></ICMS40></ICMS><IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib>" +
  `<gIBSCBS><vBC>100.00</vBC><vIBS>${ibs}</vIBS><gCBS><vCBS>${cbs}</vCBS></gCBS></gIBSCBS></IBSCBS>`;

export function nfe({
  number,
  recipient,
  issuer = SUPPLIER,
  issuedOn = "2026-12-01",
  accessKey,
  authorized = true,
  taxRegime = "3",
  description = "Vacina sintética",
  ncm = "30024120",
  taxes = "<ICMS><ICMS40><CST>40</CST></ICMS40></ICMS>",
  installments = [],
}: FakeNfe): string {
  const prefix = `272612${issuer}55001${String(number).padStart(9, "0")}112345678`;
  const key = accessKey ?? prefix + C.nfeAccessKeyCheckDigit(prefix);
  const protocol = `<protNFe versao="4.00"><infProt><chNFe>${key}</chNFe><cStat>100</cStat></infProt></protNFe>`;
  const duplicates = installments.map(
    ({ dueOn, amount }, index) =>
      `<dup><nDup>${String(index + 1).padStart(3, "0")}</nDup><dVenc>${dueOn}</dVenc><vDup>${amount}</vDup></dup>`,
  );
  const billing = duplicates.length ? `<cobr>${duplicates.join("")}</cobr>` : "";
  return (
    `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe>` +
    `<infNFe Id="NFe${key}" versao="4.00"><ide><natOp>Venda</natOp><mod>55</mod><serie>1</serie><nNF>${number}</nNF>` +
    `<dhEmi>${issuedOn}T09:00:00-03:00</dhEmi></ide><emit><CNPJ>${issuer}</CNPJ><xNome>Emitente Fictício Ltda</xNome>` +
    `<CRT>${taxRegime}</CRT></emit><dest><CNPJ>${recipient}</CNPJ></dest><det nItem="1"><prod><cProd>P-1</cProd>` +
    `<cEAN>SEM GTIN</cEAN><xProd>${description}</xProd><NCM>${ncm}</NCM><CFOP>5102</CFOP><uCom>CX</uCom>` +
    `<qCom>1.0000</qCom><vUnCom>100.0000000000</vUnCom><vProd>100.00</vProd><rastro><nLote>LOTE-1</nLote>` +
    `<qLote>1.000</qLote><dFab>2026-01-10</dFab><dVal>2099-01-31</dVal></rastro></prod><imposto>${taxes}</imposto></det>` +
    `<total><ICMSTot><vProd>100.00</vProd><vNF>100.00</vNF></ICMSTot></total>${billing}</infNFe></NFe>` +
    `${authorized ? protocol : ""}</nfeProc>`
  );
}

export function nfeFile(input: FakeNfe): File {
  const content = nfe(input);
  const file = new File([content], `nota-${input.number}.xml`, { type: "text/xml" });
  // O jsdom não tem `File.text`.
  Object.defineProperty(file, "text", { value: async () => content });
  return file;
}
