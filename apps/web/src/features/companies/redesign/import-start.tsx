"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { FileUp, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { RecordActions } from "@/components/ds/record-actions";
import { Button } from "@/components/ui/button";
import { Chip, ListFooter, Panel, plural } from "@/features/finance/workspace/ui";
import { validId } from "@/features/finance/workspace/url";
import { useList } from "@/features/finance/workspace/use-list";
import { dateTime, Modal, SupplyError, useCommerce, useLoad } from "@/features/sales/shared";
import { ProblemError } from "@/lib/api/problem";
import { cn } from "cn";
import { CompaniesFrame, CompaniesGate } from "./frame";
import { READING_POLL } from "./import-draft";
import { useCompaniesRedesign } from "./rollout";

const TITLE = "Importar contrato em PDF";

/** A tela só existe onde a versão nova está ligada: na outra, o caminho é o cadastro de sempre. */
export function ImportGate({ children }: { children: React.ReactNode }) {
  const enabled = useCompaniesRedesign();
  return (
    <CompaniesGate title={TITLE} permission="companies.manage" network>
      {enabled ? (
        children
      ) : (
        <CompaniesFrame title={TITLE} back={{ path: "/empresas", label: "Empresas" }} toggle={false}>
          <p className="text-sm text-muted-foreground">
            A importação de contratos ainda não está ligada nesta unidade. Cadastre a empresa e o contrato à mão.
          </p>
        </CompaniesFrame>
      )}
    </CompaniesGate>
  );
}

/** A tela ainda está aberta? */
export function useLive() {
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  return live;
}

const STEPS = ["Anexar e ler", "Conferir", "Salvar"] as const;
export function ImportSteps({ at }: { at: 0 | 1 | 2 }) {
  return (
    <ol aria-label="Etapas da importação" className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
      {STEPS.map((label, i) => (
        <li
          key={label}
          aria-current={i === at ? "step" : undefined}
          className={cn("flex items-center gap-2", i === at ? "font-semibold" : "text-muted-foreground")}
        >
          <span
            aria-hidden="true"
            className={cn(
              "flex size-6 items-center justify-center rounded-full border text-xs font-semibold tabular-nums",
              i <= at && "border-primary bg-primary text-primary-foreground",
            )}
          >
            {i + 1}
          </span>
          {label}
          {i < at && <span className="sr-only"> (feito)</span>}
        </li>
      ))}
    </ol>
  );
}

export function ImportStart() {
  return (
    <ImportGate>
      <Start />
    </ImportGate>
  );
}
type Sending = { name: string; at: number; total: number; sent: boolean };
function Start() {
  const router = useRouter();
  const { companies } = useCommerce();
  const params = useSearchParams();
  const companyId = validId(params.get("empresa"));
  const contractId = validId(params.get("contrato"));
  const origin = useLoad(
    useCallback(async () => {
      if (contractId) {
        const c = await companies.contract(contractId);
        return {
          path: `/empresas/contratos/${c.id}`,
          name: `Contrato nº ${c.number}`,
          company: c.company.corporateName,
        };
      }
      if (companyId) {
        const c = await companies.company(companyId);
        return { path: `/empresas/${c.id}`, name: c.corporateName, company: c.corporateName };
      }
      return null;
    }, [companies, companyId, contractId]),
  );
  const [sending, setSending] = useState<Sending | null>(null);
  const [error, setError] = useState<unknown>();
  const [known, setKnown] = useState<C.ContractImportUploadResult | null>(null);
  const live = useLive();
  /** Quem já foi para outra tela não é puxado de volta: o arquivo fica na lista de importações. */
  const open = (id: string) => {
    if (live.current) router.push(`/empresas/importar/${id}`);
    else toast.success("O contrato foi recebido e está em Importações a revisar.");
  };

  const send = async (files: readonly File[]) => {
    setError(undefined);
    setKnown(null);
    let importId: string | undefined;
    try {
      for (const [i, file] of files.entries()) {
        const step = { name: file.name, at: i + 1, total: files.length };
        setSending({ ...step, sent: false });
        const result = await companies.uploadContract(
          file,
          importId ? { importId } : { ...(contractId ? { contractId } : companyId ? { companyId } : {}) },
          () => setSending({ ...step, sent: true }),
        );
        if (!importId && result.duplicate) {
          setSending(null);
          if (result.status === "confirmed") return setKnown(result);
          toast.info("Este PDF já estava em uma importação aberta. Continue de onde parou.");
          return open(result.importId);
        }
        importId ??= result.importId;
      }
    } catch (failure) {
      if (!importId) {
        setSending(null);
        return setError(failure);
      }
      // O contrato já entrou: o anexo que falhou se envia de novo na conferência.
      toast.warning("O contrato entrou, mas um dos anexos não. Anexe de novo na conferência.");
    }
    if (importId) open(importId);
  };
  return (
    <CompaniesFrame
      title={contractId ? "Importar aditivo em PDF" : TITLE}
      back={
        origin.data ? { path: origin.data.path, label: origin.data.name } : { path: "/empresas", label: "Empresas" }
      }
      description={origin.data && `Para ${origin.data.company}. O CNPJ do PDF é conferido antes de vincular.`}
      toggle={false}
    >
      <ImportSteps at={0} />
      <Intake sending={sending} amendment={!!contractId} onFiles={(files) => void send(files)} />
      {error ? <UploadError error={error} /> : null}
      {known && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-xl border bg-info-soft p-4 text-sm text-info"
        >
          <p className="min-w-0 flex-1 basis-64 font-medium">
            Este PDF já foi importado{known.contractNumber !== null && ` no contrato nº ${known.contractNumber}`}. Nada
            foi criado de novo.
          </p>
          {known.contractId && (
            <Button asChild variant="outline" className="bg-card text-foreground">
              <Link href={`/empresas/contratos/${known.contractId}`}>Abrir contrato</Link>
            </Button>
          )}
        </div>
      )}
      <OpenImports />
    </CompaniesFrame>
  );
}

/** O motivo escrito pela API, que diz o que fazer com o arquivo; sem ele, a mensagem de sempre. */
export function UploadError({ error }: { error: unknown }) {
  return error instanceof ProblemError && error.code === "contract_import.file_invalid" ? (
    <p role="alert" className="rounded-xl border border-danger/30 bg-danger-soft p-4 text-sm font-medium text-danger">
      {error.message}
    </p>
  ) : (
    <SupplyError error={error} />
  );
}

function Intake({
  sending,
  amendment,
  onFiles,
}: {
  sending: Sending | null;
  amendment: boolean;
  onFiles: (files: File[]) => void;
}) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const help = useId();
  if (sending)
    return (
      <div className="flex min-h-56 flex-col items-center justify-center gap-3 rounded-xl border bg-card p-6 text-center">
        <LoaderCircle className="size-8 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
        <p role="status" className="font-semibold">
          {sending.sent ? "Recebendo" : "Enviando"}
          {sending.total > 1 && ` ${sending.at} de ${sending.total}`}…
        </p>
        <p className="max-w-full truncate text-sm text-muted-foreground">{sending.name}</p>
      </div>
    );
  return (
    <div
      data-over={over || undefined}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const files = [...e.dataTransfer.files];
        if (files.length) onFiles(files);
      }}
      className="flex min-h-56 flex-col items-center justify-center gap-4 rounded-xl border-2 border-dashed bg-card p-6 text-center transition-colors data-over:border-primary data-over:bg-primary/5 motion-reduce:transition-none"
    >
      <FileUp aria-hidden="true" className="size-9 text-primary" />
      <div className="space-y-1">
        <p className="font-semibold">
          {amendment ? "Solte aqui o aditivo e os anexos" : "Solte aqui o contrato e os anexos"}
        </p>
        <p id={help} className="max-w-md text-sm text-muted-foreground">
          PDF de até 15 MB, digital ou escaneado. Escolha o contrato primeiro; até {C.CONTRACT_IMPORT_MAX_DOCUMENTS}{" "}
          arquivos.
        </p>
      </div>
      <Button type="button" aria-describedby={help} onClick={() => input.current?.click()}>
        Escolher PDF
      </Button>
      <input
        ref={input}
        type="file"
        multiple
        className="hidden"
        accept="application/pdf,.pdf"
        aria-label="Arquivos do contrato"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
    </div>
  );
}

/** As importações que ficaram abertas: dá para sair no meio e voltar aqui. */
function OpenImports() {
  const { companies, timezone } = useCommerce();
  const list = useList(useCallback((cursor) => companies.imports({ status: "open", cursor }), [companies]));
  const [discarding, setDiscarding] = useState<C.ContractImportListItem | null>(null);
  const reading = list.items.some((i) => i.status === "reading");
  const { reload } = list;
  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(reload, READING_POLL * 2);
    return () => clearInterval(timer);
  }, [reading, reload]);
  return (
    <Panel title="Importações a revisar">
      <ul className="divide-y">
        {list.items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
            <div className="min-w-0 flex-1 basis-56">
              <Link href={`/empresas/importar/${i.id}`} className="font-semibold break-words text-link hover:underline">
                {i.title}
              </Link>
              <p className="text-xs break-words text-muted-foreground">
                {i.kind === "amendment"
                  ? `Aditivo${i.contractNumber === null ? "" : ` do contrato nº ${i.contractNumber}`}`
                  : "Contrato novo"}
                {" · "}
                {plural(i.documents.length, "arquivo", "arquivos")} · {i.created.name},{" "}
                {dateTime(i.updatedAt, timezone)}
              </p>
            </div>
            <Chip tone={i.status === "reading" ? "info" : "warning"}>
              {i.status === "reading" ? readingProgress(i.documents) : C.CONTRACT_IMPORT_STATUS_LABELS[i.status]}
            </Chip>
            <RecordActions
              label={i.title}
              items={[{ key: "discard", label: "Descartar", tone: "danger", onSelect: () => setDiscarding(i) }]}
            />
          </li>
        ))}
      </ul>
      <ListFooter
        list={list}
        noun={["importação", "importações"]}
        filtered={false}
        empty={{ title: "Nada a revisar", description: "O que você começar a importar fica aqui até confirmar." }}
      />
      {discarding && (
        <DiscardDialog
          item={discarding}
          onClose={() => setDiscarding(null)}
          onDone={() => {
            setDiscarding(null);
            list.reload();
          }}
        />
      )}
    </Panel>
  );
}
/** O andamento de verdade, contado pelo servidor: páginas lidas de páginas do arquivo. */
export function readingProgress(documents: readonly C.ContractDocument[]): string {
  const pages = documents.reduce((n, d) => n + d.pages, 0);
  const read = documents.reduce((n, d) => n + d.pagesRead, 0);
  return pages > 0 ? `Lendo ${read} de ${plural(pages, "página", "páginas")}` : "Abrindo o arquivo";
}

export function DiscardDialog({
  item,
  onClose,
  onDone,
}: {
  item: Pick<C.ContractImport, "id" | "title">;
  onClose: () => void;
  onDone: () => void;
}) {
  const { companies } = useCommerce();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const discard = async () => {
    setBusy(true);
    setError(undefined);
    try {
      // A versão mais nova: a leitura pode ter terminado depois que a lista abriu.
      const { version } = await companies.contractImport(item.id);
      await companies.discardImport(item.id, { version });
      toast.success("Importação descartada.");
      onDone();
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };
  return (
    <Modal title="Descartar importação" description={item.title} onClose={onClose}>
      <p className="text-sm">
        As correções feitas nesta conferência se perdem, e nenhuma empresa ou contrato é criado. Você pode importar o
        mesmo PDF de novo.
      </p>
      <SupplyError error={error} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          Voltar
        </Button>
        <Button variant="destructive" loading={busy} onClick={() => void discard()}>
          Descartar
        </Button>
      </div>
    </Modal>
  );
}
