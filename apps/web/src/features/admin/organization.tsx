"use client";
import { TenantLimitNotice, withLimitMessage } from "./limits/notice";
import { RecordControls } from "@/components/ds/record-controls";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import * as C from "@sl/contracts";
import type { FieldValues, Path, UseFormReturn } from "react-hook-form";
import { FormField } from "@/components/ds/form-field";
import { CepLookupField, useCepLookup } from "@/features/addresses/cep-lookup";
import { DataTable } from "@/components/ds/data-table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ds/status-badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { useSession } from "@/lib/session/session-provider";
import {
  type FieldSpec,
  selectClass,
  AdminPage,
  ConfirmAction,
  ContractForm,
  EditorSheet,
  FilterSelect,
  LoadState,
  useAdmin,
  useCursor,
  useLoad,
} from "./components/shared";
import { ReceitaCard } from "./components/receita-card";
import { unitAddressLine } from "./components/organization-address";
const situation = [
  { value: "active", label: "Ativo" },
  { value: "inactive", label: "Desativado" },
];
export function OrganizationPage() {
  return (
    <AdminPage
      title="Unidades e CNPJs"
      description="Organize as pessoas jurídicas e os locais de atendimento da rede."
      permission="admin.units.manage"
    >
      <Tabs defaultValue="units">
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="units">Unidades</TabsTrigger>
          <TabsTrigger value="entities">Pessoas jurídicas (CNPJ)</TabsTrigger>
        </TabsList>
        <TabsContent value="units">
          <OrganizationList kind="units" />
        </TabsContent>
        <TabsContent value="entities">
          <OrganizationList kind="entities" />
        </TabsContent>
      </Tabs>
    </AdminPage>
  );
}
function OrganizationList({ kind }: { kind: "units" | "entities" }) {
  const [revision, setRevision] = useState(0);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [entity, setEntity] = useState("");
  const [editing, setEditing] = useState<C.Unit | C.LegalEntity | "new">();
  const api = useAdmin();
  // (ADR-0066) `?unidade=` abre a edição dela: o Envio ao DATASUS traz direto ao CNES que falta.
  const wanted = useSearchParams().get("unidade");
  useEffect(() => {
    if (kind !== "units" || !C.UuidSchema.safeParse(wanted).success) return;
    let live = true;
    api.getUnit(wanted!).then(
      (unit) => live && setEditing((current) => current ?? unit),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, kind, wanted]);
  const options = useLoad(
    useCallback(async () => {
      const items: C.LegalEntity[] = [];
      let cursor: string | undefined;
      do {
        const page = await api.listLegalEntities({ limit: 100, cursor });
        items.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return items;
    }, [api]),
  );
  return (
    <div className="space-y-5 pt-4">
      {kind === "units" && <TenantLimitNotice key={revision} kind="units" />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Cadastros da rede</p>
        <Button onClick={() => setEditing("new")}>{kind === "units" ? "Nova unidade" : "Novo CNPJ"}</Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="space-y-2 text-sm">
          <span>Buscar cadastros</span>
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={
              kind === "units" ? "Buscar unidade por nome ou código" : "Buscar pessoa jurídica por nome ou CNPJ"
            }
          />
        </label>
        <FilterSelect label="Situação" value={status} onChange={setStatus} options={situation} />
        {kind === "units" && (
          <FilterSelect
            label="Pessoa jurídica"
            value={entity}
            onChange={setEntity}
            options={(options.data ?? []).map((e) => ({ value: e.id, label: e.tradeName ?? e.corporateName }))}
          />
        )}
      </div>
      <OrganizationResults
        key={`${q}|${status}|${entity}|${revision}`}
        kind={kind}
        q={q}
        status={status as C.ActiveStatus | ""}
        entity={entity}
        onEdit={setEditing}
      />
      {editing && (
        <EditorSheet
          title={
            kind === "units"
              ? editing === "new"
                ? "Nova unidade"
                : "Editar unidade"
              : editing === "new"
                ? "Novo CNPJ"
                : "Editar CNPJ"
          }
          onClose={() => setEditing(undefined)}
        >
          {kind === "units" ? (
            <UnitForm
              unit={editing === "new" ? undefined : (editing as C.Unit)}
              focusCnes={editing !== "new" && editing.id === wanted}
              entities={options.data ?? []}
              onDone={() => {
                setEditing(undefined);
                setRevision((v) => v + 1);
                options.refresh();
              }}
            />
          ) : (
            <EntityForm
              entity={editing === "new" ? undefined : (editing as C.LegalEntity)}
              onRefreshed={() => {
                setRevision((v) => v + 1);
                options.refresh();
              }}
              onDone={() => {
                setEditing(undefined);
                setRevision((v) => v + 1);
                options.refresh();
              }}
            />
          )}
        </EditorSheet>
      )}
      {/* A conclusão remonta a consulta sem armazenar dados na URL. */}
    </div>
  );
}
function OrganizationResults({
  kind,
  q,
  status,
  entity,
  onEdit,
}: {
  kind: "units" | "entities";
  q: string;
  status: C.ActiveStatus | "";
  entity: string;
  onEdit: (value: C.Unit | C.LegalEntity) => void;
}) {
  const api = useAdmin();
  const load = useCallback(
    async (cursor?: string) =>
      kind === "units"
        ? api.listUnits({ q, status: status || undefined, legalEntityId: entity || undefined, cursor, limit: 10 })
        : api.listLegalEntities({ q, status: status || undefined, cursor, limit: 10 }),
    [api, kind, q, status, entity],
  );
  const result = useCursor<C.Unit | C.LegalEntity>(load);
  return (
    <>
      <LoadState loading={result.loading && !result.data} error={result.error} retry={result.refresh} />
      {result.data && (
        <>
          <DataTable
            caption={kind === "units" ? "Unidades cadastradas" : "Pessoas jurídicas cadastradas"}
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
                id: "name",
                header: "Nome",
                accessorFn: (row) => ("name" in row ? row.name : row.corporateName),
                cell: ({ row }) => (
                  <div>
                    <p className="font-medium">
                      {"name" in row.original ? row.original.name : row.original.corporateName}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {"city" in row.original ? `${row.original.city} / ${row.original.uf}` : row.original.tradeName}
                    </p>
                    {"address" in row.original && (
                      <p className="text-xs text-muted-foreground">{unitAddressLine(row.original)}</p>
                    )}
                  </div>
                ),
              },
              {
                id: "document",
                header: kind === "units" ? "Código / CNPJ" : "CNPJ",
                accessorFn: (row) => ("code" in row ? row.code : C.formatCnpj(row.cnpj)),
                cell: ({ row }) =>
                  "code" in row.original ? (
                    <div>
                      {row.original.code}
                      <p className="max-w-64 truncate text-xs text-muted-foreground">{row.original.legalEntityName}</p>
                    </div>
                  ) : (
                    C.formatCnpj(row.original.cnpj)
                  ),
              },
              ...(kind === "entities"
                ? [
                    {
                      id: "count",
                      header: "Unidades",
                      accessorFn: (row: C.Unit | C.LegalEntity) => ("unitCount" in row ? row.unitCount : 0),
                    },
                  ]
                : []),
              {
                accessorKey: "status",
                header: "Situação",
                cell: ({ row }) => <StatusBadge status={row.original.status === "active" ? "Ativo" : "Desativado"} />,
              },
              {
                id: "actions",
                header: "Ações",
                cell: ({ row }) => (
                  <div className="flex gap-2">
                    <RecordControls
                      label={"name" in row.original ? row.original.name : row.original.corporateName}
                      edit={{ onSelect: () => onEdit(row.original) }}
                      remove={{
                        effect: "deactivate",
                        recordName: "este cadastro",
                        disabledReason: row.original.status !== "active" ? "Este cadastro já está inativo." : null,
                        onConfirm: async () => {
                          if (kind === "units") await api.setUnitStatus(row.original.id, "inactive");
                          else await api.setLegalEntityStatus(row.original.id, "inactive");
                          result.refresh();
                        },
                      }}
                    />
                    {row.original.status !== "active" && (
                      <ConfirmAction
                        label="Reativar"
                        description={`Confirme a alteração de situação de ${"name" in row.original ? row.original.name : row.original.corporateName}.`}
                        action={() =>
                          kind === "units"
                            ? withLimitMessage(
                                api.setUnitStatus(
                                  row.original.id,
                                  row.original.status === "active" ? "inactive" : "active",
                                ),
                              )
                            : api.setLegalEntityStatus(
                                row.original.id,
                                row.original.status === "active" ? "inactive" : "active",
                              )
                        }
                        onDone={result.refresh}
                      />
                    )}
                  </div>
                ),
              },
            ]}
          />
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={() => {
                result.first();
                result.refresh();
              }}
            >
              Atualizar lista
            </Button>
          </div>
        </>
      )}
    </>
  );
}
function EntityForm({
  entity,
  onDone,
  onRefreshed,
}: {
  entity?: C.LegalEntity;
  onDone: () => void;
  onRefreshed: () => void;
}) {
  const api = useAdmin();
  const [updated, setUpdated] = useState<C.LegalEntity>();
  const current = updated ?? entity;
  const receitaHint = (field: "corporateName" | "tradeName") =>
    current?.receita && current.receita[field] !== current[field]
      ? `Na Receita: ${current.receita[field] ?? "Não informado"}`
      : undefined;
  const fields = [
    {
      name: "cnpj" as const,
      label: "CNPJ",
      help: "Aceita números e letras. Não pode ser alterado após o cadastro.",
      disabled: !!entity,
      format: C.formatCnpj,
    },
    { name: "corporateName" as const, label: "Razão social" },
    { name: "tradeName" as const, label: "Nome fantasia (opcional)" },
  ];
  return entity ? (
    <>
      <p className="rounded-lg bg-muted p-3 text-sm">CNPJ: {C.formatCnpj(entity.cnpj)} · não editável</p>
      <ContractForm
        schema={C.UpdateLegalEntityRequestSchema}
        defaults={{ corporateName: entity.corporateName, tradeName: entity.tradeName ?? "" }}
        fields={[
          { name: "corporateName", label: "Razão social", help: receitaHint("corporateName") },
          { name: "tradeName", label: "Nome fantasia (opcional)", help: receitaHint("tradeName") },
        ]}
        submit={(value) => api.updateLegalEntity(entity.id, value)}
        onSuccess={onDone}
      />
      <ReceitaCard
        entity={current!}
        onUpdated={(value) => {
          setUpdated(value);
          onRefreshed();
        }}
      />
    </>
  ) : (
    <ContractForm
      schema={C.CreateLegalEntityRequestSchema}
      defaults={{ cnpj: "", corporateName: "", tradeName: "" }}
      fields={fields}
      submit={api.createLegalEntity}
      onSuccess={onDone}
    />
  );
}
function UnitForm({
  unit,
  focusCnes = false,
  entities,
  onDone,
}: {
  unit?: C.Unit;
  focusCnes?: boolean;
  entities: C.LegalEntity[];
  onDone: () => void;
}) {
  const api = useAdmin();
  const session = useSession();
  const fields = [
    { name: "name" as const, label: "Nome da unidade" },
    { name: "code" as const, label: "Código" },
  ];
  const details = [
    { name: "street" as const, label: "Logradouro (opcional)" },
    { name: "number" as const, label: "Número (opcional)" },
    { name: "complement" as const, label: "Complemento (opcional)" },
    { name: "district" as const, label: "Bairro (opcional)" },
    { name: "city" as const, label: "Cidade" },
    { name: "uf" as const, label: "UF", options: C.UF_CODES.map((value) => ({ value, label: value })) },
    {
      name: "timezone" as const,
      label: "Fuso horário",
      options: C.BR_TIMEZONES.map((value) => ({ value, label: value })),
    },
    { name: "cnes" as const, label: "CNES (opcional)" },
  ];
  return unit ? (
    <>
      <p className="rounded-lg bg-muted p-3 text-sm">CNPJ: {unit.legalEntityName} · não editável</p>
      <p className="text-sm">{unitAddressLine(unit)}</p>
      <ContractForm
        schema={C.UpdateUnitRequestSchema}
        defaults={{ ...unit, ...unit.address, postalCode: C.formatCep(unit.address.postalCode ?? "") }}
        fields={fields}
        submit={(value) => api.updateUnit(unit.id, value)}
        onSuccess={onDone}
      >
        {(form) => {
          const address = entities.find((e) => e.id === unit.legalEntityId)?.receita?.address;
          return (
            <UnitDetails form={form} fields={details} focusCnes={focusCnes}>
              {(cancelLookup) =>
                address && (
                  <CopyEntityAddress
                    onCopy={() => {
                      cancelLookup();
                      for (const key of unitAddressFields) {
                        form.setValue(
                          key,
                          key === "postalCode" ? C.formatCep(address[key] ?? "") : (address[key] ?? ""),
                          {
                            shouldDirty: true,
                            shouldValidate: true,
                          },
                        );
                      }
                      if (!form.getValues("city")?.trim() && address.city)
                        form.setValue("city", address.city, { shouldDirty: true, shouldValidate: true });
                      if (!form.getValues("uf") && address.uf)
                        form.setValue("uf", address.uf, { shouldDirty: true, shouldValidate: true });
                    }}
                  />
                )
              }
            </UnitDetails>
          );
        }}
      </ContractForm>
    </>
  ) : (
    <ContractForm
      schema={C.CreateUnitRequestSchema}
      defaults={{
        name: "",
        code: "",
        city: "",
        uf: C.UfSchema.parse(session.units[0]?.uf ?? "AL"),
        timezone: "America/Maceio",
        legalEntityId: "",
        cnes: "",
        postalCode: "",
        street: "",
        number: "",
        complement: "",
        district: "",
      }}
      fields={[
        {
          name: "legalEntityId",
          label: "Pessoa jurídica (CNPJ)",
          options: entities.map((e) => ({
            value: e.id,
            label: `${C.formatCnpj(e.cnpj)} · ${e.tradeName ?? e.corporateName}${e.status === "inactive" ? " (desativado)" : ""}`,
          })),
        },
        ...fields,
      ]}
      submit={(value) => withLimitMessage(api.createUnit(value))}
      onSuccess={onDone}
    >
      {(form) => {
        const address = entities.find((e) => e.id === form.watch("legalEntityId"))?.receita?.address;
        return (
          <UnitDetails form={form} fields={details}>
            {(cancelLookup) =>
              address && (
                <CopyEntityAddress
                  onCopy={() => {
                    cancelLookup();
                    for (const key of unitAddressFields) {
                      form.setValue(
                        key,
                        key === "postalCode" ? C.formatCep(address[key] ?? "") : (address[key] ?? ""),
                        {
                          shouldDirty: true,
                          shouldValidate: true,
                        },
                      );
                    }
                    if (!form.getValues("city").trim() && address.city)
                      form.setValue("city", address.city, { shouldDirty: true, shouldValidate: true });
                    if (!form.getValues("uf") && address.uf)
                      form.setValue("uf", address.uf, { shouldDirty: true, shouldValidate: true });
                  }}
                />
              )
            }
          </UnitDetails>
        );
      }}
    </ContractForm>
  );
}

function UnitDetails<T extends FieldValues, O extends FieldValues>({
  form,
  fields,
  focusCnes = false,
  children,
}: {
  form: UseFormReturn<T, unknown, O>;
  fields: FieldSpec<T>[];
  /** (ADR-0066) Quem vem do Envio ao DATASUS chega com o CNES em foco. */
  focusCnes?: boolean;
  children: (cancelLookup: () => void) => React.ReactNode;
}) {
  const lookup = useCepLookup(form);
  const { setFocus } = form;
  useEffect(() => {
    if (!focusCnes) return;
    // Depois do foco inicial da janela, que vai para o primeiro campo.
    const frame = requestAnimationFrame(() => setFocus("cnes" as Path<T>));
    return () => cancelAnimationFrame(frame);
  }, [focusCnes, setFocus]);
  return (
    <div className="min-w-0 space-y-5">
      <CepLookupField form={form} lookup={lookup} label="CEP (opcional)" />
      {fields.map((spec) => (
        <FormField key={spec.name} control={form.control} name={spec.name} label={spec.label}>
          {(field, a11y) =>
            spec.options ? (
              <select {...field} {...a11y} value={String(field.value ?? "")} className={selectClass}>
                <option value="">Selecione</option>
                {spec.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : (
              <Input {...field} {...a11y} value={String(field.value ?? "")} />
            )
          }
        </FormField>
      ))}
      <label className="flex items-start gap-3 rounded-lg border p-3 text-sm">
        <input className="mt-1 size-4 shrink-0" type="checkbox" {...form.register("rndsOffline" as Path<T>)} />
        <span>
          Sala permanentemente sem conectividade
          <span className="block text-muted-foreground">
            Prazo da RNDS de 15 dias para as próximas aplicações nesta unidade. Mantenha desmarcado para salas
            conectadas, mesmo durante quedas de internet. Prazo de 24 horas.
          </span>
        </span>
      </label>
      {children(lookup.cancel)}
    </div>
  );
}

const unitAddressFields = ["postalCode", "street", "number", "complement", "district"] as const;

function CopyEntityAddress({ onCopy }: { onCopy: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          onCopy();
          setCopied(true);
        }}
      >
        Usar o endereço do CNPJ
      </Button>
      <p className="text-sm text-muted-foreground">
        Confira o endereço antes de salvar. Cada unidade pode ter um endereço diferente.
      </p>
      <p role="status">{copied ? "Endereço preenchido. Confira e ajuste os campos, se necessário." : ""}</p>
    </div>
  );
}
