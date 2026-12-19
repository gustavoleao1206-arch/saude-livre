import * as C from "@sl/contracts";
import type { FiscalFile, NfeDocumentsData } from "@/features/fiscal/data";
import { clone, fail, find, id, now, page, parse, stamp } from "@/mocks/commerce/store";
import { getStockState } from "@/mocks/supplies/stock-state";
import { getNfeStore, type NfeMockNote } from "./nfe-store";
import { issueNotePayables, notePayables } from "./payables";

/*
 * Notas de entrada em XML (ADR-0054) na API fictícia, com as recusas da API: só NF-e autorizada, destinada a um CNPJ da
 * rede e enviada pela unidade do emitente ou do destinatário. Todos os CNPJs e nomes são fictícios.
 */

const tag = (xml: string, name: string): string | null =>
  new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1]?.trim() || null;
const section = (xml: string, name: string): string =>
  new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml)?.[1] ?? "";
const money = (value: string | null) => (value === null ? null : Number(value).toFixed(2));

function tax(xml: string, group: string, rate: string, amount: string): C.NfeItemTax | null {
  const content = section(xml, group);
  if (!content) return null;
  return {
    code: tag(content, "CST") ?? tag(content, "CSOSN"),
    base: money(tag(content, "vBC")),
    rate: tag(content, rate),
    amount: money(tag(content, amount)),
  };
}

function itemOf(number: number, xml: string): C.NfeDocumentItem {
  const product = section(xml, "prod");
  const gtin = tag(product, "cEAN");
  const ibsCbs = section(xml, "IBSCBS");
  return {
    itemNumber: number,
    supplierCode: tag(product, "cProd"),
    gtin: gtin && /^\d+$/.test(gtin) ? gtin : null,
    description: tag(product, "xProd") ?? "",
    anvisaCode: tag(product, "cProdANVISA"),
    ncm: tag(product, "NCM"),
    cest: tag(product, "CEST"),
    cfop: tag(product, "CFOP"),
    unit: tag(product, "uCom") ?? "",
    quantity: Number(tag(product, "qCom") ?? 0).toFixed(4),
    unitPrice: tag(product, "vUnCom") ?? "0",
    productValue: money(tag(product, "vProd")) ?? "0.00",
    discount: money(tag(product, "vDesc")) ?? "0.00",
    freight: money(tag(product, "vFrete")) ?? "0.00",
    insurance: money(tag(product, "vSeg")) ?? "0.00",
    other: money(tag(product, "vOutro")) ?? "0.00",
    icmsSt: money(tag(section(xml, "ICMS"), "vICMSST")),
    icms: tax(xml, "ICMS", "pICMS", "vICMS"),
    ipi: tax(xml, "IPI", "pIPI", "vIPI"),
    pis: tax(xml, "PIS", "pPIS", "vPIS"),
    cofins: tax(xml, "COFINS", "pCOFINS", "vCOFINS"),
    ibsCbs: ibsCbs
      ? {
          cst: tag(ibsCbs, "CST"),
          classCode: tag(ibsCbs, "cClassTrib"),
          base: money(tag(ibsCbs, "vBC")),
          ibsAmount: money(tag(ibsCbs, "vIBS")),
          cbsAmount: money(tag(ibsCbs, "vCBS")),
        }
      : null,
    lots: [...product.matchAll(/<rastro>([\s\S]*?)<\/rastro>/g)].map(([, lot]) => ({
      lotNumber: tag(lot!, "nLote") ?? "",
      quantity: Number(tag(lot!, "qLote") ?? 0).toFixed(4),
      manufacturedOn: tag(lot!, "dFab"),
      expiresOn: tag(lot!, "dVal"),
    })),
  };
}

const UPLOAD: readonly C.PermissionCode[] = ["stock.receive", "stock.transfer", "fiscal.write"];

/** `POST /fiscal/nfe-documents`, usada pela fachada do Fiscal e pela do estoque. */
export async function storeNfeMock(
  session: C.SessionContext,
  unitId: string,
  file: File,
): Promise<C.NfeDocumentStored> {
  const unit = session.units.find((u) => u.id === unitId);
  const granted = unitId === session.activeUnitId ? session.permissions : session.networkPermissions;
  if (!unit || !UPLOAD.some((code) => granted.includes(code))) return fail("validation_failed", "unitId");
  const xml = await file.text();
  const key = C.normalizeNfeAccessKey(/<infNFe[^>]*\sId="NFe([^"]+)"/.exec(xml)?.[1] ?? "");
  const issuer = section(xml, "emit");
  const recipient = section(xml, "dest");
  const issued = tag(xml, "dhEmi")?.slice(0, 10);
  const items = [...xml.matchAll(/<det nItem="(\d+)">([\s\S]*?)<\/det>/g)].map(([, n, det]) => itemOf(Number(n), det!));
  if (!C.isValidNfeAccessKey(key) || !issued || !items.length) return fail("fiscal.nfe_file_invalid");
  if (tag(section(xml, "infProt"), "cStat") !== "100") return fail("fiscal.nfe_not_authorized");
  const own = (cnpj: string | null) => session.units.find((u) => u.legalEntityCnpj === cnpj);
  const from = own(tag(issuer, "CNPJ"));
  const to = own(tag(recipient, "CNPJ"));
  if (!to || ![from?.legalEntityId, to.legalEntityId].includes(unit.legalEntityId))
    return fail("fiscal.nfe_other_recipient");
  const store = getNfeStore(session);
  const existing = store.notes.find((n) => n.note.accessKey === key);
  if (existing && existing.xml !== xml) return fail("fiscal.nfe_key_conflict");
  const totals = section(xml, "ICMSTot");
  const total = money(tag(totals, "vNF")) ?? "0.00";
  const note =
    existing?.note ??
    parse(C.NfeDocumentDetailSchema, {
      id: id(),
      kind: from ? "transfer" : "purchase",
      situation: "pending",
      accessKey: key,
      number: Number(tag(xml, "nNF")),
      series: Number(tag(xml, "serie")),
      issuedOn: issued,
      operation: tag(xml, "natOp") ?? "Venda de mercadoria",
      issuer: { cnpj: tag(issuer, "CNPJ"), name: tag(issuer, "xNome") ?? "Emitente fictício" },
      recipient: { legalEntityId: to.legalEntityId, cnpj: to.legalEntityCnpj, name: to.legalEntityName },
      blind: false,
      total,
      itemCount: items.length,
      link: null,
      stored: stamp(session),
      issuerState: tag(issuer, "UF"),
      issuerStateRegistration: tag(issuer, "IE"),
      issuerTaxRegime: tag(issuer, "CRT"),
      authorizedAt: now(),
      totals: {
        products: money(tag(totals, "vProd")) ?? total,
        discount: money(tag(totals, "vDesc")),
        freight: money(tag(totals, "vFrete")),
        insurance: money(tag(totals, "vSeg")),
        other: money(tag(totals, "vOutro")),
        icms: money(tag(totals, "vICMS")),
        icmsSt: money(tag(totals, "vST")),
        ipi: money(tag(totals, "vIPI")),
        pis: money(tag(totals, "vPIS")),
        cofins: money(tag(totals, "vCOFINS")),
        ibs: money(tag(section(xml, "IBSCBSTot"), "vIBS")),
        cbs: money(tag(section(xml, "IBSCBSTot"), "vCBS")),
      },
      items,
      payables: null,
    });
  if (!existing) store.notes.push({ note, xml, unitId });
  return parse(C.NfeDocumentStoredSchema, {
    ...note,
    issuerCnpj: note.issuer.cnpj,
    issuerName: note.issuer.name,
    created: !existing,
  });
}

export function createNfeDocumentsMock(session: C.SessionContext): NfeDocumentsData {
  const allow = () => {
    if (!session.permissions.includes("fiscal.read")) fail("access.forbidden");
  };
  /** Os CNPJs que a pessoa acompanha: o da unidade ativa ou, com o papel da rede, todos. */
  const readable = () =>
    (session.networkPermissions.includes("fiscal.read")
      ? session.units
      : session.units.filter((u) => u.id === session.activeUnitId)
    ).map((u) => u.legalEntityId);
  const receipts = () => getStockState(session).receipts.filter((r) => !r.reversed);
  const view = ({ note, transfer }: NfeMockNote): C.NfeDocumentDetail => {
    const receipt = receipts().find((r) => r.invoice.accessKey === note.accessKey);
    const blind = transfer?.blind ?? false;
    return {
      ...clone(note),
      situation: receipt || transfer ? "linked" : "pending",
      link: receipt
        ? { type: "receipt", id: receipt.id, unitName: receipt.unitName }
        : transfer
          ? { type: "transfer", id: transfer.id, unitName: transfer.unitName }
          : null,
      payables: notePayables(session, { kind: "goods", id: note.id }),
      ...(blind ? { blind, total: null, itemCount: null, totals: null, items: [] } : {}),
    };
  };
  const visible = () => {
    const entities = readable();
    return getNfeStore(session)
      .notes.map(view)
      .filter((n) => entities.includes(n.recipient.legalEntityId));
  };
  const one = (noteId: string) => {
    allow();
    return find(visible(), noteId);
  };
  return {
    nfeDocuments: async (query) => {
      allow();
      const q = parse(C.NfeDocumentListQuerySchema, query);
      const unit = q.unitId
        ? (session.units.find((u) => u.id === q.unitId) ?? fail("validation_failed", "unitId"))
        : null;
      const rows = visible()
        .filter(
          (n) =>
            (!unit || n.recipient.legalEntityId === unit.legalEntityId) &&
            (!q.kind || n.kind === q.kind) &&
            (!q.situation || n.situation === q.situation) &&
            (!q.number || n.number === Number(q.number)) &&
            (!q.from || n.issuedOn >= q.from) &&
            (!q.to || n.issuedOn <= q.to),
        )
        .sort((a, b) => b.issuedOn.localeCompare(a.issuedOn) || b.id.localeCompare(a.id));
      return parse(C.NfeDocumentPageSchema, page(rows, q));
    },
    nfePending: async (query = {}) => {
      allow();
      const q = parse(C.NfeDocumentPendingQuerySchema, query);
      const { notes, transferIssues } = getNfeStore(session);
      const entities = readable();
      return parse(C.NfeDocumentPendingSchema, {
        receiptsWithoutXml: receipts()
          .filter(
            (r) =>
              (!q.unitId || r.unitId === q.unitId) &&
              entities.includes(session.units.find((u) => u.id === r.unitId)?.legalEntityId ?? "") &&
              !notes.some((n) => n.note.accessKey === r.invoice.accessKey),
          )
          .map((r) => ({
            receiptId: r.id,
            unitName: r.unitName,
            supplierName: r.supplier.name,
            invoiceNumber: r.invoice.number,
            accessKey: r.invoice.accessKey,
            issuedOn: r.invoice.issuedOn,
            receivedAt: r.received.at,
          })),
        transferIssues: clone(transferIssues),
        truncated: false,
      });
    },
    nfeDocument: async (noteId) => parse(C.NfeDocumentDetailSchema, one(noteId)),
    createNfePayables: async (noteId) => {
      const note = one(noteId);
      const { xml, unitId } = getNfeStore(session).notes.find((n) => n.note.id === noteId)!;
      const granted = unitId === session.activeUnitId ? session.permissions : session.networkPermissions;
      if (!granted.includes("finance.write")) fail("access.forbidden");
      if (note.kind !== "purchase" || note.link || note.total === null) fail("fiscal.note_not_payable");
      const installments = [...xml.matchAll(/<dup>([\s\S]*?)<\/dup>/g)].map(([, dup]) => ({
        amount: money(tag(dup!, "vDup")) ?? "0.00",
        dueOn: tag(dup!, "dVenc"),
        documentNumber: `${note.number}/${tag(dup!, "nDup") ?? ""}`,
      }));
      issueNotePayables(
        session,
        { kind: "goods", id: note.id },
        {
          unitId,
          issuer: note.issuer,
          description: `Nota fiscal nº ${note.number} (série ${note.series})`,
          issuedOn: note.issuedOn,
          payables: installments.length
            ? installments
            : [{ amount: note.total!, dueOn: null, documentNumber: String(note.number) }],
        },
      );
      return parse(C.NfeDocumentDetailSchema, one(noteId));
    },
    storeNfe: (unitId, file) => storeNfeMock(session, unitId, file),
    downloadNfeXml: async (noteId): Promise<FiscalFile> => {
      const note = one(noteId);
      if (note.blind) fail("fiscal.nfe_blind");
      const { xml } = getNfeStore(session).notes.find((n) => n.note.id === noteId)!;
      return { fileName: `NFe-${note.accessKey}.xml`, blob: new Blob([xml], { type: C.NFE_DOCUMENT_FILE_TYPE }) };
    },
  };
}
