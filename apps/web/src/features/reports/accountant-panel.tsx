"use client";
import { useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NfeXmlError, readNfeFile } from "@/lib/nfe/read-nfe-xml";
import type { AccountantFormat } from "./accountant-file";
import type { AccountantLine, PurchaseNote } from "./accountant-lines";
import { createReportsData, saveReportCsv } from "./data";
import { reportErrorMessage, reportTimeZone } from "./shared";

/** Um arquivo que não deu para ler: o nome e o motivo. */
interface Refused {
  readonly name: string;
  readonly reason: string;
}
/** As notas lidas, pela chave de acesso. */
export type PurchaseNotes = ReadonlyMap<string, PurchaseNote>;
const MAX_FILES = 500;
const plural = (n: number, one: string, many: string) => `${n.toLocaleString("pt-BR")} ${n === 1 ? one : many}`;

function resultText(lines: readonly AccountantLine[]): string {
  const missing = lines.filter((line) => !line.pisCst || !line.cofinsCst).length;
  const base = `Arquivo gerado com ${plural(lines.length, "lote", "lotes")}.`;
  if (lines.length === 0) return "Arquivo gerado, sem estoque na data escolhida.";
  if (missing === 0) return `${base} Todos estão com o CST da compra.`;
  return `${base} ${plural(missing, "está", "estão")} sem o CST da compra: a última coluna da aba Estoque diz o que falta em cada um.`;
}

/**
 * A planilha do estoque para o contador (ADR-0052, etapa 0), separada por NCM e CST da compra. O CRM não guarda o CST:
 * a pessoa escolhe os XMLs das compras, que são lidos aqui no navegador e não vão para o servidor.
 */
export function AccountantPanel({
  session,
  query,
  canExport,
  notes,
  setNotes,
}: {
  session: C.SessionContext;
  query: C.ReportQuery;
  canExport: boolean;
  /** As notas ficam na página: trocar a data não obriga a escolher os XMLs de novo. */
  notes: PurchaseNotes;
  setNotes: (notes: PurchaseNotes) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const [refused, setRefused] = useState<readonly Refused[]>([]);
  const [busy, setBusy] = useState<"" | "reading" | AccountantFormat>("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function run(kind: "reading" | AccountantFormat, work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(kind);
    setNotice("");
    setError("");
    try {
      await work();
    } catch (caught) {
      setError(reportErrorMessage(caught));
    } finally {
      lock.current = false;
      setBusy("");
    }
  }

  const read = (files: readonly File[]) =>
    run("reading", async () => {
      if (files.length > MAX_FILES) {
        setError(`Escolha até ${String(MAX_FILES)} arquivos de cada vez.`);
        return;
      }
      const next = new Map(notes);
      const problems: Refused[] = [];
      for (const file of files) {
        try {
          const note = await readNfeFile(file);
          if (!C.isValidNfeAccessKey(note.accessKey)) throw new NfeXmlError("A chave de acesso da nota não confere.");
          // A mesma nota escolhida duas vezes conta uma vez.
          next.set(note.accessKey, note);
        } catch (caught) {
          problems.push({
            name: file.name,
            reason: caught instanceof NfeXmlError ? caught.message : "Não foi possível ler o arquivo.",
          });
        }
      }
      setNotes(next);
      setRefused(problems);
      if (input.current) input.current.value = "";
    });

  const download = (format: AccountantFormat) =>
    run(format, async () => {
      const [table, { accountantFile }] = await Promise.all([
        createReportsData(session).spreadsheet("stock-position", { ...query, groupBy: "lot" }),
        import("./accountant-file"),
      ]);
      const file = accountantFile(table, [...notes.values()], {
        format,
        timeZone: reportTimeZone(session),
        generatedBy: session.user.name,
      });
      saveReportCsv(file);
      setNotice(`${resultText(file.lines)} A exportação fica registrada na auditoria.`);
    });

  return (
    <section aria-labelledby="accountant-title" className="surface min-w-0 space-y-4 p-4 sm:p-5">
      <div className="space-y-1">
        <h2 id="accountant-title" className="font-semibold">
          Planilha para o contador
        </h2>
        <p className="text-sm text-muted-foreground">
          O estoque da data, separado por NCM e CST da compra, com uma simulação do crédito presumido de 9,25% (LC
          214/2025, art. 381) para o contador validar.
        </p>
      </div>
      <div className="max-w-xl space-y-2">
        <Label htmlFor="accountant-xml">XMLs das notas de compra</Label>
        <Input
          ref={input}
          id="accountant-xml"
          type="file"
          accept=".xml,text/xml,application/xml"
          multiple
          disabled={!!busy || !canExport}
          aria-describedby="accountant-xml-help"
          onChange={(event) => void read([...(event.target.files ?? [])])}
        />
        <p id="accountant-xml-help" className="text-sm text-muted-foreground">
          O CRM ainda não guarda o CST, que está nos XMLs. Escolha todos de uma vez. Eles são lidos neste computador e
          não são enviados. Sem os XMLs, a planilha sai com o CST em branco.
        </p>
      </div>
      <div aria-live="polite" className="space-y-2 text-sm">
        {busy === "reading" && <p role="status">Lendo os XMLs…</p>}
        {notes.size > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <p role="status">{plural(notes.size, "nota lida", "notas lidas")}.</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!!busy}
              onClick={() => {
                setNotes(new Map());
                setRefused([]);
                setNotice("");
              }}
            >
              Retirar os XMLs
            </Button>
          </div>
        )}
        {refused.length > 0 && (
          <div role="alert" className="rounded-lg border border-danger bg-danger-soft p-3 text-danger">
            <p>{plural(refused.length, "arquivo não foi lido:", "arquivos não foram lidos:")}</p>
            <ul className="list-disc pl-5">
              {refused.slice(0, 10).map((file, i) => (
                <li key={`${String(i)}:${file.name}`} className="break-all">
                  {file.name}: {file.reason}
                </li>
              ))}
            </ul>
            {refused.length > 10 && <p>E mais {refused.length - 10}.</p>}
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-3">
        {(["xlsx", "csv"] as const).map((format) => (
          <Button
            key={format}
            type="button"
            variant={format === "xlsx" ? "default" : "outline"}
            disabled={!canExport || !!busy}
            aria-describedby={!canExport ? "export-reason" : undefined}
            onClick={() => void download(format)}
          >
            {busy === format
              ? "Gerando o arquivo…"
              : format === "xlsx"
                ? "Baixar Excel para o contador"
                : "Baixar CSV para o contador"}
          </Button>
        ))}
      </div>
      <div aria-live="polite" aria-atomic="true" className="text-sm">
        {notice && <p role="status">{notice}</p>}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
