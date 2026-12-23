"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, Plus, SearchX } from "lucide-react";
import * as C from "@sl/contracts";
import { toast } from "sonner";
import { Pagination } from "@/components/ds/pagination";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ProblemError } from "@/lib/api/problem";
import { formatNumber } from "@/lib/format";
import { useSession } from "@/lib/session/session-provider";
import { InactivateForm } from "../detail";
import { defaults, listParams } from "../full-list";
import { PatientSearch, PatientsPage } from "../search";
import { LoadingPatient, PatientDialog, PatientError, patientFieldErrors, usePatient, usePatients } from "../shared";
import { isFiltered, useCriteria, type Criteria } from "./criteria";
import {
  ALL_UNITS,
  Choice,
  FilterSheet,
  InitialPicker,
  SearchField,
  STATUS_LABELS,
  StatusChoice,
  UnitChoice,
} from "./filters";
import { forgetList, recallList, rememberList, rememberPlace } from "./memory";
import { usePatientListRedesign } from "./rollout";
import { PatientTable, type Row } from "./table";
import { useDirectory } from "./use-directory";
import { useSearchField } from "./use-search-field";

/** (ADR-0073) A mesma rota abre a lista nova ou a anterior, conforme a unidade ativa. Os dados são os mesmos. */
export function PatientsEntry() {
  const redesign = usePatientListRedesign();
  const session = useSession();
  if (!redesign) return <PatientsPage />;
  // Outra pessoa, outra unidade ou outra permissão: a tela começa do zero.
  return <PatientDirectory key={`${session.user.id}:${session.activeUnitId}:${session.permissions.join()}`} />;
}

function PatientDirectory() {
  const session = useSession();
  const criteria = useCriteria();
  if (criteria.advanced)
    return (
      <div className="@container min-w-0 space-y-5">
        <div className="space-y-2">
          <Link
            href={`/pacientes?${criteria.params}`}
            className="inline-flex min-h-8 items-center gap-1.5 text-sm font-medium text-link underline-offset-4 hover:underline"
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
            Voltar para a lista
          </Link>
          <Header title="Busca avançada" canCreate={session.permissions.includes("patients.write")} />
        </div>
        <PatientSearch />
      </div>
    );
  // O item "Pacientes" do menu recomeça a lista: o campo de busca e o ponto de volta também.
  return <Directory key={criteria.entry} {...criteria} />;
}

function Header({
  title,
  total,
  canCreate,
  children,
}: {
  title: string;
  total?: ReactNode;
  canCreate: boolean;
  children?: ReactNode;
}) {
  return (
    <header className="flex items-center justify-between gap-x-4">
      {/* No celular, o total fica embaixo do título: a altura não muda enquanto a pessoa busca. */}
      <div className="flex min-w-0 flex-col @min-[40rem]:flex-row @min-[40rem]:items-baseline @min-[40rem]:gap-x-3">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-[26px] sm:leading-8">{title}</h1>
        {total}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {children}
        {canCreate && (
          <Button asChild className="h-10 pr-4 pl-3">
            <Link href="/pacientes/novo">
              <Plus aria-hidden="true" />
              Novo cadastro
            </Link>
          </Button>
        )}
      </div>
    </header>
  );
}

const people = (n: number) => `${formatNumber(n)} ${n === 1 ? "paciente" : "pacientes"}`;

function Directory({ criteria, change, clear, params }: ReturnType<typeof useCriteria>) {
  const session = useSession();
  // A lista como a pessoa deixou, se foi com esta mesma busca: a página de outra nunca aparece aqui.
  const [memory] = useState(() => {
    const left = recallList(session, params);
    return left?.search === criteria.search ? left : undefined;
  });
  const canList = session.permissions.includes("patients.list");
  const canCreate = session.permissions.includes("patients.write");
  const hintId = useId();
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLElement>(null);
  const [inactivating, setInactivating] = useState<Row>();

  const field = useSearchField(criteria.search, (search) => change({ search }));
  // Sem a lista completa, a tela começa pelos últimos abertos e a lista vem com a busca (decisão 7 do M02).
  const recentOnly = !canList && !criteria.search;
  const directory = useDirectory(criteria, !recentOnly, memory?.page);
  const recent = useRecent(recentOnly, criteria);
  const { page, error } = recentOnly ? { page: undefined, error: recent.error } : directory;
  const settled = recentOnly ? recent.settled : directory.settled;
  // Uma busca anterior sem ninguém não fica à vista: "nenhum paciente" só com a resposta desta.
  const previous = directory.previous?.items.length ? directory.previous.items : undefined;
  const rows: readonly Row[] | undefined = recentOnly ? recent.rows : (page?.items ?? previous);
  const reload = recentOnly ? recent.reload : directory.reload;
  /** As linhas à vista ainda são as da busca anterior. */
  const waiting = field.waiting || (!recentOnly && !page && !!previous);
  const total = page && !waiting && !field.incomplete ? page.total : undefined;

  // A volta da ficha: a mesma altura da página e o foco no paciente de onde a pessoa saiu.
  const place = useRef(memory?.place);
  const back = () => {
    if (!place.current || !rows?.length) return false;
    window.scrollTo({ top: place.current.y, behavior: "instant" });
    results.current
      ?.querySelector<HTMLElement>(`[data-patient="${CSS.escape(place.current.id)}"] a`)
      ?.focus({ preventScroll: true });
    return true;
  };
  useLayoutEffect(() => {
    back();
  });
  useEffect(() => {
    // De novo depois do Next, que leva a página ao topo quando se chega por um link.
    if (back()) place.current = undefined;
  });
  useEffect(() => {
    // Quem não voltou da ficha começa sem o ponto da visita anterior.
    if (!memory) forgetList();
  }, [memory]);
  useEffect(() => {
    rememberList(session, { params, search: criteria.search, page: settled && !error ? page : undefined });
  }, [session, params, criteria.search, page, settled, error]);

  function filter(patch: Partial<Criteria>) {
    // O que já foi digitado vai junto: a pessoa não espera a pausa para mudar um filtro.
    change({ search: field.take(), ...patch });
  }
  function clearAll() {
    field.reset();
    clear();
  }
  function goTo(next: number) {
    change({ page: next + 1 });
    window.scrollTo({ top: 0, behavior: "instant" });
    results.current?.focus({ preventScroll: true });
  }
  const activeFilters = [criteria.registeredUnitId, criteria.initial, criteria.status !== defaults.status].filter(
    Boolean,
  );
  const filtered = isFiltered(criteria);
  const unitName = session.units.find((u) => u.id === criteria.registeredUnitId)?.name;
  const advancedHref = `/pacientes?${listParams(criteria, "buscar")}`;
  const advancedLink = (className: string) => (
    <Button asChild variant="link" className={className}>
      <Link href={advancedHref}>Busca avançada</Link>
    </Button>
  );
  const status = field.incomplete
    ? ""
    : total !== undefined
      ? (page?.truncated ? "Mais de " : "") +
        people(total) +
        (criteria.search ? (total === 1 ? " encontrado" : " encontrados") : "")
      : !error && !recentOnly
        ? "Buscando…"
        : "";
  const range =
    page && page.items.length > 0
      ? `${formatNumber((page.page - 1) * page.pageSize + 1)}–${formatNumber((page.page - 1) * page.pageSize + page.items.length)} de ${people(page.total)}`
      : "";
  const caption = recentOnly ? "Últimos cadastros abertos" : "Pacientes da página atual";

  return (
    <div className="@container min-w-0 space-y-4">
      <Header
        title="Pacientes"
        canCreate={canCreate}
        total={
          <p role="status" className="min-h-5 text-sm text-muted-foreground tabular-nums">
            {status}
          </p>
        }
      >
        {advancedLink("hidden h-10 px-3 @min-[40rem]:inline-flex")}
      </Header>

      <div role="search" aria-label="Buscar e filtrar pacientes" className="flex flex-col gap-3 @min-[62rem]:flex-row">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex gap-2">
            <SearchField
              ref={input}
              value={field.typed}
              invalid={field.incomplete === "asked"}
              hintId={field.incomplete ? hintId : undefined}
              onChange={field.type}
              onSubmit={field.submit}
              onClear={() => {
                field.type("");
                input.current?.focus();
              }}
            />
            <div className="@min-[40rem]:hidden">
              <FilterSheet
                criteria={criteria}
                active={activeFilters.length}
                result={total === undefined ? "Ver a lista" : `Ver ${people(total)}`}
                onChange={filter}
                onClear={clearAll}
                extra={advancedLink("h-11 px-0")}
              />
            </div>
          </div>
          {field.incomplete === "asked" && (
            <p id={hintId} role="alert" className="text-sm text-danger">
              {C.PATIENT_QUERY_HINT}
            </p>
          )}
        </div>
        <div className="hidden min-w-0 flex-wrap items-center gap-3 @min-[40rem]:flex">
          <UnitChoice criteria={criteria} onChange={filter} />
          <StatusChoice criteria={criteria} onChange={filter} />
          <InitialPicker value={criteria.initial} onChange={(initial) => filter({ initial })} />
          {filtered && (
            <Button type="button" variant="link" className="h-11 px-1" onClick={clearAll}>
              Limpar filtros
            </Button>
          )}
        </div>
      </div>

      <section
        ref={results}
        tabIndex={-1}
        aria-label="Lista de pacientes"
        aria-busy={waiting || (!settled && !rows)}
        className="surface min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {field.incomplete ? (
          <Message title="Continue digitando">
            <p id={field.incomplete === "paused" ? hintId : undefined}>{C.PATIENT_QUERY_HINT}</p>
          </Message>
        ) : error && !page ? (
          <LoadFailure error={error} onRetry={reload} />
        ) : !rows ? (
          <LoadingRows />
        ) : (
          <>
            {!!error && (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-3 border-b bg-warning-soft px-4 py-2 text-sm text-warning"
              >
                Não foi possível atualizar a lista. Ela está como você deixou.
                <Button variant="outline" size="sm" onClick={reload}>
                  Tentar novamente
                </Button>
              </div>
            )}
            {recentOnly && rows.length > 0 && (
              <h2 className="px-4 pt-3 text-[15px] font-semibold">Últimos cadastros abertos</h2>
            )}
            {page?.truncated && !waiting && (
              <p className="border-b bg-warning-soft px-4 py-2 text-sm text-warning">
                Mostrando os {C.PATIENT_SEARCH_MAX_RESULTS} primeiros. Refine a busca para ver os outros.
              </p>
            )}
            {rows.length > 0 ? (
              <PatientTable
                rows={rows}
                caption={caption}
                showUnit={!criteria.registeredUnitId && session.units.length > 1}
                waiting={waiting}
                onOpen={rememberPlace}
                onInactivate={setInactivating}
              />
            ) : page && page.total > 0 ? (
              // A lista encolheu (um cadastro inativado, por exemplo): há pacientes, só não nesta página.
              <Message title="Esta página ficou vazia">
                <p>A lista tem {people(page.total)}, em menos páginas do que antes.</p>
                <Button type="button" onClick={() => goTo(0)}>
                  Ir para a primeira página
                </Button>
              </Message>
            ) : (
              <NoResults
                criteria={criteria}
                unitName={unitName}
                recentOnly={recentOnly}
                canCreate={canCreate}
                filtered={filtered}
                advanced={advancedLink("h-10")}
                onClear={clearAll}
                onIncludeInactive={() => filter({ status: "all" })}
              />
            )}
          </>
        )}
      </section>

      {canList && page && !waiting && !field.incomplete && (page.total > 0 || criteria.page > 1) && (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <p className="text-sm text-muted-foreground tabular-nums">{range}</p>
          <div className="flex flex-wrap items-center gap-3 [&_nav_button]:size-10">
            <Choice
              label="Por página"
              value={String(criteria.pageSize)}
              options={C.PATIENT_LIST_PAGE_SIZES.map((size) => [String(size), String(size)] as const)}
              onChange={(size) => filter({ pageSize: Number(size) })}
              className="h-10"
            />
            <Pagination
              page={criteria.page - 1}
              pages={Math.max(criteria.page, Math.ceil(page.total / page.pageSize))}
              onChange={goTo}
            />
          </div>
        </div>
      )}
      {inactivating && (
        <InactivateDialog
          row={inactivating}
          onClose={() => setInactivating(undefined)}
          onDone={() => {
            setInactivating(undefined);
            toast.success("Cadastro inativado.");
            reload();
            results.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}

/** Os últimos cadastros abertos pela própria pessoa, com os filtros da tela aplicados aqui mesmo (são até 20). */
function useRecent(enabled: boolean, criteria: Criteria) {
  const api = usePatients();
  const session = useSession();
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ revision: number; items?: C.PatientListItem[]; error?: unknown }>();
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api.recent().then(
      ({ items }) => live && setResult({ revision, items }),
      (error: unknown) => live && setResult({ revision, error }),
    );
    return () => {
      live = false;
    };
  }, [api, enabled, revision]);
  const unit = session.units.find((u) => u.id === criteria.registeredUnitId)?.name;
  const settled = result?.revision === revision;
  return {
    settled,
    error: settled ? result.error : undefined,
    reload: () => setRevision((n) => n + 1),
    rows: settled
      ? result.items
          ?.filter(
            (p) =>
              (criteria.status === "all" || p.status === criteria.status) &&
              (!unit || p.registeredUnitName === unit) &&
              (!criteria.initial || C.normalizePersonName(p.displayName).startsWith(criteria.initial.toLowerCase())),
          )
          .map((p): Row => ({ ...p, pendingIssuesChecked: p.status === "active" || !p.isMinor }))
      : undefined,
  };
}

function Message({ title, icon, children }: { title: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
      {icon}
      <h2 className="text-base font-semibold">{title}</h2>
      <div className="max-w-prose space-y-4 text-sm text-muted-foreground">{children}</div>
    </div>
  );
}

function NoResults({
  criteria,
  unitName,
  recentOnly,
  canCreate,
  filtered,
  advanced,
  onClear,
  onIncludeInactive,
}: {
  criteria: Criteria;
  unitName?: string;
  recentOnly: boolean;
  canCreate: boolean;
  filtered: boolean;
  advanced: ReactNode;
  onClear: () => void;
  onIncludeInactive: () => void;
}) {
  const applied = [
    criteria.search && ["Busca", criteria.search],
    ["Unidade do cadastro", unitName ?? ALL_UNITS],
    ["Situação", STATUS_LABELS[criteria.status]],
    criteria.initial && ["Inicial", criteria.initial],
  ].filter((item): item is [string, string] => !!item);
  const icon = <SearchX aria-hidden="true" className="size-8 text-muted-foreground" />;
  const create = canCreate && (
    <Button asChild variant="outline">
      <Link href="/pacientes/novo">Novo cadastro</Link>
    </Button>
  );
  if (!criteria.search && !filtered)
    return recentOnly ? (
      <Message title="Nenhum cadastro aberto ainda">
        <p>Busque uma pessoa para começar o atendimento.</p>
      </Message>
    ) : (
      <Message title="Nenhum paciente cadastrado">
        <p>Os cadastros de pacientes aparecerão aqui.</p>
        {create}
      </Message>
    );
  return (
    <Message icon={icon} title="Nenhum paciente encontrado">
      <dl className="flex flex-wrap justify-center gap-x-4 gap-y-1">
        {applied.map(([label, value]) => (
          <div key={label} className="flex min-w-0 gap-1">
            <dt>{label}:</dt>
            <dd className="min-w-0 font-medium break-words text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap justify-center gap-2">
        <Button type="button" onClick={onClear}>
          Limpar filtros
        </Button>
        {criteria.search && criteria.status === "active" && (
          <Button type="button" variant="outline" onClick={onIncludeInactive}>
            Procurar também nos inativos
          </Button>
        )}
        {criteria.search && create}
      </div>
      {criteria.search && (
        <p>Para procurar por documento estrangeiro ou pela data de nascimento junto com o nome: {advanced}</p>
      )}
    </Message>
  );
}

function LoadFailure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (error instanceof ProblemError && error.code === "access.forbidden") return <PatientError error={error} />;
  const field = patientFieldErrors(error).find((issue) => issue.path !== "root");
  return (
    <div className="space-y-3 p-4">
      <h2 className="text-base font-semibold">Não foi possível carregar a lista</h2>
      <PatientError error={error} />
      {field && <p className="text-sm text-danger">{field.message}</p>}
      <Button type="button" variant="outline" onClick={onRetry}>
        Tentar novamente
      </Button>
    </div>
  );
}

function LoadingRows() {
  return (
    <div aria-hidden="true" className="divide-y">
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="flex h-15 items-center gap-6 px-4">
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-3/5 motion-reduce:animate-none" />
            <Skeleton className="h-3 w-2/5 motion-reduce:animate-none" />
          </div>
          <Skeleton className="hidden h-4 w-24 motion-reduce:animate-none @min-[40rem]:block" />
          <Skeleton className="h-5 w-16 rounded-full motion-reduce:animate-none" />
        </div>
      ))}
    </div>
  );
}

function InactivateDialog({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone: () => void }) {
  const { data, error, reload } = usePatient(row.id);
  return (
    <PatientDialog
      title="Inativar cadastro"
      description={`${row.displayName}. O cadastro sai das buscas ativas e permanece no histórico. Confira o motivo antes de confirmar.`}
      onClose={onClose}
    >
      {data ? <InactivateForm patient={data} onDone={onDone} /> : <LoadingPatient error={error} reload={reload} />}
    </PatientDialog>
  );
}
