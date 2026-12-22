"use client";
import { DeferredRecordControls } from "@/components/ds/record-controls";
import { useRouter } from "next/navigation";
import { InactivateForm } from "./detail";
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ds/empty-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PatientFullList, usePatientListLocation } from "./full-list";
import { PatientDialog, PatientError, PatientPage, PersonList, selectClass, usePatients } from "./shared";

export function PatientSearch({
  onSelect,
  excludeId,
  recent = true,
  compact = false,
  onTyped,
  unavailable,
  initialQuery = "",
}: {
  onSelect?: (p: C.PatientListItem) => void;
  excludeId?: string;
  recent?: boolean;
  /** (ADR-0065) No painel de vínculo: sem moldura própria, com o foco no campo e os dados que separam homônimos. */
  compact?: boolean;
  /** (ADR-0065) O que está digitado, para o cadastro novo aproveitar. */
  onTyped?: (typed: { query: string; birthDate: string; searched: boolean }) => void;
  unavailable?: (p: C.PatientListItem) => string | null;
  /** (ADR-0065) Um nome que a ficha já tem, pronto para buscar. */
  initialQuery?: string;
}) {
  const router = useRouter();
  const session = useSession();
  const [inactivating, setInactivating] = useState<C.Patient>();
  const api = usePatients(),
    id = useId();
  const [query, setQuery] = useState(initialQuery);
  const [birthDate, setBirthDate] = useState("");
  const [includeInactive, setInactive] = useState(false);
  const [foreign, setForeign] = useState(false);
  const [document, setDocument] = useState<C.ForeignDocumentInput>({ type: "passport", country: "", number: "" });
  const [result, setResult] = useState<C.PatientSearchResult | null>(null);
  const [error, setError] = useState<unknown>();
  const [hint, setHint] = useState<string>();
  const [busy, setBusy] = useState(recent);
  const [searched, setSearched] = useState(false);
  const sequence = useRef(0);
  useEffect(() => {
    if (!recent) return;
    const current = ++sequence.current;
    api.recent().then(
      (data) => {
        if (sequence.current === current) {
          setResult({ ...data, truncated: false });
          setBusy(false);
        }
      },
      (e) => {
        if (sequence.current === current) {
          setError(e);
          setBusy(false);
        }
      },
    );
    return () => {
      sequence.current = current + 1;
    };
  }, [api, recent]);
  async function search() {
    const input: C.PatientSearchRequest = {
      ...(foreign ? { foreignDocument: document } : { query }),
      ...(birthDate ? { birthDate } : {}),
      includeInactive,
    };
    const parsed = C.PatientSearchRequestSchema.safeParse(input);
    if (!parsed.success) {
      setHint(foreign ? parsed.error.issues.map((i) => i.message).join(". ") : C.PATIENT_QUERY_HINT);
      return;
    }
    const current = ++sequence.current;
    setHint(undefined);
    setError(undefined);
    setResult(null);
    setBusy(true);
    setSearched(true);
    onTyped?.({ query: foreign ? "" : query, birthDate, searched: true });
    try {
      const data = await api.search(parsed.data);
      if (sequence.current === current) setResult(data);
    } catch (e) {
      if (sequence.current === current) setError(e);
    } finally {
      if (sequence.current === current) setBusy(false);
    }
  }
  return (
    <div className="space-y-5">
      <div
        className={compact ? "space-y-4" : "surface space-y-4 p-4 sm:p-6"}
        role="search"
        aria-label="Busca de cadastros"
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) {
            e.preventDefault();
            e.stopPropagation();
            if (!busy) void search();
          }
        }}
      >
        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            variant={!foreign ? "secondary" : "outline"}
            aria-pressed={!foreign}
            onClick={() => {
              setForeign(false);
              setHint(undefined);
            }}
          >
            Nome ou identificador
          </Button>
          <Button
            type="button"
            variant={foreign ? "secondary" : "outline"}
            aria-pressed={foreign}
            onClick={() => {
              setForeign(true);
              setHint(undefined);
            }}
          >
            Documento estrangeiro
          </Button>
        </div>
        {!foreign ? (
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor={`${id}-query`}>
              {compact ? "Buscar pessoa cadastrada" : "Buscar pessoa"}
            </label>
            <Input
              id={`${id}-query`}
              value={query}
              autoFocus={compact}
              onChange={(e) => {
                setQuery(e.target.value);
                onTyped?.({ query: e.target.value, birthDate, searched });
              }}
              placeholder="Nome, CPF, CNS ou telefone"
              aria-invalid={!!hint}
              aria-describedby={`${id}-hint`}
            />
            <p
              id={`${id}-hint`}
              role={hint ? "alert" : undefined}
              className={hint ? "text-sm text-danger" : "text-xs text-muted-foreground"}
            >
              {hint ?? C.PATIENT_QUERY_HINT}
            </p>
          </div>
        ) : (
          <div className="grid min-w-0 gap-3 sm:grid-cols-3">
            <label className="space-y-2 text-sm">
              Tipo de documento
              <select
                className={selectClass}
                aria-invalid={!!hint}
                aria-describedby={hint ? `${id}-document-hint` : undefined}
                value={document.type}
                onChange={(e) => setDocument({ ...document, type: e.target.value as C.ForeignDocumentType })}
              >
                {C.FOREIGN_DOCUMENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {C.FOREIGN_DOCUMENT_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-2 text-sm">
              País emissor (duas letras)
              <Input
                aria-invalid={!!hint}
                aria-describedby={hint ? `${id}-document-hint` : undefined}
                value={document.country}
                maxLength={2}
                onChange={(e) => setDocument({ ...document, country: e.target.value.toUpperCase() })}
              />
            </label>
            <label className="space-y-2 text-sm">
              Número do documento
              <Input
                aria-invalid={!!hint}
                aria-describedby={hint ? `${id}-document-hint` : undefined}
                value={document.number}
                onChange={(e) => setDocument({ ...document, number: e.target.value })}
              />
            </label>
            {hint && (
              <p id={`${id}-document-hint`} role="alert" className="text-sm text-danger sm:col-span-3">
                {hint}
              </p>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-end gap-4">
          <label className="min-w-0 space-y-2 text-sm">
            Nascimento (opcional)
            <Input
              type="date"
              value={birthDate}
              onChange={(e) => {
                setBirthDate(e.target.value);
                onTyped?.({ query: foreign ? "" : query, birthDate: e.target.value, searched });
              }}
            />
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={includeInactive} onChange={(e) => setInactive(e.target.checked)} />
            Incluir inativos
          </label>
          <Button type="button" loading={busy} onClick={() => void search()}>
            Buscar
          </Button>
        </div>
      </div>
      {inactivating && (
        <PatientDialog
          title="Inativar cadastro"
          description="O cadastro sai das buscas ativas e permanece no histórico. Confira o motivo antes de confirmar."
          onClose={() => setInactivating(undefined)}
        >
          <InactivateForm
            patient={inactivating}
            onDone={() => {
              setResult((previous) =>
                previous
                  ? {
                      ...previous,
                      items: previous.items.map((p) => (p.id === inactivating.id ? { ...p, status: "inactive" } : p)),
                    }
                  : null,
              );
              setInactivating(undefined);
            }}
          />
        </PatientDialog>
      )}
      <PatientError error={error} />
      {busy && <p role="status">Buscando cadastros…</p>}
      {!busy && result && (
        <section className="space-y-3" aria-label={searched ? "Resultado da busca" : "Últimos cadastros abertos"}>
          <h2 className={compact ? "sr-only" : "text-lg font-semibold"}>
            {searched ? "Resultado da busca" : "Últimos cadastros abertos"}
          </h2>
          {searched && (
            <p role="status" className="text-sm text-muted-foreground">
              {result.items.filter((p) => p.id !== excludeId).length
                ? `${result.items.filter((p) => p.id !== excludeId).length} cadastros encontrados`
                : "Nenhum cadastro encontrado"}
            </p>
          )}
          {result.truncated && (
            <p role="status" className="rounded-lg bg-warning-soft p-3 text-sm text-warning">
              Mostrando os 50 mais parecidos; refine a busca
            </p>
          )}
          {result.items.filter((p) => p.id !== excludeId).length ? (
            <PersonList
              items={result.items.filter((p) => p.id !== excludeId)}
              onSelect={onSelect}
              distinguish={compact}
              unavailable={unavailable}
              actions={
                onSelect
                  ? undefined
                  : (p) => (
                      <DeferredRecordControls label={p.displayName} load={() => api.get(p.id)}>
                        {(record) => ({
                          edit: {
                            onSelect: () => router.push(`/pacientes/${record.id}/editar`),
                            disabledReason: !session.permissions.includes("patients.write")
                              ? "Sem permissão para alterar cadastros."
                              : record.status !== "active"
                                ? "Reative o cadastro antes de alterá-lo."
                                : null,
                          },
                          remove: {
                            onSelect: () => setInactivating(record),
                            disabledReason: !session.permissions.includes("patients.write")
                              ? "Sem permissão para inativar cadastros."
                              : record.status !== "active"
                                ? "Este cadastro já está inativo."
                                : null,
                          },
                        })}
                      </DeferredRecordControls>
                    )
              }
            />
          ) : (
            <EmptyState
              title={searched ? "Nenhum cadastro encontrado" : "Nenhum cadastro aberto ainda"}
              description={
                searched
                  ? "Confira o termo ou refine os filtros da busca."
                  : "Busque uma pessoa para começar o atendimento."
              }
            />
          )}
        </section>
      )}
    </div>
  );
}
export function PatientsPage() {
  const session = useSession();
  return (
    <PatientPage
      title="Pacientes"
      permission={session.permissions.includes("patients.list") ? "patients.list" : "patients.read"}
      actions={
        session.permissions.includes("patients.write") && (
          <Button asChild>
            <Link href="/pacientes/novo">Novo cadastro</Link>
          </Button>
        )
      }
    >
      {session.permissions.includes("patients.list") ? <PatientTabs /> : <PatientSearch />}
    </PatientPage>
  );
}

function PatientTabs() {
  const { tab, query, replace } = usePatientListLocation();
  return (
    <Tabs value={tab} onValueChange={(value) => replace(query, value === "buscar" ? "buscar" : "todos")}>
      <TabsList aria-label="Visualização dos pacientes" className="min-h-11 max-w-full">
        <TabsTrigger value="todos" className="min-h-10 px-3 motion-reduce:transition-none">
          Todos os pacientes
        </TabsTrigger>
        <TabsTrigger value="buscar" className="min-h-10 px-3 motion-reduce:transition-none">
          Buscar
        </TabsTrigger>
      </TabsList>
      <TabsContent value="todos" forceMount hidden={tab !== "todos"}>
        <PatientFullList query={query} onChange={replace} enabled={tab === "todos"} />
      </TabsContent>
      <TabsContent value="buscar">
        <PatientSearch />
      </TabsContent>
    </Tabs>
  );
}
