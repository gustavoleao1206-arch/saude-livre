/** Extrato sintético em OFX 1.x, como os bancos brasileiros exportam (tags sem fechamento, ISO-8859-1). */
export interface OfxLine {
  /** `AAAA-MM-DD`. */
  on: string;
  amount: string;
  memo: string;
  id?: string;
}
const ofxDay = (on: string) => `${on.replaceAll("-", "")}120000[-3:BRT]`;
export function ofx({
  from,
  to,
  lines,
  balance,
  bank = "001",
  branch = "1234",
  account = "12345-6",
}: {
  from: string;
  to: string;
  lines: OfxLine[];
  balance?: string;
  bank?: string;
  branch?: string;
  account?: string;
}): string {
  return [
    "OFXHEADER:100",
    "DATA:OFXSGML",
    "VERSION:102",
    "ENCODING:USASCII",
    "CHARSET:1252",
    "",
    "<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL",
    `<BANKACCTFROM><BANKID>${bank}<BRANCHID>${branch}<ACCTID>${account}<ACCTTYPE>CHECKING</BANKACCTFROM>`,
    `<BANKTRANLIST><DTSTART>${ofxDay(from)}<DTEND>${ofxDay(to)}`,
    ...lines.map(
      (l, i) =>
        `<STMTTRN><TRNTYPE>${l.amount.startsWith("-") ? "DEBIT" : "CREDIT"}<DTPOSTED>${ofxDay(l.on)}<TRNAMT>${l.amount}<FITID>${l.id ?? `${l.on}-${i}`}<MEMO>${l.memo}</STMTTRN>`,
    ),
    "</BANKTRANLIST>",
    ...(balance ? [`<LEDGERBAL><BALAMT>${balance}<DTASOF>${ofxDay(to)}</LEDGERBAL>`] : []),
    "</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>",
  ].join("\r\n");
}
/** Um arquivo com um ou mais extratos. */
export const ofxFile = (input: Parameters<typeof ofx>[0], ...more: Parameters<typeof ofx>[0][]) => {
  const statement = (text: string) => /<STMTTRNRS>[^]*<\/STMTTRNRS>/.exec(text)![0];
  const body = ofx(input).replace("</STMTTRNRS>", () => `</STMTTRNRS>${more.map((m) => statement(ofx(m))).join("")}`);
  return new File([body], "extrato.ofx", { type: "application/x-ofx" });
};
