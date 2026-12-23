"use client";
import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { PageHeader } from "@/components/ds/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { isForbidden, NoAccess } from "@/features/admin/components/shared";
import { useFinanceUrl as useUrl } from "@/features/finance/workspace/url";
import { useCursor } from "@/features/purchases/shared";
import { useSession } from "@/lib/session/session-provider";
import { dateTime, ErrorNotice, Field, LoadState, Modal, selectClass, useApplications, useLoad } from "./shared";

type Query = Omit<C.OfficialRecordListQuery, "unitId">;
const counters = [
  ["pending", "Aguardando"],
  ["processing", "Enviando"],
  ["error", "Com erro"],
  ["confirmed", "Concluídos nos ambientes"],
  ["late", "Atrasados"],
] as const;

export function OfficialRecordsPage() {
  const session = useSession();
  // O aviso do sino abre só os atrasados. O "perto do prazo" não tem filtro nesta tela: vem a lista toda, com o total acima.
  const late = useUrl().params.get("prazo") === "atrasadas";
  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title="Envios ao DataSUS (RNDS)"
        description="Prazo para envio à RNDS de 24 horas em salas conectadas e 15 dias nas salas permanentemente sem conexão."
        breadcrumb={[{ label: "Aplicações", href: "/aplicacoes" }, { label: "Envios ao DataSUS" }]}
      />
      {session.activeUnitId && session.permissions.includes("applications.read") ? (
        <Panel key={`${session.user.id}:${session.activeUnitId}:${session.permissions.join()}:${late}`} late={late} />
      ) : (
        <NoAccess />
      )}
    </div>
  );
}
function Panel({ late }: { late: boolean }) {
  const { api, timezone } = useApplications();
  const summary = useLoad(useCallback(() => api.officialRecordSummary(), [api]));
  const [query, setQuery] = useState<Query>(late ? { late: "true" } : {});
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState("");
  const invalidPeriod = !!(query.from && query.to && query.from > query.to);
  if (isForbidden(summary.error)) return <NoAccess />;
  return (
    <div className="min-w-0 space-y-5">
      <p className="text-sm text-muted-foreground">
        {summary.data?.provider === "disabled"
          ? "Envio oficial desativado. A equipe responsável deve conferir a fila e o credenciamento da unidade."
          : summary.data?.provider === "simulated"
            ? "Modo simulado. Nenhum registro sai para a RNDS."
            : "Confira o ambiente de cada envio. Simulações e homologação não comprovam o registro oficial."}
      </p>
      <Loading loading={summary.loading} />
      <LoadState loading={false} error={summary.error} retry={summary.refresh} />
      {!summary.loading && summary.data && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {counters.map(([key, label]) => (
              <Button
                key={key}
                variant="outline"
                className={`h-auto min-h-24 min-w-0 flex-col items-start whitespace-normal p-4 text-left ${key === "late" && summary.data!.late > 0 ? "border-warning text-warning" : ""}`}
                aria-label={`${summary.data![key].toLocaleString("pt-BR")} ${label}`}
                aria-pressed={key === "late" ? !!query.late : query.status === key}
                onClick={() =>
                  setQuery((q) => ({
                    ...q,
                    status: key === "late" ? undefined : key,
                    late: key === "late" ? "true" : undefined,
                  }))
                }
              >
                <span className="text-2xl font-semibold">{summary.data![key].toLocaleString("pt-BR")}</span>
                <span>{label}</span>
              </Button>
            ))}
          </div>
          {summary.data.simulated || summary.data.homologation ? (
            <p className="text-sm">
              Concluídos sem valor oficial · {summary.data.simulated ?? 0} em simulação e{" "}
              {summary.data.homologation ?? 0} em homologação
            </p>
          ) : null}
          {!!(summary.data.dueSoon || summary.data.review || summary.data.late) && (
            <p aria-live="polite" className="rounded-lg border border-warning p-3 text-sm">
              {summary.data.late} em atraso · {summary.data.dueSoon ?? 0} perto do prazo · {summary.data.review ?? 0} a
              conferir. Avise o responsável técnico da unidade.
            </p>
          )}
          {summary.data.oldestUnconfirmedAt && (
            <p className="text-sm">
              Mais antiga sem confirmação: {dateTime(summary.data.oldestUnconfirmedAt, timezone)}
            </p>
          )}
        </>
      )}
      <fieldset className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <legend className="sr-only">Filtros dos envios</legend>
        <Field id="send-status" label="Situação">
          <select
            id="send-status"
            className={selectClass}
            value={query.status ?? ""}
            onChange={(e) => setQuery((q) => ({ ...q, status: (e.target.value || undefined) as Query["status"] }))}
          >
            <option value="">Todas</option>
            {C.OFFICIAL_RECORD_STATUSES.map((s) => (
              <option key={s} value={s}>
                {C.OFFICIAL_RECORD_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </Field>
        <Field id="send-kind" label="Tipo">
          <select
            id="send-kind"
            className={selectClass}
            value={query.kind ?? ""}
            onChange={(e) => setQuery((q) => ({ ...q, kind: (e.target.value || undefined) as Query["kind"] }))}
          >
            <option value="">Todos</option>
            {(["register", "replace", "cancel"] as const).map((k) => (
              <option key={k} value={k}>
                {C.OFFICIAL_RECORD_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </Field>
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <Checkbox
            className="size-6"
            checked={!!query.late}
            onCheckedChange={(checked) => setQuery((q) => ({ ...q, late: checked === true ? "true" : undefined }))}
          />
          Só atrasados
        </label>
        <Field id="send-from" label="Data da aplicação de">
          <Input
            id="send-from"
            type="date"
            value={query.from ?? ""}
            onChange={(e) => setQuery((q) => ({ ...q, from: e.target.value || undefined }))}
          />
        </Field>
        <Field id="send-to" label="Data da aplicação até">
          <Input
            id="send-to"
            type="date"
            value={query.to ?? ""}
            aria-invalid={invalidPeriod}
            aria-describedby={invalidPeriod ? "send-period-error" : undefined}
            onChange={(e) => setQuery((q) => ({ ...q, to: e.target.value || undefined }))}
          />
        </Field>
        <Button variant="outline" className="self-end" onClick={() => setQuery({})}>
          Limpar filtros
        </Button>
      </fieldset>
      <p role="status" className="text-sm text-success">
        {message}
      </p>
      {invalidPeriod ? (
        <p id="send-period-error" role="alert" className="text-danger">
          A data final deve ser igual ou posterior à inicial.
        </p>
      ) : (
        <Records
          key={`${JSON.stringify(query)}:${revision}`}
          query={query}
          onRetried={(result) => {
            setMessage(`${result.retried} voltaram para a fila. ${result.skipped} sem mudança.`);
            summary.refresh();
            setRevision((r) => r + 1);
          }}
        />
      )}
    </div>
  );
}
function Loading({ loading }: { loading: boolean }) {
  return loading ? (
    <div role="status" className="space-y-3">
      <span className="sr-only">Carregando envios…</span>
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-16 w-full" />
      ))}
    </div>
  ) : null;
}
function Records({ query, onRetried }: { query: Query; onRetried: (r: C.OfficialRecordRetryResponse) => void }) {
  const { api, session, timezone } = useApplications();
  const list = useCursor(
    useCallback(
      async (cursor?: string) => {
        const page = await api.officialRecords({ ...query, cursor, limit: 30 });
        return { ...page, items: page.items.map((item) => ({ ...item, id: item.outboxId })) };
      },
      [api, query],
    ),
  );
  const canWrite = session.permissions.includes("applications.write");
  const [selected, setSelected] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const latch = useRef(false);
  const errors = list.items.filter((i) => i.status === "error" && !C.officialRecordNeedsReview(i));
  const select = (row: C.OfficialRecordItem) =>
    canWrite && row.status === "error" && !C.officialRecordNeedsReview(row) ? (
      <Checkbox
        className="size-6"
        aria-label={`Selecionar ${C.OFFICIAL_RECORD_KIND_LABELS[row.kind].toLowerCase()} de ${row.patient.name}, ${dateTime(row.appliedAt, timezone)}`}
        checked={selected.includes(row.outboxId)}
        disabled={!selected.includes(row.outboxId) && selected.length >= 100}
        onCheckedChange={(checked) =>
          setSelected((ids) => (checked === true ? [...ids, row.outboxId] : ids.filter((id) => id !== row.outboxId)))
        }
      />
    ) : null;
  const person = (row: C.OfficialRecordItem) => (
    <Link
      className="inline-flex min-h-6 items-center text-link underline underline-offset-4"
      href={`/pacientes/${row.patient.personId}`}
    >
      {row.patient.name}
    </Link>
  );
  const status = (row: C.OfficialRecordItem) => (
    <div className="space-y-2">
      <p>{C.officialRecordNeedsReview(row) ? "A conferir" : C.officialRecordLabel(row)}</p>
      {row.deadlineAt && !["confirmed", "skipped"].includes(row.status) && (
        <p className="text-sm">
          {row.dueSoon ? "Perto do prazo" : "Prazo"} · {dateTime(row.deadlineAt, timezone)}
        </p>
      )}
      {row.late && (
        <Badge variant="outline" className="border-warning text-warning">
          Atrasado
        </Badge>
      )}
    </div>
  );
  const returned = (row: C.OfficialRecordItem) => (
    <div className="space-y-2 [overflow-wrap:anywhere]">
      {row.lastAttemptAt && <p>Última tentativa · {dateTime(row.lastAttemptAt, timezone)}</p>}
      {row.nextAttemptAt && <p>Próxima tentativa · {dateTime(row.nextAttemptAt, timezone)}</p>}
      {!!row.missing?.length && <p>Conferir com a equipe clínica · {row.missing.join(", ")}</p>}
      {row.externalId && <p>Identificador: {row.externalId}</p>}
      {row.error && (
        <p className="text-danger">
          {row.error.code}: {row.error.message}
        </p>
      )}
      {!row.externalId && !row.error && <span className="text-muted-foreground">Sem retorno</span>}
    </div>
  );
  if (isForbidden(list.error)) return <NoAccess />;
  return (
    <section aria-label="Lista de envios" className="min-w-0 space-y-4">
      <Loading loading={list.busy && !list.items.length} />
      <LoadState loading={false} error={list.error} retry={() => (list.next ? void list.more() : list.reload())} />
      {canWrite && errors.length > 0 && (
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <Checkbox
              className="size-6"
              checked={selected.length > 0 && errors.slice(0, 100).every((i) => selected.includes(i.outboxId))}
              onCheckedChange={(checked) =>
                setSelected(checked === true ? errors.slice(0, 100).map((i) => i.outboxId) : [])
              }
            />
            Selecionar todos com erro na página
          </label>
          <Button
            disabled={!selected.length || busy}
            onClick={() => {
              setError(undefined);
              setConfirm(true);
            }}
          >
            Reprocessar selecionados ({selected.length})
          </Button>
          <p className="text-sm text-muted-foreground">Até 100 envios por vez.</p>
        </div>
      )}
      {!list.busy && !list.error && !list.items.length && <p className="surface p-6">Nenhum envio neste filtro.</p>}
      {!!list.items.length && (
        <>
          <div className="hidden xl:block">
            <Table className="table-fixed [&_td]:whitespace-normal [&_td]:align-top [&_td]:[overflow-wrap:anywhere] [&_th]:whitespace-normal">
              <TableHeader>
                <TableRow>
                  {canWrite && (
                    <TableHead className="w-12">
                      <span className="sr-only">Selecionar</span>
                    </TableHead>
                  )}
                  {["Aplicação", "Pessoa", "Vacina", "Vacinador", "Tipo", "Situação", "Tentativas", "Retorno"].map(
                    (label) => (
                      <TableHead key={label}>{label}</TableHead>
                    ),
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.items.map((row) => (
                  <TableRow key={row.outboxId}>
                    {canWrite && <TableCell>{select(row)}</TableCell>}
                    <TableCell>{dateTime(row.appliedAt, timezone)}</TableCell>
                    <TableCell>{person(row)}</TableCell>
                    <TableCell>{row.vaccine.name}</TableCell>
                    <TableCell>{row.vaccinator.name}</TableCell>
                    <TableCell>{C.OFFICIAL_RECORD_KIND_LABELS[row.kind]}</TableCell>
                    <TableCell>{status(row)}</TableCell>
                    <TableCell>{row.attempts}</TableCell>
                    <TableCell>{returned(row)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="grid min-w-0 gap-4 xl:hidden">
            {list.items.map((row) => (
              <li key={row.outboxId} className="min-w-0">
                <Card>
                  <CardContent className="space-y-3 [overflow-wrap:anywhere]">
                    <div className="flex items-start justify-between gap-3">
                      <h2 className="font-semibold">{person(row)}</h2>
                      {select(row)}
                    </div>
                    <dl className="grid gap-3 text-sm sm:grid-cols-2">
                      {Object.entries({
                        Aplicação: dateTime(row.appliedAt, timezone),
                        Vacina: row.vaccine.name,
                        Vacinador: row.vaccinator.name,
                        Tipo: C.OFFICIAL_RECORD_KIND_LABELS[row.kind],
                        Tentativas: row.attempts,
                      }).map(([label, value]) => (
                        <div key={label}>
                          <dt className="text-muted-foreground">{label}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                      <div>
                        <dt className="text-muted-foreground">Situação</dt>
                        <dd>{status(row)}</dd>
                      </div>
                    </dl>
                    <div className="text-sm">{returned(row)}</div>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        </>
      )}
      {list.next && (
        <Button variant="outline" loading={list.busy} onClick={() => void list.more()}>
          Carregar mais
        </Button>
      )}
      {confirm && (
        <Modal
          title="Reprocessar envios selecionados"
          onClose={() => {
            if (!busy) setConfirm(false);
          }}
        >
          <p>
            {selected.length} envio(s) voltarão para a fila. Confira e corrija os cadastros indicados nos erros antes de
            reprocessar.
          </p>
          <ErrorNotice error={error} />
          <div className="flex flex-wrap gap-3">
            <Button variant="outline" disabled={busy} onClick={() => setConfirm(false)}>
              Cancelar
            </Button>
            <Button
              loading={busy}
              onClick={async () => {
                if (latch.current || !selected.length || selected.length > 100) return;
                latch.current = true;
                setBusy(true);
                setError(undefined);
                try {
                  const result = await api.retryOfficialRecords(selected);
                  setConfirm(false);
                  onRetried(result);
                } catch (cause) {
                  setError(cause);
                } finally {
                  latch.current = false;
                  setBusy(false);
                }
              }}
            >
              Confirmar reprocessamento
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}
