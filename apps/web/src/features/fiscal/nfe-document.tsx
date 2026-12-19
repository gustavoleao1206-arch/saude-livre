"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ResponsiveFinanceTable } from "@/features/finance/shared";
import { Notice } from "@/features/purchases/shared";
import { formatDate } from "@/lib/format";
import { saveFiscalFile } from "./data";
import { NfeSituation } from "./nfe-documents";
import { NotePayables } from "./note-payables";
import { FiscalPage, LoadState, Section, SupplyError, dateTime, formatMoney, useFiscal, useLoad } from "./shared";

export function NfeDocumentPage({ id }: { id: string }) {
  return (
    <FiscalPage title="Nota de entrada" inbound>
      <NfeDocumentLoader id={id} />
    </FiscalPage>
  );
}

function NfeDocumentLoader({ id }: { id: string }) {
  const { api } = useFiscal();
  const state = useLoad(useCallback(() => api.nfeDocument(id), [api, id]));
  return (
    <div className="space-y-6">
      <Link
        className="inline-block text-link underline focus-visible:outline-2 focus-visible:outline-ring"
        href="/fiscal/entradas"
      >
        Voltar às notas de entrada
      </Link>
      {state.data ? <NfeDocumentDetail note={state.data} /> : <LoadState state={state} />}
    </div>
  );
}

/** Número da API ("2.0000", "1.65") no formato do Brasil, sem zeros à direita. */
const decimal = (value: string) => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 10 }).format(Number(value));
/** O preço unitário da nota pode ter até dez casas. */
const unitPrice = (value: string) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 10 }).format(
    Number(value),
  );
const money = (value: string | null) => (value === null ? "—" : formatMoney(value));
const percent = (value: string | null) => (value === null ? "—" : `${decimal(value)}%`);

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

const totalLabels: [keyof NonNullable<C.NfeDocumentDetail["totals"]>, string][] = [
  ["products", "Produtos"],
  ["discount", "Desconto"],
  ["freight", "Frete"],
  ["insurance", "Seguro"],
  ["other", "Outras despesas"],
  ["icms", "ICMS"],
  ["icmsSt", "ICMS-ST"],
  ["ipi", "IPI"],
  ["pis", "PIS"],
  ["cofins", "COFINS"],
  ["ibs", "IBS"],
  ["cbs", "CBS"],
];

function NfeDocumentDetail({ note: loaded }: { note: C.NfeDocumentDetail }) {
  const { api, session, timezone } = useFiscal();
  const [note, setNote] = useState(loaded);
  // A nota recebida no estoque tem as contas do recebimento; a transferência entre unidades não gera conta.
  const canLaunch =
    note.kind === "purchase" &&
    !note.link &&
    (session.permissions.includes("finance.write") || session.networkPermissions.includes("finance.write"));
  return (
    <>
      <Section title={`Nota ${note.number}`}>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium">{C.NFE_DOCUMENT_KIND_LABELS[note.kind]}</span>
          <NfeSituation note={note} />
        </div>
        {note.blind && (
          <Notice>
            A transferência ainda está em viagem. Os itens, os valores e o XML aparecem depois da contagem no destino.
          </Notice>
        )}
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Item label="Emissão">{formatDate(note.issuedOn)}</Item>
          <Item label="Série">{note.series}</Item>
          <Item label="Total da nota">{note.total === null ? "Depois da contagem" : formatMoney(note.total)}</Item>
          <Item label="Emitente">
            {note.issuer.name}
            <span className="block text-sm text-muted-foreground">
              {C.formatCnpj(note.issuer.cnpj)}
              {note.issuerState && ` · ${note.issuerState}`}
            </span>
          </Item>
          <Item label="Destinatário">
            {note.recipient.name}
            <span className="block text-sm text-muted-foreground">{C.formatCnpj(note.recipient.cnpj)}</span>
          </Item>
          <Item label="Regime do emitente">
            {(note.issuerTaxRegime && C.NFE_TAX_REGIME_LABELS[note.issuerTaxRegime]) ?? "—"}
          </Item>
          <Item label="Natureza da operação">{note.operation}</Item>
          <Item label="Autorizada em">{note.authorizedAt ? dateTime(note.authorizedAt, timezone) : "—"}</Item>
          <Item label="Enviada por">
            {note.stored.name} · {dateTime(note.stored.at, timezone)}
          </Item>
        </dl>
        <div>
          <p className="text-sm text-muted-foreground">Chave de acesso</p>
          <p className="font-mono text-sm break-all">{note.accessKey}</p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          {!note.blind && <XmlDownload id={note.id} />}
          {note.link && (
            <Link
              className="text-sm font-medium text-link underline focus-visible:outline-2 focus-visible:outline-ring"
              href={`/estoque/${note.link.type === "receipt" ? "recebimentos" : "transferencias"}/${note.link.id}`}
            >
              {note.link.type === "receipt" ? "Abrir o recebimento" : "Abrir a transferência"} ({note.link.unitName})
            </Link>
          )}
        </div>
        <NotePayables
          payables={note.payables}
          onLaunch={canLaunch ? async () => setNote(await api.createNfePayables(note.id)) : undefined}
        />
      </Section>
      {note.totals && (
        <Section title="Totais da nota">
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            {totalLabels.map(([key, label]) => (
              <Item key={key} label={label}>
                <span className="tabular-nums">{money(note.totals![key])}</span>
              </Item>
            ))}
          </dl>
          <p className="text-sm text-muted-foreground">O traço marca o que a nota não informa.</p>
        </Section>
      )}
      {note.items.map((item) => (
        <NoteItem key={item.itemNumber} item={item} />
      ))}
    </>
  );
}

function NoteItem({ item }: { item: C.NfeDocumentItem }) {
  const costs = (
    [
      ["Desconto", item.discount],
      ["Frete", item.freight],
      ["Seguro", item.insurance],
      ["Outras despesas", item.other],
    ] as const
  ).filter(([, value]) => C.moneyToCents(value) > 0n);
  const ibsCbs = item.ibsCbs;
  const ibsCbsCode = ibsCbs && [ibsCbs.cst, ibsCbs.classCode && `classificação ${ibsCbs.classCode}`];
  const taxes: [string, C.NfeItemTax | null][] = [
    ["ICMS", item.icms],
    ["ICMS-ST", item.icmsSt === null ? null : { code: null, base: null, rate: null, amount: item.icmsSt }],
    ["IPI", item.ipi],
    ["PIS", item.pis],
    ["COFINS", item.cofins],
    ...(["IBS", "CBS"] as const).map((label): [string, C.NfeItemTax | null] => [
      label,
      ibsCbs && {
        code: ibsCbsCode?.filter(Boolean).join(" · ") || null,
        base: ibsCbs.base,
        rate: null,
        amount: label === "IBS" ? ibsCbs.ibsAmount : ibsCbs.cbsAmount,
      },
    ]),
  ];
  const informed = taxes.filter(([, tax]) => tax !== null);
  const missing = taxes.filter(([, tax]) => tax === null).map(([label]) => label);
  return (
    <Section title={`Item ${item.itemNumber}: ${item.description}`}>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
        <Item label="Quantidade">
          {decimal(item.quantity)} {item.unit}
        </Item>
        <Item label="Preço unitário">{unitPrice(item.unitPrice)}</Item>
        <Item label="Valor dos produtos">{formatMoney(item.productValue)}</Item>
        <Item label="NCM">{item.ncm ?? "—"}</Item>
        <Item label="CEST">{item.cest ?? "—"}</Item>
        <Item label="CFOP">{item.cfop ?? "—"}</Item>
        <Item label="Código no fornecedor">{item.supplierCode ?? "—"}</Item>
        <Item label="GTIN">{item.gtin ?? "—"}</Item>
        {costs.map(([label, value]) => (
          <Item key={label} label={label}>
            {formatMoney(value)}
          </Item>
        ))}
      </dl>
      {!!informed.length && (
        <ResponsiveFinanceTable
          caption={`Impostos do item ${item.itemNumber}`}
          labels={["Imposto", "Situação tributária", "Base", "Alíquota", "Valor"]}
        >
          {informed.map(([label, tax]) => (
            <tr key={label}>
              <td>{label}</td>
              <td>{tax!.code ?? "—"}</td>
              <td>{money(tax!.base)}</td>
              <td>{percent(tax!.rate)}</td>
              <td>{money(tax!.amount)}</td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      )}
      {!!missing.length && (
        <p className="text-sm text-muted-foreground">
          {informed.length ? "A nota não informa neste item" : "A nota não informa impostos neste item"}:{" "}
          {missing.join(", ")}.
        </p>
      )}
      {!!item.lots.length && (
        <ResponsiveFinanceTable
          caption={`Lotes do item ${item.itemNumber}`}
          labels={["Lote", "Quantidade", "Fabricação", "Validade"]}
        >
          {item.lots.map((lot, index) => (
            <tr key={`${lot.lotNumber}:${index}`}>
              <td>{lot.lotNumber}</td>
              <td>
                {decimal(lot.quantity)} {item.unit}
              </td>
              <td>{lot.manufacturedOn ? formatDate(lot.manufacturedOn) : "—"}</td>
              <td>{lot.expiresOn ? formatDate(lot.expiresOn) : "—"}</td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      )}
    </Section>
  );
}

function XmlDownload({ id }: { id: string }) {
  const { api } = useFiscal();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const latch = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function download() {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const file = await api.downloadNfeXml(id);
      if (live.current) saveFiscalFile(file);
    } catch (error) {
      if (live.current) setError(error);
    } finally {
      latch.current = false;
      if (live.current) setBusy(false);
    }
  }
  return (
    <div className="min-w-0 space-y-3">
      <Button type="button" variant="outline" loading={busy} disabled={busy} onClick={() => void download()}>
        {busy ? "Baixando…" : "Baixar XML"}
      </Button>
      <SupplyError error={error} />
    </div>
  );
}
