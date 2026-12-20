"use client";
import { useCallback, useState } from "react";
import { Controller } from "react-hook-form";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { DataTable } from "@/components/ds/data-table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/ds/form-field";
import {
  AdminPage,
  ContractForm,
  EditorSheet,
  LoadState,
  dateTime,
  selectClass,
  useAdmin,
  useCursor,
  useLoad,
} from "./components/shared";
import { describeChanges } from "./audit-changes";
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));
/** Detalhes gravados com o evento, com rótulos em português (dados sensíveis já mascarados pela API). */
function AuditChanges({ changes, entityType }: Pick<C.AuditEvent, "changes" | "entityType">) {
  const { units } = useSession();
  const catalog = ["vaccine", "vaccine_product", "vaccine_sheet"].includes(entityType ?? "");
  const rows = describeChanges(changes, { units, catalog });
  return (
    <section aria-labelledby="audit-changes" className="space-y-3">
      <h3 id="audit-changes" className="font-semibold">
        Detalhes registrados
      </h3>
      {rows.length ? (
        <dl className="grid gap-3 rounded-lg bg-muted p-4 text-sm">
          {rows.map((row, index) => (
            <div key={`${row.label}-${index}`}>
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="break-words font-medium">{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">Nenhum detalhe registrado.</p>
      )}
      <p className="text-xs text-muted-foreground">Senhas, códigos e e-mails nunca aparecem por inteiro.</p>
    </section>
  );
}
type InitialFilters = { entityType?: string; entityId?: string };
export function auditInitialFilters(input: InitialFilters): C.AuditEventListQuery {
  const type = C.AuditEntityTypeSchema.safeParse(input.entityType);
  const id = C.UuidSchema.safeParse(input.entityId);
  return { ...(type.success ? { entityType: type.data } : {}), ...(id.success ? { entityId: id.data } : {}) };
}
export function AuditPage({ initialFilters = {} }: { initialFilters?: InitialFilters }) {
  return (
    <AdminPage
      title="Auditoria"
      description="Consulte o histórico de ações e alterações da rede. Os registros são somente leitura."
      permission="admin.audit.read"
    >
      <AuditContent key={JSON.stringify(initialFilters)} initialFilters={initialFilters} />
    </AdminPage>
  );
}
function AuditContent({ initialFilters }: { initialFilters: InitialFilters }) {
  const api = useAdmin();
  const session = useSession();
  const [query, setQuery] = useState<C.AuditEventListQuery>(() => auditInitialFilters(initialFilters));
  const [authorSearch, setAuthorSearch] = useState("");
  const authors = useLoad(useCallback(() => api.userOptions({ q: authorSearch, limit: 50 }), [api, authorSearch]));
  return (
    <div className="space-y-5">
      <section className="surface space-y-4 p-5">
        <h2 className="font-semibold">Filtrar eventos</h2>
        <ContractForm
          schema={C.AuditEventListQuerySchema}
          defaults={query}
          fields={[]}
          submitLabel="Aplicar filtros"
          submit={async (values) => {
            if (values.entityId && !C.UuidSchema.safeParse(values.entityId).success) {
              const { ProblemError, problemFromCode } = await import("@/lib/api/problem");
              throw new ProblemError(
                problemFromCode("validation_failed", {
                  errors: [{ path: "entityId", message: "Informe um UUID válido para o registro" }],
                }),
              );
            }
            const normalized = { ...values, ...(values.from && !values.to ? { to: new Date().toISOString() } : {}) };
            const check = C.AuditEventListQuerySchema.safeParse(normalized);
            if (!check.success) {
              const { ProblemError, problemFromCode } = await import("@/lib/api/problem");
              throw new ProblemError(
                problemFromCode("validation_failed", {
                  errors: check.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
                }),
              );
            }
            setQuery(normalized);
          }}
        >
          {(form) => (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {(
                [
                  { name: "action", label: "Ação", options: options(C.AUDIT_ACTION_LABELS) },
                  { name: "outcome", label: "Resultado", options: options(C.AUDIT_OUTCOME_LABELS) },
                  {
                    name: "unitId",
                    label: "Unidade",
                    options: session.units.map((u) => ({ value: u.id, label: u.name })),
                  },
                  { name: "entityType", label: "Tipo de entidade", options: options(C.AUDIT_ENTITY_TYPE_LABELS) },
                ] as const
              ).map((spec) => (
                <FormField key={spec.name} control={form.control} name={spec.name} label={spec.label}>
                  {(field, a11y) => (
                    <select
                      {...field}
                      {...a11y}
                      value={String(field.value ?? "")}
                      onChange={(e) => field.onChange(e.target.value || undefined)}
                      className={selectClass}
                    >
                      <option value="">Todos</option>
                      {spec.options.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  )}
                </FormField>
              ))}
              <FormField control={form.control} name="entityId" label="Registro" help="Identificador UUID do registro">
                {(field, a11y) => (
                  <Input
                    {...field}
                    {...a11y}
                    value={String(field.value ?? "")}
                    onChange={(e) => field.onChange(e.target.value.trim() || undefined)}
                  />
                )}
              </FormField>
              <label className="space-y-2 text-sm">
                <span>Buscar autor</span>
                <Input
                  value={authorSearch}
                  onChange={(e) => setAuthorSearch(e.target.value)}
                  placeholder="Nome ou e-mail"
                />
              </label>
              <FormField control={form.control} name="actorUserId" label="Autor">
                {(field, a11y) => (
                  <select
                    {...field}
                    {...a11y}
                    className={selectClass}
                    value={String(field.value ?? "")}
                    onChange={(e) => field.onChange(e.target.value || undefined)}
                  >
                    <option value="">Todos</option>
                    {authors.data?.items.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                )}
              </FormField>
              {(["from", "to"] as const).map((name) => (
                <Controller
                  key={name}
                  control={form.control}
                  name={name}
                  render={({ field, fieldState }) => (
                    <div className="space-y-2 text-sm">
                      <label htmlFor={`audit-${name}`}>{name === "from" ? "De" : "Até"}</label>
                      <Input
                        type="date"
                        id={`audit-${name}`}
                        aria-describedby={`audit-${name}-help`}
                        name={field.name}
                        ref={field.ref}
                        value={field.value ? new Intl.DateTimeFormat("sv-SE").format(new Date(field.value)) : ""}
                        aria-invalid={!!fieldState.error}
                        onChange={(e) =>
                          field.onChange(
                            e.target.value
                              ? new Date(`${e.target.value}T${name === "from" ? "00:00:00" : "23:59:59"}`).toISOString()
                              : undefined,
                          )
                        }
                      />
                      <span id={`audit-${name}-help`} className="text-xs text-muted-foreground">
                        Período máximo de 366 dias.
                      </span>
                    </div>
                  )}
                />
              ))}
              <div className="flex items-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    form.reset({});
                    setQuery({});
                    setAuthorSearch("");
                  }}
                >
                  Limpar filtros
                </Button>
              </div>
            </div>
          )}
        </ContractForm>
      </section>
      <AuditResults key={JSON.stringify(query)} query={query} />
    </div>
  );
}
function AuditResults({ query }: { query: C.AuditEventListQuery }) {
  const api = useAdmin();
  const result = useCursor(
    useCallback((cursor?: string) => api.listAuditEvents({ ...query, cursor, limit: 10 }), [api, query]),
  );
  const [selected, setSelected] = useState<C.AuditEvent>();
  return (
    <>
      <LoadState loading={result.loading && !result.data} error={result.error} retry={result.refresh} />
      {result.data && (
        <DataTable
          caption="Eventos de auditoria"
          data={result.data.items}
          search={false}
          loading={result.loading}
          pagination={{
            mode: "cursor",
            hasNext: !!result.data.nextCursor,
            onNext: result.next,
            hasPrevious: result.hasPrevious,
            onPrevious: result.previous,
            pageLabel: `Página ${result.page}`,
          }}
          columns={[
            {
              accessorKey: "occurredAt",
              header: "Data e hora",
              cell: ({ row }) => dateTime(row.original.occurredAt),
            },
            {
              accessorKey: "action",
              header: "Ação",
              cell: ({ row }) => (
                <div className="space-y-1">
                  <Button variant="link" onClick={() => setSelected(row.original)}>
                    {C.AUDIT_ACTION_LABELS[row.original.action]}
                  </Button>
                  {row.original.action === "patient.usage_limit_reached" && (
                    <p className="rounded-lg border border-warning/40 bg-warning-soft p-2 text-sm text-warning">
                      <strong className="mr-2 rounded border px-2 py-1">Limite atingido</strong>Ação recusada por limite
                      de uso de pacientes.
                    </p>
                  )}
                </div>
              ),
            },
            { id: "actor", header: "Autor", accessorFn: (e) => e.actor?.name ?? "Sistema" },
            {
              accessorKey: "outcome",
              header: "Resultado",
              cell: ({ row }) => C.AUDIT_OUTCOME_LABELS[row.original.outcome],
            },
            { accessorKey: "unitName", header: "Unidade", cell: ({ row }) => row.original.unitName ?? "Rede" },
            {
              accessorKey: "entityLabel",
              header: "Alvo",
              cell: ({ row }) =>
                row.original.entityLabel ?? (row.original.entityType === "patient" ? "Paciente" : "Não informado"),
            },
          ]}
        />
      )}
      {selected && (
        <EditorSheet
          title="Detalhes do evento"
          description={C.AUDIT_ACTION_LABELS[selected.action]}
          onClose={() => setSelected(undefined)}
        >
          <dl className="grid gap-3 text-sm">
            {[
              ["Data e hora", dateTime(selected.occurredAt)],
              ["Autor", selected.actor?.name ?? "Sistema"],
              ["Resultado", C.AUDIT_OUTCOME_LABELS[selected.outcome]],
              ["Unidade", selected.unitName ?? "Rede"],
              ["Alvo", selected.entityLabel ?? "Não informado"],
              ["IP parcial", selected.ipHint ?? "Não informado"],
              ["Identificador da requisição", selected.requestId ?? "Não informado"],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="break-all font-medium">{value}</dd>
              </div>
            ))}
          </dl>
          <AuditChanges changes={selected.changes} entityType={selected.entityType} />
        </EditorSheet>
      )}
    </>
  );
}
