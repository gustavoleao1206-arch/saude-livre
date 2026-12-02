import { DATA_IMPORT_KIND_LABELS, dataImportReasonLabel, type DataImport, type DataImportCounts } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { saveIssuesCsv } from "@/features/admin/imports-data";

export const number = (value: number) => new Intl.NumberFormat("pt-BR").format(value);

function Counts({ entries }: { entries: [string, number][] }) {
  return (
    <dl className="space-y-2">
      {entries.map(([label, value]) => (
        <div key={label} className="flex items-start justify-between gap-4">
          <dt className="min-w-0 break-words">{label}</dt>
          <dd className="shrink-0 font-semibold tabular-nums">{number(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function Reasons({
  title,
  values,
  errors = false,
}: {
  title: string;
  values: Record<string, number>;
  errors?: boolean;
}) {
  const entries = Object.entries(values).filter(([, count]) => count > 0);
  return (
    <div className="space-y-2 border-t pt-3">
      <h4 className="font-medium">{title}</h4>
      {entries.length ? (
        <Counts
          entries={entries.map(([code, count]) => [dataImportReasonLabel(errors ? `erro:${code}` : code), count])}
        />
      ) : (
        <p className="text-muted-foreground">Nenhum.</p>
      )}
    </div>
  );
}

export function ImportCounts({ counts, preview }: { counts: DataImportCounts; preview: boolean }) {
  return (
    <section
      aria-label={`${preview ? "Contagens da prévia" : "Contagens do cadastro"}: ${DATA_IMPORT_KIND_LABELS[counts.kind]}`}
      className="space-y-3 rounded-lg border bg-muted/30 p-4"
    >
      <h3 className="font-semibold">{preview ? "Prévia · nada foi cadastrado" : "Resultado do cadastro"}</h3>
      <Counts
        entries={[
          ["Linhas", counts.total],
          ["Novos", counts.created],
        ]}
      />
      {counts.kind === "patients" ? (
        <>
          <Counts
            entries={[
              ["Dos novos: menores", counts.createdMinors],
              ["Dos novos: ainda sem CPF", counts.createdCpfPending],
              ["Ligados a um cadastro que já existia", counts.linked],
              ["Já importados", counts.alreadyImported],
              ["CPF de outra pessoa", counts.cpfConflicts],
            ]}
          />
          <Reasons title="Fora da carga" values={counts.excluded} />
          <Reasons title="Para a recepção conferir" values={counts.review} />
        </>
      ) : (
        <>
          <Counts
            entries={[
              ["Já cadastrados", counts.alreadyRegistered],
              ["Inválidos", counts.invalid],
            ]}
          />
          <Reasons title="Motivos das linhas inválidas" values={counts.invalidReasons} />
        </>
      )}
      <Reasons title="Campos descartados" values={counts.warnings} />
      {Object.values(counts.errors).some((count) => count > 0) && (
        <Reasons title="Recusas do cadastro" values={counts.errors} errors />
      )}
    </section>
  );
}

export function ImportIssues({ item }: { item: DataImport }) {
  if (!item.issues.length) return null;
  return (
    <section aria-label={`Linhas com problema: ${DATA_IMPORT_KIND_LABELS[item.kind]}`} className="space-y-3">
      <h3 className="font-semibold">Linhas com problema</h3>
      <p className="text-sm text-muted-foreground">Só o número da linha e os motivos, sem os dados da planilha.</p>
      {item.issuesTotal > item.issues.length && (
        <p>
          Mostrando as primeiras {number(item.issues.length)} de {number(item.issuesTotal)} linhas.
        </p>
      )}
      <Button variant="outline" className="max-w-full" onClick={() => saveIssuesCsv(item)}>
        Baixar a lista (CSV)
      </Button>
      <div
        className="max-h-80 overflow-y-auto rounded-md border focus-visible:outline-2 focus-visible:outline-ring"
        role="region"
        aria-label={`Tabela de linhas com problema: ${DATA_IMPORT_KIND_LABELS[item.kind]}`}
        tabIndex={0}
      >
        <Table className="table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="w-20">
                Linha
              </TableHead>
              <TableHead scope="col">Motivos</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {item.issues.map((issue) => (
              <TableRow key={issue.line}>
                <TableCell className="align-top tabular-nums">{number(issue.line)}</TableCell>
                <TableCell className="whitespace-normal break-words">
                  {issue.reasons.map(dataImportReasonLabel).join("; ")}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
