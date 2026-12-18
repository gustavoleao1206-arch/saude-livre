// Referência: ADR-0052 (etapa 0); LC 214/2025, art. 381.
//
// A planilha do estoque para o contador: cada lote do relatório "Estoque em uma data" com o NCM e o CST do PIS e da
// COFINS da compra. O CRM não guarda o CST: ele vem dos XMLs das notas de compra, lidos no navegador. Aqui só se casa o
// lote com o item da nota e se soma por NCM e CST. Nada é adivinhado: sem o XML certo, o CST fica em branco.
import * as C from "@sl/contracts";

export type PurchaseNote = C.NfeDraft;

/** As situações do PIS e da COFINS (tabelas 4.3.3 e 4.3.4 do SPED), na palavra curta. */
const CST_LABELS: Record<string, string> = {
  "01": "Tributável, alíquota básica",
  "02": "Tributável, alíquota diferenciada",
  "03": "Tributável, alíquota por unidade",
  "04": "Monofásica, revenda a alíquota zero",
  "05": "Substituição tributária",
  "06": "Alíquota zero",
  "07": "Isenta",
  "08": "Sem incidência",
  "09": "Suspensão",
  "49": "Outras operações de saída",
  "99": "Outras operações",
};
/** `06 · Alíquota zero`: com a palavra, o Excel não troca `06` por `6`. */
export const cstLabel = (cst: string): string => `${cst} · ${CST_LABELS[cst] ?? "Conferir na tabela do SPED"}`;

export const NOT_INFORMED = "Não informado";

/** De onde veio o CST da linha, ou o que falta. */
export type CstSource = "key" | "lot" | "lot_missing_in_note" | "note_missing" | "lot_not_found" | "no_lot" | "no_xml";
export const CST_SOURCE_LABELS: Record<CstSource, string> = {
  key: "XML da nota, pela chave",
  lot: "XML da nota, pelo número do lote",
  lot_missing_in_note: "O XML da nota não traz este lote",
  note_missing: "Falta o XML desta nota",
  lot_not_found: "Lote não encontrado nos XMLs",
  no_lot: "Cadastro sem número de lote",
  no_xml: "Nenhum XML escolhido",
};

export interface AccountantLine {
  readonly unit: string;
  readonly cnpj: string;
  readonly vaccine: string;
  readonly product: string | null;
  readonly manufacturer: string | null;
  readonly lot: string | null;
  readonly expiresOn: string | null;
  readonly origin: string;
  readonly onHand: number;
  readonly unitCost: string | null;
  readonly cost: string;
  readonly ncm: string | null;
  readonly pisCst: string | null;
  readonly cofinsCst: string | null;
  readonly source: CstSource;
  readonly supplier: string | null;
  readonly invoices: string | null;
  readonly issuedOn: string | null;
  readonly invoiceKeys: string | null;
}

interface Found {
  readonly note: PurchaseNote;
  readonly items: readonly C.NfeDraftItem[];
}

const tax = (item: C.NfeDraftItem) => `${item.ncm ?? ""}|${item.pisCst ?? ""}|${item.cofinsCst ?? ""}`;
const withLot = (note: PurchaseNote, lot: string, expiresOn: string | null) =>
  note.items.filter((item) =>
    item.lots.some(
      (entry) => entry.lotNumber === lot && (!expiresOn || !entry.expiresOn || entry.expiresOn === expiresOn),
    ),
  );
const join = (values: readonly (string | null | undefined)[], separator = " / ") => {
  const unique = [...new Set(values.filter((value): value is string => !!value))].sort();
  return unique.length > 0 ? unique.join(separator) : null;
};

/** As notas da linha e os itens dela: pela chave, quando o recebimento a guardou; senão, pelo número do lote. */
function find(
  row: { lot: string | null; expiresOn: string | null; cnpj: string; keys: readonly string[] },
  notes: readonly PurchaseNote[],
  date: string,
): { source: CstSource; found: readonly Found[] } {
  if (notes.length === 0) return { source: "no_xml", found: [] };
  const lot = row.lot ? C.normalizeLotNumber(row.lot) : null;
  if (row.keys.length > 0) {
    const own = notes.filter((note) => row.keys.includes(note.accessKey));
    if (own.length === 0) return { source: "note_missing", found: [] };
    const found = own.flatMap((note): Found[] => {
      const items = lot ? withLot(note, lot, row.expiresOn) : [];
      if (items.length > 0) return [{ note, items }];
      // Nota sem o lote escrito: só vale se todos os itens têm a mesma classificação.
      return note.items.length > 0 && new Set(note.items.map(tax)).size === 1 ? [{ note, items: note.items }] : [];
    });
    return { source: found.length > 0 ? "key" : "lot_missing_in_note", found };
  }
  if (!lot) return { source: "no_lot", found: [] };
  // Uma nota emitida depois da data não pode ter trazido a dose.
  const found = notes
    .filter((note) => !note.issuedOn || note.issuedOn <= date)
    .map((note) => ({ note, items: withLot(note, lot, row.expiresOn) }))
    .filter((entry) => entry.items.length > 0);
  // O mesmo lote pode ter chegado a mais de um CNPJ da rede: a nota do CNPJ da linha vem primeiro.
  const own = found.filter((entry) => entry.note.recipientCnpj === row.cnpj);
  const chosen = own.length > 0 ? own : found;
  return { source: chosen.length > 0 ? "lot" : "lot_not_found", found: chosen };
}

/** As linhas da planilha, em ordem de NCM e CST. `table` é o relatório `stock-position` por lote. */
export function accountantLines(table: C.ReportTable, notes: readonly PurchaseNote[]): AccountantLine[] {
  const date = table.query.to!;
  const text = (value: C.ReportCell | undefined) => (value === null || value === undefined ? null : String(value));
  const lines = table.rows.map(({ values }): AccountantLine => {
    const lot = text(values.lot);
    const expiresOn = text(values.expiresOn);
    const invoiceKeys = text(values.invoiceKeys);
    const { source, found } = find(
      {
        lot,
        expiresOn,
        cnpj: C.normalizeCnpj(text(values.cnpj) ?? ""),
        keys: invoiceKeys?.split(";").map(C.normalizeNfeAccessKey) ?? [],
      },
      notes,
      date,
    );
    const items = found.flatMap((entry) => entry.items);
    const cst = (pick: (item: C.NfeDraftItem) => string | null | undefined) =>
      join(
        items.map((item) => {
          const value = pick(item);
          return value ? cstLabel(value) : null;
        }),
      );
    return {
      unit: text(values.unit) ?? "",
      cnpj: text(values.cnpj) ?? "",
      vaccine: text(values.vaccine) ?? "",
      product: text(values.product),
      manufacturer: text(values.manufacturer),
      lot,
      expiresOn,
      origin: text(values.origin) ?? "",
      onHand: Number(values.onHand ?? 0),
      unitCost: text(values.unitCost),
      cost: text(values.cost) ?? "0.00",
      ncm: join([
        ...(text(values.ncm)?.split("; ") ?? []),
        ...items.map((item) => (item.ncm ? C.formatNcm(item.ncm) : null)),
      ]),
      pisCst: cst((item) => item.pisCst),
      cofinsCst: cst((item) => item.cofinsCst),
      source,
      // Sem a nota no CRM (saldo inicial), os dados dela vêm do XML.
      supplier:
        text(values.supplier) ??
        join(
          found.map(({ note }) => note.issuerName),
          "; ",
        ),
      invoices:
        text(values.invoices) ??
        join(
          found.map(({ note }) => `${String(note.number)}/${String(note.series)}`),
          "; ",
        ),
      issuedOn: join(
        found.map(({ note }) => (note.issuedOn ? C.reportDateLabel(note.issuedOn) : null)),
        "; ",
      ),
      invoiceKeys:
        invoiceKeys ??
        join(
          found.map(({ note }) => C.formatAccessKey(note.accessKey)),
          "; ",
        ),
    };
  });
  // O que não tem NCM ou CST vai para o fim.
  const last = "\uffff";
  return lines.sort(
    (a, b) =>
      (a.ncm ?? last).localeCompare(b.ncm ?? last) ||
      (a.pisCst ?? last).localeCompare(b.pisCst ?? last) ||
      (a.cofinsCst ?? last).localeCompare(b.cofinsCst ?? last) ||
      a.cnpj.localeCompare(b.cnpj) ||
      a.vaccine.localeCompare(b.vaccine, "pt-BR") ||
      (a.lot ?? last).localeCompare(b.lot ?? last),
  );
}

export interface AccountantGroup {
  readonly cnpj: string;
  readonly ncm: string;
  readonly pisCst: string;
  readonly cofinsCst: string;
  readonly lots: number;
  readonly onHand: number;
  readonly cents: number;
  /** 9,25% do valor, em centavos; zero quando a lei exclui a compra; nulo quando falta o CST ou ele pede conferência. */
  readonly simulatedCents: number | null;
  readonly check: string;
}

export const PRESUMED_CREDIT_PERCENT = "9,25%";
export const centsOf = (money: string): number => Math.round(Number(money) * 100);

/**
 * O que conferir no art. 381 pela situação da compra. Não decide o direito: separa o que a lei exclui pelo texto (§ 1º,
 * II) do que depende do contador.
 */
function checkOf(pis: string | null, cofins: string | null): { simulate: boolean | null; check: string } {
  if (!pis || !cofins) return { simulate: null, check: "Falta o CST da compra" };
  if (pis !== cofins || pis.includes(" / ")) return { simulate: null, check: "Mais de um CST: conferir nas notas" };
  switch (pis.slice(0, 2)) {
    case "01":
    case "03":
      return { simulate: true, check: "Conferir o inciso I: só se a compra não deu crédito de PIS/COFINS" };
    case "02":
      return { simulate: true, check: "Conferir se é monofásica (inciso II) ou se a compra já deu crédito" };
    case "04":
      return { simulate: true, check: "Conferir o inciso II (monofásica) e o § 1º, II (alíquota zero na revenda)" };
    case "05":
      return { simulate: true, check: "Conferir o inciso II (substituição tributária)" };
    case "06":
      return { simulate: false, check: "Fora: compra com alíquota zero (§ 1º, II)" };
    case "07":
      return { simulate: false, check: "Fora: compra isenta (§ 1º, II)" };
    case "08":
      return { simulate: false, check: "Fora: compra sem incidência (§ 1º, II)" };
    case "09":
      return { simulate: false, check: "Fora: compra com suspensão (§ 1º, II)" };
    default:
      return { simulate: null, check: "Conferir a operação na nota" };
  }
}

/** A soma por CNPJ, NCM e CST, na ordem das linhas. */
export function accountantGroups(lines: readonly AccountantLine[]): AccountantGroup[] {
  const groups = new Map<string, AccountantLine[]>();
  for (const line of lines) {
    const key = JSON.stringify([line.cnpj, line.ncm, line.pisCst, line.cofinsCst]);
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  return [...groups.values()]
    .map((members): AccountantGroup => {
      const { cnpj, ncm, pisCst, cofinsCst } = members[0]!;
      const cents = members.reduce((sum, line) => sum + centsOf(line.cost), 0);
      const { simulate, check } = checkOf(pisCst, cofinsCst);
      return {
        cnpj,
        ncm: ncm ?? NOT_INFORMED,
        pisCst: pisCst ?? NOT_INFORMED,
        cofinsCst: cofinsCst ?? NOT_INFORMED,
        lots: members.length,
        onHand: members.reduce((sum, line) => sum + line.onHand, 0),
        cents,
        simulatedCents: simulate === null ? null : simulate ? Math.round((cents * 925) / 10_000) : 0,
        check,
      };
    })
    .sort((a, b) => a.cnpj.localeCompare(b.cnpj));
}
