// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M04 2.4.5, 3.5). O Codex pode IMPORTAR, não editar.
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
  type NfeDraft,
  type NfeDraftItem,
  normalizeCnpj,
  normalizeLotNumber,
  normalizeNfeAccessKey,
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
/** Valor decimal da nota ("1234.56"); ausente = "0.00". */
const money = (parent: Element | null, tag: string): string => text(parent, tag) ?? "0.00";
/** Data AAAA-MM-DD a partir de "2026-11-10" ou "2026-11-10T09:30:00-03:00". */
const dateOf = (value: string | null): string | null =>
  value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;

/** GTIN da nota: "SEM GTIN" e vazio viram nulo; só dígitos. */
function gtinOf(prod: Element | null): string | null {
  for (const tag of ["cEAN", "cEANTrib"]) {
    const value = text(prod, tag);
    if (value && /^\d{8,14}$/.test(value)) return value;
  }
  return null;
}

/** Código do produto no fornecedor (`cProd`): só o que o recebimento aceita (ASCII visível, até 60). */
function supplierCodeOf(prod: Element | null): string | null {
  const value = text(prod, "cProd")?.replace(/\s+/g, " ");
  return value && value.length <= 60 && /^[\x21-\x7E]+(?: [\x21-\x7E]+)*$/.test(value) ? value : null;
}

/** Só dígitos, e só no tamanho certo (NCM 8, CFOP 4); fora disso, nulo. */
const digitsOf = (prod: Element | null, tag: string, length: number): string | null => {
  const value = text(prod, tag)?.replace(/\D/g, "") ?? "";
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
  const warnings: string[] = [];

  const idAttr = infNFe.getAttribute("Id") ?? "";
  const accessKey =
    normalizeNfeAccessKey(idAttr.replace(/^NFe/i, "")) || normalizeNfeAccessKey(text(doc, "chNFe") ?? "");
  if (accessKey.length !== 44) warnings.push("Chave de acesso não encontrada no XML: digite-a.");

  const ide = first(infNFe, "ide");
  const model = text(ide, "mod");
  if (model && model !== "55") warnings.push(`Modelo ${model}: o recebimento aceita só NF-e modelo 55.`);
  const emit = first(infNFe, "emit");
  const dest = first(infNFe, "dest");
  const issuerCnpj = normalizeCnpj(text(emit, "CNPJ") ?? "");
  const recipientCnpj = normalizeCnpj(text(dest, "CNPJ") ?? "");
  if (!issuerCnpj) warnings.push("CNPJ do emitente não encontrado.");
  if (!recipientCnpj) warnings.push("CNPJ do destinatário não encontrado (nota para CPF não é aceita).");
  const issuedOn = dateOf(text(ide, "dhEmi") ?? text(ide, "dEmi"));
  if (!issuedOn) warnings.push("Data de emissão não encontrada.");
  const icmsTot = first(infNFe, "ICMSTot");

  const items: NfeDraftItem[] = all(infNFe, "det").map((det, index) => {
    const prod = first(det, "prod");
    const imposto = first(det, "imposto");
    const itemNumber = Number(det.getAttribute("nItem") ?? index + 1);
    const lots = all(prod ?? det, "rastro").map((rastro) => ({
      lotNumber: normalizeLotNumber(text(rastro, "nLote") ?? ""),
      quantity: text(rastro, "qLote") ?? "0",
      manufacturedOn: dateOf(text(rastro, "dFab")),
      expiresOn: dateOf(text(rastro, "dVal")) ?? "",
    }));
    if (lots.length === 0)
      warnings.push(`Item ${String(itemNumber)}: a nota não traz o lote (grupo rastro); informe lote e validade.`);
    const med = first(prod ?? det, "med");
    return {
      itemNumber,
      gtin: gtinOf(prod),
      supplierCode: supplierCodeOf(prod),
      ncm: digitsOf(prod, "NCM", 8),
      cfop: digitsOf(prod, "CFOP", 4),
      description: text(prod, "xProd") ?? "",
      anvisaCode: text(med, "cProdANVISA"),
      commercialUnitText: text(prod, "uCom") ?? "",
      quantity: text(prod, "qCom") ?? "0",
      unitPrice: text(prod, "vUnCom") ?? "0",
      productValue: money(prod, "vProd"),
      discount: money(prod, "vDesc"),
      freight: money(prod, "vFrete"),
      insurance: money(prod, "vSeg"),
      other: money(prod, "vOutro"),
      ipi: money(first(imposto ?? det, "IPITrib"), "vIPI"),
      icmsSt: money(first(imposto ?? det, "ICMS"), "vICMSST"),
      lots,
    };
  });
  if (items.length === 0) warnings.push("A nota não tem itens (grupo det).");

  // (4b) Duplicatas da cobrança (`cobr/dup`): viram as contas a pagar da nota, conferidas pelo Financeiro.
  const cobr = first(infNFe, "cobr");
  const installments = (cobr ? all(cobr, "dup") : []).flatMap((dup, i) => {
    const dueOn = dateOf(text(dup, "dVenc"));
    const amount = text(dup, "vDup");
    if (!dueOn || !amount) {
      warnings.push(`Duplicata ${String(i + 1)}: sem vencimento ou valor; confira com o Financeiro.`);
      return [];
    }
    return [{ number: text(dup, "nDup") ?? String(i + 1).padStart(3, "0"), dueOn, amount }];
  });

  return {
    accessKey,
    number: Number(text(ide, "nNF") ?? 0),
    series: Number(text(ide, "serie") ?? 0),
    issuedOn: issuedOn ?? "",
    issuerCnpj,
    issuerName: text(emit, "xNome") ?? "",
    recipientCnpj,
    total: money(icmsTot, "vNF"),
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
