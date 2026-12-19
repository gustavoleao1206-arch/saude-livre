"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState } from "@/components/ds/empty-state";
import { ResponsiveFinanceTable } from "@/features/finance/shared";
import { SupplyBadge, useDebounced } from "@/features/purchases/shared";
import { issueSize } from "@/features/stock/transfers/fiscal-issues";
import { problemMessage } from "@/lib/api/problem";
import { formatDate } from "@/lib/format";
import { readNfeFile } from "@/lib/nfe/read-nfe-xml";
import { Filter, FiscalPage, ListState, LoadState, formatMoney, useCursor, useFiscal, useLoad } from "./shared";

export function NfeDocumentsPage() {
  return (
    <FiscalPage title="Notas de entrada (XML)" inbound>
      <NfeDocuments />
    </FiscalPage>
  );
}

const linkClass = "font-medium text-link underline focus-visible:outline-2 focus-visible:outline-ring";
const kindOptions = { "": "Todos", ...C.NFE_DOCUMENT_KIND_LABELS };
const situationOptions = { "": "Todas", pending: "Sem movimento no estoque", linked: "Com movimento no estoque" };
/** `2026-12` → o primeiro e o último dia do mês; vazio ou incompleto → sem filtro. */
const monthRange = (month: string) => (C.FISCAL_EXPORT_MONTH_PATTERN.test(month) ? C.fiscalMonthRange(month) : {});

function NfeDocuments() {
  const { api, session } = useFiscal();
  const [tab, setTab] = useState("notes");
  const [revision, setRevision] = useState(0);
  const pending = useLoad(useCallback(() => api.nfePending(), [api]));
  const { reload } = pending;
  const refresh = useCallback(() => {
    setRevision((n) => n + 1);
    reload();
  }, [reload]);
  const canStore = (["stock.receive", "stock.transfer", "fiscal.write"] as const).some((code) =>
    session.permissions.includes(code),
  );
  const count = pending.data ? pending.data.receiptsWithoutXml.length + pending.data.transferIssues.length : 0;
  return (
    <>
      {canStore && <NfeUpload onStored={refresh} />}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Notas de entrada" className="min-h-11 max-w-full">
          <TabsTrigger value="notes">Notas</TabsTrigger>
          <TabsTrigger value="pending">
            <span className="whitespace-nowrap">
              Pendências{pending.data ? ` (${count}${pending.data.truncated ? "+" : ""})` : ""}
            </span>
          </TabsTrigger>
        </TabsList>
        <TabsContent value="notes">
          <NoteList key={revision} />
        </TabsContent>
        <TabsContent value="pending" className="space-y-6">
          {pending.data ? <PendingLists pending={pending.data} /> : <LoadState state={pending} />}
        </TabsContent>
      </Tabs>
    </>
  );
}

interface UploadResult {
  readonly id: number;
  readonly name: string;
  readonly note?: C.NfeDocumentStored;
  readonly error?: string;
}

/** Vários XML de uma vez. Cada nota entra pela unidade do CNPJ dela: a pessoa não precisa trocar a unidade ativa. */
export function NfeUpload({ onStored }: { onStored: () => void }) {
  const { api, session } = useFiscal();
  const input = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  const live = useRef(true);
  const [busy, setBusy] = useState("");
  const [results, setResults] = useState<UploadResult[]>([]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  async function unitOf(file: File): Promise<string> {
    const active = session.units.find((u) => u.id === session.activeUnitId);
    const note = await readNfeFile(file).catch(() => null);
    // Sem leitura no navegador, vai pela unidade ativa: quem confere o arquivo e diz o motivo é a API.
    const cnpjs = note ? [note.recipientCnpj, note.issuerCnpj] : [];
    if (active && cnpjs.includes(active.legalEntityCnpj)) return active.id;
    const other = cnpjs.map((cnpj) => session.units.find((u) => u.legalEntityCnpj === cnpj)).find(Boolean);
    return (other ?? active)?.id ?? session.activeUnitId;
  }

  async function send(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length || busy) return;
    const done: UploadResult[] = [];
    setResults([]);
    for (const [index, file] of files.entries()) {
      setBusy(files.length === 1 ? "Guardando a nota…" : `Guardando ${index + 1} de ${files.length} notas…`);
      const id = ++sequence.current;
      try {
        done.push({ id, name: file.name, note: await api.storeNfe(await unitOf(file), file) });
      } catch (error) {
        done.push({ id, name: file.name, error: problemMessage(error) });
      }
      if (!live.current) return;
      setResults([...done]);
    }
    setBusy("");
    if (done.some((r) => r.note?.created)) onStored();
  }

  return (
    <section aria-label="Enviar notas" className="surface min-w-0 space-y-3 p-4 sm:p-6">
      <div className="flex flex-wrap items-center gap-4">
        <Button type="button" disabled={!!busy} loading={!!busy} onClick={() => input.current?.click()}>
          Enviar XML
        </Button>
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          O arquivo autorizado da NF-e, um ou vários. Ele fica guardado cifrado.
        </p>
      </div>
      <input
        ref={input}
        type="file"
        className="hidden"
        hidden
        multiple
        accept=".xml,text/xml,application/xml"
        aria-label="Enviar XML"
        disabled={!!busy}
        onChange={(event) => void send(event)}
      />
      <p role="status" className="text-sm">
        {busy}
      </p>
      {!!results.length && (
        <ul aria-label="Resultado do envio" className="divide-y text-sm">
          {results.map((r) => (
            <li key={r.id} className="py-2 [overflow-wrap:anywhere]">
              {r.note ? (
                <>
                  <Link className={linkClass} href={`/fiscal/entradas/${r.note.id}`}>
                    Nota {r.note.number}
                  </Link>{" "}
                  de {r.note.issuerName}: {r.note.created ? "guardada." : "já estava guardada."}
                </>
              ) : (
                <span className="text-danger">
                  {r.name}: {r.error}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function NoteList() {
  const { api, session } = useFiscal();
  const [unitId, setUnitId] = useState("");
  const [kind, setKind] = useState("");
  const [situation, setSituation] = useState("");
  const [month, setMonth] = useState("");
  const [typed, setTyped] = useState("");
  const number = useDebounced(typed);
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        api.nfeDocuments({
          unitId: unitId || undefined,
          kind: kind ? C.NfeDocumentKindSchema.parse(kind) : undefined,
          situation: situation ? C.NfeDocumentSituationSchema.parse(situation) : undefined,
          number: number || undefined,
          ...monthRange(month),
          cursor,
          limit: 30,
        }),
      [api, unitId, kind, situation, number, month],
    ),
  );
  // Só o vínculo de rede vê o CNPJ das outras unidades; os demais já recebem só o deles.
  const units = session.networkPermissions.includes("fiscal.read") ? session.units : [];
  const filtered = !!(unitId || kind || situation || number || month);
  return (
    <section aria-label="Notas" className="surface min-w-0 space-y-6 p-4 sm:p-6">
      <div className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {units.length > 1 && (
          <Filter
            label="Unidade"
            value={unitId}
            onChange={setUnitId}
            options={{ "": "Todas", ...Object.fromEntries(units.map((u) => [u.id, u.name])) }}
          />
        )}
        <Filter label="Tipo" value={kind} onChange={setKind} options={kindOptions} />
        <Filter label="Situação" value={situation} onChange={setSituation} options={situationOptions} />
        <label className="grid min-w-0 gap-2 text-sm font-medium">
          Mês da emissão
          <Input className="h-11" type="month" value={month} onChange={(event) => setMonth(event.target.value)} />
        </label>
        <label className="grid min-w-0 gap-2 text-sm font-medium">
          Número da nota
          <Input
            className="h-11"
            inputMode="numeric"
            autoComplete="off"
            value={typed}
            onChange={(event) => setTyped(event.target.value.replace(/\D/g, "").slice(0, 9))}
          />
        </label>
      </div>
      {!!list.items.length && (
        <ResponsiveFinanceTable
          caption="Notas de entrada"
          labels={["Número", "Tipo", "Emissão", "Emitente", "Destinatário", "Valor", "Situação"]}
        >
          {list.items.map((note) => (
            <tr key={note.id}>
              <td>
                <Link className={linkClass} href={`/fiscal/entradas/${note.id}`}>
                  Nota {note.number}
                </Link>
              </td>
              <td>{C.NFE_DOCUMENT_KIND_LABELS[note.kind]}</td>
              <td>{formatDate(note.issuedOn)}</td>
              <td>
                <span className="block">{note.issuer.name}</span>
                <span className="block text-xs text-muted-foreground">{C.formatCnpj(note.issuer.cnpj)}</span>
              </td>
              <td>
                <span className="block">{note.recipient.name}</span>
                <span className="block text-xs text-muted-foreground">{C.formatCnpj(note.recipient.cnpj)}</span>
              </td>
              <td>{note.total === null ? "Depois da contagem" : formatMoney(note.total)}</td>
              <td>
                <NfeSituation note={note} />
              </td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      )}
      <ListState
        list={list}
        empty={
          filtered
            ? { title: "Nenhuma nota encontrada", description: "Nenhuma nota com estes filtros." }
            : { title: "Nenhuma nota guardada", description: "Envie o XML das notas que chegam aos seus CNPJs." }
        }
      />
    </section>
  );
}

export function NfeSituation({ note }: { note: C.NfeDocument }) {
  return (
    <SupplyBadge warning={note.situation === "pending"}>
      {C.NFE_DOCUMENT_SITUATION_LABELS[note.kind][note.situation]}
    </SupplyBadge>
  );
}

function PendingLists({ pending }: { pending: C.NfeDocumentPending }) {
  const { receiptsWithoutXml: receipts, transferIssues: issues } = pending;
  if (!receipts.length && !issues.length)
    return (
      <EmptyState
        title="Nenhuma pendência"
        description="Todos os recebimentos têm o XML da nota e nenhuma transferência pede ajuste."
      />
    );
  return (
    <>
      {pending.truncated && (
        <p className="text-sm text-muted-foreground">
          Aparecem até {C.NFE_PENDING_LIMIT} pendências de cada tipo, das mais recentes.
        </p>
      )}
      {!!issues.length && (
        <section aria-label="Transferências com a nota a ajustar" className="surface min-w-0 space-y-3 p-4 sm:p-6">
          <h2 className="font-semibold">Transferências com a nota a ajustar</h2>
          <ul className="divide-y text-sm">
            {issues.map(({ issue, ...t }) => (
              <li key={issue.id} className="space-y-1 py-3 [overflow-wrap:anywhere]">
                <Link className={linkClass} href={`/estoque/transferencias/${t.transferId}`}>
                  Transferência {t.transferNumber}
                </Link>
                <p>
                  {C.STOCK_TRANSFER_FISCAL_ISSUE_KIND_LABELS[issue.kind]}: {issueSize(issue)}
                </p>
                <p className="text-muted-foreground">
                  {t.fromUnitName} → {t.toUnitName}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!receipts.length && (
        <section aria-label="Recebimentos sem o XML" className="surface min-w-0 space-y-3 p-4 sm:p-6">
          <h2 className="font-semibold">Recebimentos sem o XML</h2>
          <p className="text-sm text-muted-foreground">
            Peça o arquivo ao fornecedor e envie pelo botão Enviar XML. A nota se liga ao recebimento pela chave.
          </p>
          <ul className="divide-y text-sm">
            {receipts.map((r) => (
              <li key={r.receiptId} className="space-y-1 py-3 [overflow-wrap:anywhere]">
                <Link className={linkClass} href={`/estoque/recebimentos/${r.receiptId}`}>
                  Nota {r.invoiceNumber}
                </Link>{" "}
                de {r.supplierName}
                <p className="text-muted-foreground">
                  {r.unitName} · Emissão {formatDate(r.issuedOn)}
                </p>
                <p className="font-mono text-xs break-all text-muted-foreground">{r.accessKey}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
