import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { nfeKeyMismatch } from "@sl/contracts";
import { NfeXmlError, readNfeXml } from "@/lib/nfe/read-nfe-xml";

/** NF-e sintética (dados fictícios), no formato do leiaute 4.00 com nfeProc. */
const nfe = (items: string, extra = "") => `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe><infNFe Id="NFe27261111444777000161550010000012341000012345" versao="4.00">
    <ide><mod>55</mod><serie>1</serie><nNF>1234</nNF><dhEmi>2026-11-10T09:30:00-03:00</dhEmi></ide>
    <emit><CNPJ>11444777000161</CNPJ><xNome>Distribuidora Fictícia Ltda</xNome></emit>
    <dest><CNPJ>11222333000181</CNPJ><xNome>Clínica Fictícia</xNome></dest>
    ${items}
    <total><ICMSTot><vNF>981.75</vNF></ICMSTot></total>
    ${extra}
  </infNFe></NFe>
  <protNFe><infProt><chNFe>27261111444777000161550010000012341000012345</chNFe></infProt></protNFe>
</nfeProc>`;

const item = (n: number, lots: string, gtin = "7891000315507") => `<det nItem="${n}">
  <prod>
    <cEAN>${gtin}</cEAN><xProd>Vacina Fictícia ${n}</xProd><uCom>CX</uCom><qCom>2.0000</qCom>
    <vUnCom>500.0000000000</vUnCom><vProd>1000.00</vProd><vDesc>50.00</vDesc><vFrete>20.50</vFrete>
    ${lots}
    <med><cProdANVISA>1234567890123</cProdANVISA></med>
  </prod>
  <imposto><ICMS><ICMS10><vICMSST>10.00</vICMSST></ICMS10></ICMS><IPI><IPITrib><vIPI>0.00</vIPI></IPITrib></IPI></imposto>
</det>`;
const rastro = (lote: string, q: string, val: string) =>
  `<rastro><nLote>${lote}</nLote><qLote>${q}</qLote><dFab>2026-01-15</dFab><dVal>${val}</dVal></rastro>`;

describe("leitura do XML da NF-e (M04 2.4.5)", () => {
  it("lê cabeçalho, emitente, destinatário, total e itens com vários lotes", () => {
    const draft = readNfeXml(
      nfe(item(1, rastro("ab 123", "1.000", "2027-06-30") + rastro("CD456", "1.000", "2027-08-31"))),
    );
    expect(draft).toMatchObject({
      accessKey: "27261111444777000161550010000012341000012345",
      number: 1234,
      series: 1,
      issuedOn: "2026-11-10",
      issuerCnpj: "11444777000161",
      issuerName: "Distribuidora Fictícia Ltda",
      recipientCnpj: "11222333000181",
      total: "981.75",
      warnings: [],
    });
    expect(draft.items[0]).toMatchObject({
      itemNumber: 1,
      gtin: "7891000315507",
      anvisaCode: "1234567890123",
      commercialUnitText: "CX",
      quantity: "2.0000",
      productValue: "1000.00",
      discount: "50.00",
      freight: "20.50",
      insurance: "0.00",
      icmsSt: "10.00",
      ipi: "0.00",
    });
    expect(draft.items[0]?.lots).toEqual([
      { lotNumber: "AB123", quantity: "1.000", manufacturedOn: "2026-01-15", expiresOn: "2027-06-30" },
      { lotNumber: "CD456", quantity: "1.000", manufacturedOn: "2026-01-15", expiresOn: "2027-08-31" },
    ]);
  });

  it("(4b) lê as duplicatas da cobrança; a sem vencimento vira aviso", () => {
    const cobr = `<cobr><fat><nFat>1234</nFat><vLiq>981.75</vLiq></fat>
      <dup><nDup>001</nDup><dVenc>2026-12-10</dVenc><vDup>490.88</vDup></dup>
      <dup><nDup>002</nDup><dVenc>2027-01-10</dVenc><vDup>490.87</vDup></dup>
      <dup><nDup>003</nDup><vDup>1.00</vDup></dup></cobr>`;
    const draft = readNfeXml(nfe(item(1, rastro("AB123", "2", "2027-12-31")), cobr));
    expect(draft.installments).toEqual([
      { number: "001", dueOn: "2026-12-10", amount: "490.88" },
      { number: "002", dueOn: "2027-01-10", amount: "490.87" },
    ]);
    expect(draft.warnings).toContain("Duplicata 3: sem vencimento ou valor; confira com o Financeiro.");
    expect(readNfeXml(nfe(item(1, rastro("AB123", "2", "2027-12-31")))).installments).toEqual([]);
  });

  it("(0.51.0) lê o código do produto no fornecedor, o NCM e o CFOP; fora do formato, nulo", () => {
    const comCodigos = item(1, rastro("AB123", "2", "2027-12-31")).replace(
      "<cEAN>",
      "<cProd> VAC  001 </cProd><NCM>30022029</NCM><CFOP>5102</CFOP><cEAN>",
    );
    expect(readNfeXml(nfe(comCodigos)).items[0]).toMatchObject({
      supplierCode: "VAC 001",
      ncm: "30022029",
      cfop: "5102",
    });
    const fora = item(1, rastro("AB123", "2", "2027-12-31")).replace(
      "<cEAN>",
      `<cProd>Vacína</cProd><NCM>3002</NCM><CFOP>51020</CFOP><cEAN>`,
    );
    expect(readNfeXml(nfe(fora)).items[0]).toMatchObject({ supplierCode: null, ncm: null, cfop: null });
    expect(readNfeXml(nfe(item(1, rastro("AB123", "2", "2027-12-31")))).items[0]).toMatchObject({
      supplierCode: null,
      ncm: null,
      cfop: null,
    });
  });

  it("(0.64.0) lê o CST do PIS e da COFINS em qualquer grupo; sem o grupo ou fora do formato, nulo", () => {
    const com = (pis: string, cofins: string) =>
      readNfeXml(nfe(item(1, rastro("AB123", "2", "2027-12-31")).replace("</imposto>", `${pis}${cofins}</imposto>`)))
        .items[0];
    expect(
      com(
        "<PIS><PISNT><CST>06</CST></PISNT></PIS>",
        "<COFINS><COFINSAliq><CST>01</CST><vBC>10.00</vBC><pCOFINS>7.60</pCOFINS><vCOFINS>0.76</vCOFINS></COFINSAliq></COFINS>",
      ),
    ).toMatchObject({ pisCst: "06", cofinsCst: "01" });
    expect(com("<PIS><PISOutr><CST>9</CST></PISOutr></PIS>", "")).toMatchObject({ pisCst: null, cofinsCst: null });
  });

  it("'SEM GTIN' vira nulo e a falta do lote vira aviso (sem interromper)", () => {
    const draft = readNfeXml(nfe(item(1, "", "SEM GTIN")));
    expect(draft.items[0]).toMatchObject({ gtin: null, lots: [] });
    expect(draft.warnings).toEqual([expect.stringContaining("Item 1: a nota não traz o lote")]);
  });

  it("recusa XML malformado, sem NF-e ou grande demais", () => {
    expect(() => readNfeXml("<nfeProc><NFe>")).toThrow(NfeXmlError);
    expect(() => readNfeXml("<outro><coisa/></outro>")).toThrow(/infNFe/);
    expect(() => readNfeXml(`<a>${"x".repeat(2 * 1024 * 1024 + 1)}</a>`)).toThrow(/2 MB/);
  });

  it("não resolve entidade externa (sem XXE)", () => {
    const xml = `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>${nfe(
      item(1, rastro("L1", "1", "2027-01-31")),
    )
      .replace('<?xml version="1.0" encoding="UTF-8"?>', "")
      .replace("<xNome>Distribuidora Fictícia Ltda</xNome>", "<xNome>&e;</xNome>")}`;
    // Recusado antes de ler: a NF-e não usa DTD nem entidades (sem XXE e sem expansão de entidades).
    expect(() => readNfeXml(xml)).toThrow(NfeXmlError);
    expect(() => readNfeXml(`<!doctype x>${nfe(item(1, rastro("L1", "1", "2027-01-31")))}`)).toThrow(/DOCTYPE/);
  });

  it("nota de outro modelo e destinatário sem CNPJ viram avisos", () => {
    const xml = nfe(item(1, rastro("L1", "1", "2027-01-31")))
      .replace("<mod>55</mod>", "<mod>65</mod>")
      .replace("<dest><CNPJ>11222333000181</CNPJ>", "<dest><CPF>00000000000</CPF>");
    const draft = readNfeXml(xml);
    expect(draft.recipientCnpj).toBe("");
    expect(draft.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining("Modelo 65"), expect.stringContaining("destinatário")]),
    );
  });

  it("a NF-e sintética do roteiro de homologação (docs/homologacao) é lida e coerente com a chave", () => {
    // O Vitest do web roda em apps/web.
    const file = resolve(process.cwd(), "../../docs/homologacao/nfe-sintetica-etapa3.xml");
    const draft = readNfeXml(readFileSync(file, "utf8"));
    expect(draft).toMatchObject({
      number: 1001,
      series: 1,
      issuedOn: "2026-11-12",
      issuerCnpj: "11444777000161",
      recipientCnpj: "11222333000181",
      total: "600.00",
      warnings: [],
    });
    expect(nfeKeyMismatch(draft.accessKey, draft)).toBeNull();
    expect(draft.items).toHaveLength(1);
    expect(draft.items[0]).toMatchObject({ gtin: "7891234567895", commercialUnitText: "CX", quantity: "4.0000" });
    expect(draft.items[0]!.lots.map((l) => [l.lotNumber, l.expiresOn])).toEqual([
      ["HOMOL01", "2099-06-30"],
      ["HOMOL02", "2099-08-31"],
    ]);
  });

  it("a segunda NF-e sintética do roteiro (temperatura de chegada) também é coerente com a chave", () => {
    const file = resolve(process.cwd(), "../../docs/homologacao/nfe-sintetica-etapa3-temperatura.xml");
    const draft = readNfeXml(readFileSync(file, "utf8"));
    expect(draft).toMatchObject({ number: 1002, issuerCnpj: "11444777000161", total: "300.00", warnings: [] });
    expect(nfeKeyMismatch(draft.accessKey, draft)).toBeNull();
    expect(draft.items[0]!.lots.map((l) => l.lotNumber)).toEqual(["HOMOL03"]);
  });

  it("(4b) a NF-e sintética com duplicatas do roteiro é coerente com a chave e as duplicatas fecham o total", () => {
    const file = resolve(process.cwd(), "../../docs/homologacao/nfe-sintetica-etapa4b-duplicatas.xml");
    const draft = readNfeXml(readFileSync(file, "utf8"));
    expect(draft).toMatchObject({ number: 1003, issuerCnpj: "11444777000161", total: "300.00", warnings: [] });
    expect(nfeKeyMismatch(draft.accessKey, draft)).toBeNull();
    expect(draft.items[0]!.lots.map((l) => l.lotNumber)).toEqual(["HOMOL04"]);
    expect(draft.installments).toEqual([
      { number: "001", dueOn: "2026-12-15", amount: "150.00" },
      { number: "002", dueOn: "2027-01-14", amount: "150.00" },
    ]);
  });
});

describe("conferência C · integridade do XML", () => {
  const sample = nfe(item(1, rastro("L1", "2", "2027-06-30")));
  it("recusa duas notas no mesmo arquivo e não mistura o protocolo de outro documento", () => {
    expect(() => readNfeXml(sample.replace("</infNFe>", "</infNFe><infNFe/>"))).toThrow(/repetidos|único documento/);
    expect(() => readNfeXml(sample.replace("<chNFe>27", "<chNFe>35"))).toThrow(/protocolo diverge/);
  });
  it("recusa itens de numeração repetida, valores não decimais e campos fiscais ambíguos", () => {
    expect(() => readNfeXml(nfe(item(1, "") + item(1, "")))).toThrow(/numeração/);
    expect(() => readNfeXml(sample.replace("1000.00</vProd>", "1e3</vProd>"))).toThrow(/monetário/);
    expect(() => readNfeXml(sample.replace("2.0000</qCom>", "2e0</qCom>"))).toThrow(/Quantidade/);
    expect(() => readNfeXml(sample.replace("<vNF>", "<vNF>100.00</vNF><vNF>"))).toThrow(/repetidos/);
  });
  it("recusa lote, validade e unidade ambíguos, além de preço unitário não decimal", () => {
    expect(() => readNfeXml(sample.replace("<nLote>", "<nLote>L2</nLote><nLote>"))).toThrow(/repetidos/);
    expect(() => readNfeXml(sample.replace("<dVal>", "<dVal>2028-01-01</dVal><dVal>"))).toThrow(/repetidos/);
    expect(() => readNfeXml(sample.replace("<uCom>", "<uCom>FR</uCom><uCom>"))).toThrow(/repetidos/);
    expect(() => readNfeXml(sample.replace("500.0000000000", "5e2"))).toThrow(/Preço unitário/);
  });
  it("não converte valor ausente em custo zero", () => {
    const missing = readNfeXml(sample.replace("<vProd>1000.00</vProd>", "").replace("<vNF>981.75</vNF>", ""));
    expect(missing.total).toBe("");
    expect(missing.items[0]!.productValue).toBe("");
    expect(missing.warnings.join(" ")).toMatch(/sem valor de produto/);
  });
  it("separa destaques tributários das parcelas que compõem o custo vigente", () => {
    const draft = readNfeXml(
      sample.replace("</imposto>", "<PIS><vPIS>18.23</vPIS></PIS><COFINS><vCOFINS>27.29</vCOFINS></COFINS></imposto>"),
    );
    expect(draft.items[0]).toMatchObject({
      icmsSt: "10.00",
      taxDetails: [
        { label: "PIS", amount: "18.23" },
        { label: "COFINS", amount: "27.29" },
      ],
    });
  });
});
