"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import * as C from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { Pagination } from "@/components/ds/pagination";
import { StatusBadge } from "@/components/ds/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate, formatNumber } from "@/lib/format";
import { useSession } from "@/lib/session/session-provider";
import { ageLabel, PatientError, patientFieldErrors, selectClass, unitToday, usePatients } from "./shared";

export type ListQuery = C.PatientListQueryParsed;
type ListTab = "todos" | "buscar";
export const defaults = C.PatientListQuerySchema.parse({});

// Reconstrói a URL exclusivamente com valores validados; nunca propaga termos de busca.
export function listParams(query: ListQuery, tab: ListTab) {
  const params = new URLSearchParams({
    aba: tab,
    pagina: String(query.page),
    tamanho: String(query.pageSize),
    situacao: query.status,
  });
  if (query.registeredUnitId) params.set("unidade", query.registeredUnitId);
  if (query.initial) params.set("inicial", query.initial);
  return params.toString();
}

/** O que o endereço pede, só com valores válidos: o resto vira o padrão. */
export function readListParams(params: Pick<URLSearchParams, "get">, session: C.SessionContext) {
  const fields = C.PatientListQuerySchema.shape;
  const page = fields.page.safeParse(params.get("pagina") ?? undefined).data ?? defaults.page;
  const pageSize = fields.pageSize.safeParse(params.get("tamanho") ?? undefined).data ?? defaults.pageSize;
  const status = fields.status.safeParse(params.get("situacao") ?? undefined).data ?? defaults.status;
  const initial = fields.initial.safeParse(params.get("inicial") ?? undefined).data;
  const unitId = fields.registeredUnitId.safeParse(params.get("unidade") ?? undefined).data;
  const registeredUnitId = session.units.some((unit) => unit.id === unitId) ? unitId : undefined;
  const tab: ListTab = params.get("aba") === "buscar" ? "buscar" : "todos";
  const query: ListQuery = { page, pageSize, status, initial, registeredUnitId };
  return { tab, query };
}

export function usePatientListLocation() {
  const params = useSearchParams();
  const router = useRouter();
  const session = useSession();
  const { tab, query: asked } = readListParams(params, session);
  const canonical = listParams(asked, tab);
  const query = useMemo(() => readListParams(new URLSearchParams(canonical), session).query, [canonical, session]);
  const current = params.toString();
  useEffect(() => {
    if (current !== canonical) router.replace(`/pacientes?${canonical}`, { scroll: false });
  }, [canonical, current, router]);
  return {
    tab,
    query,
    replace: (next: ListQuery, nextTab: ListTab = tab) => {
      const nextParams = listParams(next, nextTab);
      if (nextParams !== current) router.replace(`/pacientes?${nextParams}`, { scroll: false });
    },
  };
}

export function PatientFullList({
  query,
  onChange,
  enabled,
}: {
  query: ListQuery;
  onChange: (query: ListQuery) => void;
  enabled: boolean;
}) {
  const api = usePatients();
  const session = useSession();
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const [revision, setRevision] = useState(0);
  const key = `${JSON.stringify(query)}:${revision}`;
  const request = useRef<{ api: typeof api; key: string; promise: Promise<C.PatientPage> } | null>(null);
  const [result, setResult] = useState<{
    api?: typeof api;
    key?: string;
    data?: C.PatientPage;
    error?: unknown;
  }>({});
  // Reutiliza apenas o último pedido (inclusive no StrictMode e ao alternar abas).
  // A limpeza invalida o observador antigo, sem deixar respostas atrasadas substituírem a atual.
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    if (request.current?.api !== api || request.current.key !== key) {
      request.current = { api, key, promise: api.list(query) };
    }
    request.current.promise.then(
      (data) => {
        if (live) setResult({ api, key, data });
      },
      (error: unknown) => {
        if (live) setResult((previous) => ({ api, key, data: previous.data, error }));
      },
    );
    return () => {
      live = false;
    };
  }, [api, enabled, key, query]);
  // Com a aba "Buscar" aberta a lista não pede nada: sem "Carregando" (nem aria-busy) escondido na página.
  const busy = enabled && (result.api !== api || result.key !== key);
  const error = busy ? undefined : result.error;
  const unitError = patientFieldErrors(error).find((issue) => issue.path === "registeredUnitId")?.message;
  const data = result.data;
  const filtered =
    !!query.registeredUnitId || !!query.initial || query.status !== "active" || query.pageSize !== defaults.pageSize;
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / query.pageSize));
  function filter(patch: Partial<ListQuery>) {
    onChange({ ...query, ...patch, page: 1 });
  }
  function changePage(page: number) {
    onChange({ ...query, page: page + 1 });
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }
  return (
    <section className="min-w-0 space-y-4" aria-label="Lista completa de pacientes">
      <h2
        ref={heading}
        tabIndex={-1}
        className="scroll-mt-4 rounded text-xl font-semibold focus-visible:outline-2 focus-visible:outline-ring"
      >
        {data ? `${formatNumber(data.total)} ${data.total === 1 ? "paciente" : "pacientes"}` : "Todos os pacientes"}
        {data && filtered && (
          <>
            {" "}
            <span className="text-sm font-normal text-muted-foreground">com estes filtros</span>
          </>
        )}
      </h2>
      <div className="surface min-w-0 space-y-4 p-4">
        <div className="grid min-w-0 gap-4 md:grid-cols-3">
          <label className="min-w-0 space-y-2 text-sm font-medium">
            <span id={`${id}-unit-label`}>Unidade do cadastro</span>
            <select
              className={selectClass}
              value={query.registeredUnitId ?? ""}
              aria-invalid={!!unitError}
              aria-labelledby={`${id}-unit-label`}
              aria-describedby={unitError ? `${id}-unit-error` : undefined}
              onChange={(e) => filter({ registeredUnitId: e.target.value || undefined })}
            >
              <option value="">Todas as unidades</option>
              {session.units.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.name}
                </option>
              ))}
            </select>
            {unitError && (
              <span id={`${id}-unit-error`} className="block text-danger">
                {unitError}
              </span>
            )}
          </label>
          <label className="space-y-2 text-sm font-medium">
            <span>Situação</span>
            <select
              className={selectClass}
              value={query.status}
              onChange={(e) => filter({ status: e.target.value as ListQuery["status"] })}
            >
              <option value="active">Ativos</option>
              <option value="inactive">Inativos</option>
              <option value="all">Todos</option>
            </select>
          </label>
          <label className="space-y-2 text-sm font-medium">
            <span>Por página</span>
            <select
              className={selectClass}
              value={query.pageSize}
              onChange={(e) => filter({ pageSize: Number(e.target.value) })}
            >
              {C.PATIENT_LIST_PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
        </div>
        <fieldset className="min-w-0 space-y-2">
          <legend className="text-sm font-medium">Inicial</legend>
          <div className="flex flex-wrap gap-1">
            {[undefined, ...C.PATIENT_LIST_INITIALS].map((initial) => (
              <Button
                key={initial ?? "all"}
                type="button"
                variant={query.initial === initial ? "secondary" : "outline"}
                aria-pressed={query.initial === initial}
                className="min-h-11 min-w-11 motion-reduce:transition-none"
                onClick={() => filter({ initial })}
              >
                {initial ?? "Todas"}
              </Button>
            ))}
          </div>
        </fieldset>
      </div>
      <div aria-busy={busy} className="min-w-0 space-y-4">
        {busy ? (
          <>
            <p role="status" className="text-sm text-muted-foreground">
              Carregando pacientes…
            </p>
            <div aria-hidden="true" className="surface divide-y divide-border p-4">
              {Array.from({ length: 5 }, (_, index) => (
                <div key={index} className="grid gap-3 py-4 md:grid-cols-5">
                  {Array.from({ length: 5 }, (_, cell) => (
                    <Skeleton key={cell} className="h-5 w-full motion-reduce:animate-none" />
                  ))}
                </div>
              ))}
            </div>
          </>
        ) : error ? (
          <div className="space-y-3">
            <PatientError error={error} />
            <Button variant="outline" onClick={() => setRevision((value) => value + 1)}>
              Tentar novamente
            </Button>
          </div>
        ) : data ? (
          <>
            {data.items.length ? (
              <PatientTable items={data.items} today={unitToday(session)} />
            ) : (
              <EmptyState
                title={filtered ? "Nenhum paciente com estes filtros" : "Nenhum paciente cadastrado"}
                description={
                  filtered
                    ? "Altere os filtros para encontrar outros pacientes."
                    : "Os cadastros de pacientes aparecerão aqui."
                }
                action={
                  filtered ? (
                    <Button variant="outline" onClick={() => onChange(defaults)}>
                      Limpar filtros
                    </Button>
                  ) : undefined
                }
              />
            )}
            <Pagination page={query.page - 1} pages={pages} onChange={changePage} />
          </>
        ) : null}
      </div>
    </section>
  );
}

function PatientTable({ items, today }: { items: C.PatientListItem[]; today: string }) {
  return (
    <table role="table" className="block w-full table-fixed text-sm md:table">
      <caption className="sr-only">Pacientes da página atual</caption>
      <thead role="rowgroup" className="sr-only md:not-sr-only md:table-header-group">
        <tr role="row" className="border-b border-border text-left text-xs text-muted-foreground">
          {["Nome", "Nascimento", "CPF", "Situação", "Pendências"].map((label) => (
            <th role="columnheader" scope="col" key={label} className="px-3 py-3 font-medium">
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="block space-y-3 md:table-row-group md:space-y-0">
        {items.map((patient) => (
          <tr
            role="row"
            key={patient.id}
            className="surface block space-y-3 p-4 md:table-row md:space-y-0 md:rounded-none md:border-0 md:border-b md:border-border md:p-0"
          >
            <Cell label="Nome">
              <Link
                href={`/pacientes/${patient.id}`}
                className="break-words font-semibold text-link underline-offset-4 hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-ring"
              >
                {patient.displayName}
              </Link>
            </Cell>
            <Cell label="Nascimento">
              <div className="flex flex-wrap items-center gap-2">
                <span>
                  {patient.birthDate
                    ? `${formatDate(patient.birthDate)}${patient.age === null ? "" : ` · ${ageLabel(patient, today)}`}`
                    : "—"}
                </span>
                {patient.isMinor && <Badge className="bg-info-soft text-info">Menor</Badge>}
              </div>
            </Cell>
            <Cell label="CPF">{patient.cpfHint ?? "Sem CPF"}</Cell>
            <Cell label="Situação">
              {patient.status === "active" ? (
                <StatusBadge status="Ativo" />
              ) : (
                <Badge variant="secondary" className="bg-muted text-muted-foreground">
                  Inativo
                </Badge>
              )}
            </Cell>
            <Cell label="Pendências">
              {patient.hasPendingIssues ? <Badge className="bg-warning-soft text-warning">Pendências</Badge> : "—"}
            </Cell>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <td role="cell" className="block min-w-0 break-words md:table-cell md:px-3 md:py-4 md:align-top">
      <span aria-hidden="true" className="mb-1 block text-xs text-muted-foreground md:hidden">
        {label}
      </span>
      {children}
    </td>
  );
}
