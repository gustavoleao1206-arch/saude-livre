import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { getSuppliesStore, supplyId } from "@/mocks/supplies/store";
export const admin = () => getMockSession("admin");
export const manager = () => getMockSession("gerente");
export const unitId = admin().activeUnitId!;
export function key(number = 1234, issuer = "11222333000181", series = 1) {
  const prefix = `272611${issuer}55${String(series).padStart(3, "0")}${String(number).padStart(9, "0")}100001234`;
  return prefix + C.nfeAccessKeyCheckDigit(prefix);
}
export function receipt(number = 1234): C.StockReceiptCreateRequestParsed {
  return C.StockReceiptCreateRequestSchema.parse({
    unitId,
    supplierId: supplyId(201),
    invoice: {
      accessKey: key(number),
      number,
      series: 1,
      issuedOn: "2026-11-13",
      issuerCnpj: "11222333000181",
      recipientCnpj: "11222333000181",
      total: "300.00",
    },
    arrivalTemperatureC: 5,
    withoutOrderReason: "Urgência sintética",
    items: [
      {
        productId: supplyId(101),
        commercialUnit: "pack",
        quantity: 2,
        costs: { product: "300.00" },
        lots: [
          { lotNumber: "TESTE-A", expiresOn: "2027-06-30", doses: 10 },
          { lotNumber: "TESTE-B", expiresOn: "2027-08-31", doses: 10 },
        ],
      },
    ],
  });
}
export function approvedOrder() {
  return getSuppliesStore(admin()).orders.find((o) => o.status === "approved")!;
}
export function xml(number = 1234) {
  return `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${key(number)}" versao="4.00"><ide><mod>55</mod><serie>1</serie><nNF>${number}</nNF><dhEmi>2026-11-13T09:00:00-03:00</dhEmi></ide><emit><CNPJ>11222333000181</CNPJ></emit><dest><CNPJ>11222333000181</CNPJ></dest><det nItem="1"><prod><cEAN>7891234567895</cEAN><xProd>Vacina sintética</xProd><uCom>CX</uCom><qCom>2.0000</qCom><vProd>300.00</vProd><rastro><nLote>TESTE-A</nLote><qLote>1.000</qLote><dVal>2027-06-30</dVal></rastro><rastro><nLote>TESTE-B</nLote><qLote>1.000</qLote><dVal>2027-08-31</dVal></rastro></prod></det><total><ICMSTot><vNF>300.00</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`;
}
