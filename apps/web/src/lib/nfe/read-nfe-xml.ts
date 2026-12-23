// Referência: M04 2.4.5, 3.5.
//
// Leitura do XML da NF-e (modelo 55) NO NAVEGADOR, para PRÉ-PREENCHER o recebimento. Nada daqui é
// confiado pela API: o formulário é conferido pela pessoa e enviado como `StockReceiptCreateRequest`
// (a API confere chave, emitente, destinatário, lotes e valores de novo).
//
// - `DOMParser` do navegador: não resolve entidades externas nem baixa nada (sem XXE). Arquivo
//   limitado a 2 MB; XML malformado vira erro legível.
// - Aceita `nfeProc` (nota autorizada, com protocolo) ou `NFe` sozinha; os elementos são lidos sem
//   depender do prefixo do namespace.
// - Grupos do item: `prod` (GTIN, descrição, unidade comercial, quantidade e valores; desde a 0.51.0
//   também o código do produto no fornecedor `cProd`, o NCM e o CFOP), `rastro` (lote, quantidade,
//   fabricação e validade — um ou mais por item) e `med` (código ANVISA).
// - (4b) Duplicatas da cobrança: `cobr/dup` (número, vencimento e valor).
// - Nenhum dado da nota vai para console, storage ou URL.
import {
  gtin14,
  MONEY_PATTERN,
  type NfeDraft,
  type NfeDraftItem,
  normalizeCnpj,
  normalizeLotNumber,
  normalizeNfeAccessKey,
  readReceiptGtin,
} from "@sl/contracts";

export const NFE_XML_MAX_BYTES = 2 * 1024 * 1024;

export class NfeXmlError extends Error {
  override readonly name = "NfeXmlError";
}

const first = (parent: Element | Document, tag: string): Element | null =>
  parent.getElementsByTagNameNS("*", tag).item(0) ?? parent.getElementsByTagName(tag).item(0);
const all = (parent: Element | Document, tag: string): Element[] => {
  const byNs = Array.from(parent.getElementsByTagNameNS("*", tag));
  return byNs.length > 0 ? byNs : Array.from(parent.getElementsByTagName(tag));
};
const text = (parent: Element | Document | null, tag: string): string | null => {
  if (!parent) return null;
  const value = first(parent, tag)?.textContent?.trim();
  return value ? value : null;
};
function child(parent: Element | null, tag: string): Element | null {
  const fields = Array.from(parent?.children ?? []).filter((e) => e.localName === tag);
  if (fields.length > 1) throw new NfeXmlError("O XML tem campos fiscais repetidos. Confira o arquivo original.");
  return fields[0] ?? null;
}
function field(parent: Element | null, tag: string) {
  const value = child(parent, tag);
  if (value?.childElementCount) throw new NfeXmlError("Campo fiscal com conteúdo inválido no XML.");
  return value?.textContent?.trim() || null;
}
/** Só componentes opcionais ausentes valem zero. Não converter texto inválido em valor monetário. */
function money(parent: Element | null, tag: string, optional = true): string {
  const value = field(parent, tag);
  if (value === null) return optional ? "0.00" : "";
  if (!MONEY_PATTERN.test(value)) throw new NfeXmlError("Valor monetário inválido no XML. Confira a nota original.");
  return value;
}

function quantity(parent: Element | null, tag: string) {
  const value = field(parent, tag);
  if (value && !/^\d{1,12}(?:\.\d{1,4})?$/.test(value))
    throw new NfeXmlError("Quantidade inválida no XML. Confira a nota original.");
  return value ?? "";
}

const taxCodes = [
  ["vICMS", "ICMS"],
  ["vPIS", "PIS"],
  ["vCOFINS", "COFINS"],
  ["vFCPST", "FCP-ST"],
  ["vIBS", "IBS"],
  ["vCBS", "CBS"],
  ["vTotTrib", "Total estimado de tributos"],
] as const;
function detailsOf(imposto: Element | null) {
  return taxCodes.flatMap(([tag, label]) => {
    const amount = text(imposto, tag);
    return amount && MONEY_PATTERN.test(amount) ? [{ label, amount }] : [];
  });
}
/** Data AAAA-MM-DD a partir de "2026-11-10" ou "2026-11-10T09:30:00-03:00". */
const dateOf = (value: string | null): string | null =>
  value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;

/**
 * (ADR-0070) O código de barras da embalagem comercial (`cEAN`) e, à parte, o da unidade tributável (`cEANTrib`). O segundo
 * só vale como o da caixa quando a unidade e a quantidade tributáveis são as comerciais. "SEM GTIN" e vazio são ausência; um
 * código que não fecha o dígito fica em `invalidGtin`, para a tela avisar.
 */
function codesOf(prod: Element | null): Pick<NfeDraftItem, "gtin" | "invalidGtin" | "taxable"> {
  const raw = (tag: string) => field(prod, tag) ?? "";
  const valid = (tag: string) => (readReceiptGtin(raw(tag)).status === "valid" ? raw(tag) : null);
  const same =
    raw("uTrib") !== "" &&
    raw("uTrib").toLocaleUpperCase("pt-BR") === raw("uCom").toLocaleUpperCase("pt-BR") &&
    Number(raw("qTrib")) === Number(raw("qCom"));
  const taxable = valid("cEANTrib");
  const gtin = valid("cEAN") ?? (same ? taxable : null);
  const taxableQuantity = raw("qTrib");
  return {
    gtin,
    ...(readReceiptGtin(raw("cEAN")).status === "invalid" ? { invalidGtin: raw("cEAN").slice(0, 30) } : {}),
    ...(taxable && gtin14(taxable) !== gtin14(gtin)
      ? {
          taxable: {
            gtin: taxable,
            unitText: raw("uTrib").slice(0, 20),
            quantity: /^\d{1,12}(?:\.\d{1,4})?$/.test(taxableQuantity) ? taxableQuantity : "",
          },
        }
      : {}),
  };
}

/** Código do produto no fornecedor (`cProd`): só o que o recebimento aceita (ASCII visível, até 60). */
function supplierCodeOf(prod: Element | null): string | null {
  const value = field(prod, "cProd")?.replace(/\s+/g, " ");
  return value && value.length <= 60 && /^[\x21-\x7E]+(?: [\x21-\x7E]+)*$/.test(value) ? value : null;
}

/** Só dígitos, e só no tamanho certo (NCM 8, CFOP 4); fora disso, nulo. */
const digitsOf = (prod: Element | null, tag: string, length: number): string | null => {
  const value = field(prod, tag)?.replace(/\D/g, "") ?? "";
  return value.length === length ? value : null;
};

/**
 * Lê o XML e devolve o rascunho da nota. Lança `NfeXmlError` (mensagem em pt-BR) quando o arquivo
 * não é uma NF-e legível; avisos de campos ausentes vão em `warnings`, sem interromper.
 */
export function readNfeXml(xml: string): NfeDraft {
  if (new Blob([xml]).size > NFE_XML_MAX_BYTES) throw new NfeXmlError("O arquivo passa de 2 MB: não parece uma NF-e.");
  // A NF-e não usa DTD nem entidades: recusar antes de ler evita a expansão de entidades (revisão final).
  if (/<!(DOCTYPE|ENTITY)/i.test(xml))
    throw new NfeXmlError("O arquivo tem declarações que uma NF-e não usa (DOCTYPE).");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    throw new NfeXmlError("O arquivo não é um XML válido.");
  }
  const infNFe = first(doc, "infNFe");
  if (!infNFe) throw new NfeXmlError("O XML não é de uma NF-e (falta o grupo infNFe).");
  const root = doc.documentElement;
  const note = root.localName === "nfeProc" ? child(root, "NFe") : root;
  if (note?.localName !== "NFe" || child(note, "infNFe") !== infNFe || all(doc, "infNFe").length !== 1)
    throw new NfeXmlError("Envie um único documento NF-e por arquivo.");
  const warnings: string[] = [];

  const idAttr = infNFe.getAttribute("Id") ?? "";
  const id = normalizeNfeAccessKey(idAttr.replace(/^NFe/i, ""));
  const protocol = child(child(root, "protNFe"), "infProt");
  const protocolKey = normalizeNfeAccessKey(field(protocol, "chNFe") ?? "");
  if (id && protocolKey && id !== protocolKey)
    throw new NfeXmlError("A chave do protocolo diverge da chave da NF-e. Confira o arquivo original.");
  const accessKey = id || protocolKey;
  if (accessKey.length !== 44) warnings.push("Chave de acesso não encontrada no XML: digite-a.");

  const ide = child(infNFe, "ide");
  const model = field(ide, "mod");
  if (model && model !== "55") warnings.push(`Modelo ${model}: o recebimento aceita só NF-e modelo 55.`);
  const emit = child(infNFe, "emit");
  const dest = child(infNFe, "dest");
  const issuerCnpj = normalizeCnpj(field(emit, "CNPJ") ?? "");
  const recipientCnpj = normalizeCnpj(field(dest, "CNPJ") ?? "");
  if (!issuerCnpj) warnings.push("CNPJ do emitente não encontrado.");
  if (!recipientCnpj) warnings.push("CNPJ do destinatário não encontrado (nota para CPF não é aceita).");
  const issuedOn = dateOf(field(ide, "dhEmi") ?? field(ide, "dEmi"));
  if (!issuedOn) warnings.push("Data de emissão não encontrada.");
  const icmsTot = child(child(infNFe, "total"), "ICMSTot");
  const total = money(icmsTot, "vNF", false);
  if (!total) warnings.push("Total da nota ausente. Informe o valor documentado.");
  const itemNumbers = new Set<number>();
  const lines = Array.from(infNFe.children).filter((e) => e.localName === "det");
  const items: NfeDraftItem[] = lines.map((det, index) => {
    const prod = child(det, "prod");
    const imposto = child(det, "imposto");
    const number = det.getAttribute("nItem") ?? String(index + 1);
    const itemNumber = Number(number);
    if (!/^\d{1,4}$/.test(number) || itemNumber < 1 || itemNumbers.has(itemNumber))
      throw new NfeXmlError("O XML tem numeração de itens inválida ou repetida.");
    itemNumbers.add(itemNumber);
    const productValue = money(prod, "vProd", false);
    if (!productValue) warnings.push(`Item ${itemNumber} sem valor de produto. Confira a nota antes de receber.`);
    const taxDetails = detailsOf(imposto);
    const lots = all(prod ?? det, "rastro").map((rastro) => ({
      lotNumber: normalizeLotNumber(field(rastro, "nLote") ?? ""),
      quantity: quantity(rastro, "qLote"),
      manufacturedOn: dateOf(field(rastro, "dFab")),
      expiresOn: dateOf(field(rastro, "dVal")) ?? "",
    }));
    if (lots.length === 0)
      warnings.push(
        `Item ${String(itemNumber)}: a nota não traz o lote (grupo rastro). Se for vacina, informe lote e validade.`,
      );
    const med = child(prod, "med");
    const unitPrice = field(prod, "vUnCom") ?? "";
    if (unitPrice && !/^\d{1,11}(?:\.\d{1,10})?$/.test(unitPrice))
      throw new NfeXmlError("Preço unitário inválido no XML. Confira a nota original.");
    return {
      itemNumber,
      ...codesOf(prod),
      supplierCode: supplierCodeOf(prod),
      ncm: digitsOf(prod, "NCM", 8),
      cfop: digitsOf(prod, "CFOP", 4),
      description: field(prod, "xProd") ?? "",
      anvisaCode: field(med, "cProdANVISA"),
      commercialUnitText: field(prod, "uCom") ?? "",
      quantity: quantity(prod, "qCom"),
      unitPrice,
      productValue,
      discount: money(prod, "vDesc"),
      freight: money(prod, "vFrete"),
      insurance: money(prod, "vSeg"),
      other: money(prod, "vOutro"),
      ipi: money(first(imposto ?? det, "IPITrib"), "vIPI"),
      icmsSt: money(first(imposto ?? det, "vICMSST")?.parentElement ?? null, "vICMSST"),
      ...(taxDetails.length ? { taxDetails } : {}),
      lots,
    };
  });
  if (items.length === 0) warnings.push("A nota não tem itens (grupo det).");

  // (4b) Duplicatas da cobrança (`cobr/dup`): viram as contas a pagar da nota, conferidas pelo Financeiro.
  const cobr = child(infNFe, "cobr");
  const installments = (cobr ? all(cobr, "dup") : []).flatMap((dup, i) => {
    const dueOn = dateOf(field(dup, "dVenc"));
    const amount = money(dup, "vDup", false);
    if (!dueOn || !amount) {
      warnings.push(`Duplicata ${String(i + 1)}: sem vencimento ou valor; confira com o Financeiro.`);
      return [];
    }
    return [{ number: field(dup, "nDup") ?? String(i + 1).padStart(3, "0"), dueOn, amount }];
  });

  return {
    accessKey,
    number: Number(field(ide, "nNF") ?? 0),
    series: Number(field(ide, "serie") ?? 0),
    issuedOn: issuedOn ?? "",
    issuerCnpj,
    issuerName: field(emit, "xNome") ?? "",
    recipientCnpj,
    total,
    items,
    installments,
    warnings,
  };
}

/** Lê um `File` escolhido pela pessoa (input type=file). */
export async function readNfeFile(file: File): Promise<NfeDraft> {
  if (file.size > NFE_XML_MAX_BYTES) throw new NfeXmlError("O arquivo passa de 2 MB: não parece uma NF-e.");
  return readNfeXml(await file.text());
}
