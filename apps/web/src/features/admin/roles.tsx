"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { useCallback, useEffect, useState } from "react";
import { Controller, useWatch, type UseFormSetValue, type Control } from "react-hook-form";
import * as C from "@sl/contracts";
import { StatusBadge } from "@/components/ds/status-badge";
import { DataTable } from "@/components/ds/data-table";
import { Button } from "@/components/ui/button";
import { AdminPage, ContractForm, EditorSheet, LoadState, useAdmin, useLoad } from "./components/shared";
import { PermissionMatrix } from "./components/permission-matrix";
export function RolesPage() {
  return (
    <AdminPage
      title="Papéis e permissões"
      description="Defina o que cada equipe pode acessar na rede e nas unidades."
      permission="admin.roles.manage"
    >
      <RolesContent />
    </AdminPage>
  );
}
function RolesContent() {
  const api = useAdmin();
  const result = useLoad(useCallback(() => api.listRoles(), [api]));
  const [editing, setEditing] = useState<C.Role | "new">();
  return (
    <div className="space-y-5">
      <div className="flex justify-end">
        <Button onClick={() => setEditing("new")}>Novo papel</Button>
      </div>
      <LoadState loading={result.loading} error={result.error} retry={result.refresh} />
      {result.data && (
        <DataTable
          caption="Papéis da rede"
          search={{ placeholder: "Buscar papel por nome" }}
          data={result.data.items}
          pageSize={10}
          columns={[
            { accessorKey: "name", header: "Papel" },
            {
              accessorKey: "scope",
              header: "Escopo",
              cell: ({ row }) => (row.original.scope === "network" ? "Rede" : "Unidade"),
            },
            { accessorKey: "memberCount", header: "Membros" },
            {
              id: "security",
              header: "Características",
              cell: ({ row }) => (
                <div className="flex gap-1">
                  {row.original.requiresMfa && <StatusBadge status="MFA obrigatório" />}
                  {row.original.isSystem && <StatusBadge status="Sistema" />}
                </div>
              ),
            },
            {
              id: "actions",
              header: "Ações",
              cell: ({ row }) => (
                <RecordControls
                  label={row.original.name}
                  edit={{ onSelect: () => setEditing(row.original) }}
                  remove={{
                    effect: "delete",
                    recordName: "este papel",
                    disabledReason: row.original.isSystem
                      ? "Papéis do sistema não podem ser excluídos."
                      : row.original.memberCount > 0
                        ? "Remova os usuários deste papel antes de excluir."
                        : null,
                    onConfirm: async () => {
                      await api.deleteRole(row.original.id);
                      result.refresh();
                    },
                  }}
                />
              ),
            },
          ]}
        />
      )}
      {editing && (
        <EditorSheet title={editing === "new" ? "Novo papel" : "Editar papel"} onClose={() => setEditing(undefined)}>
          <RoleEditor
            role={editing === "new" ? undefined : editing}
            onDone={() => {
              setEditing(undefined);
              result.refresh();
            }}
          />
        </EditorSheet>
      )}
    </div>
  );
}
function NewMatrix({
  control,
  catalog,
  setValue,
}: {
  control: Control<
    C.CreateRoleRequest,
    unknown,
    { name: string; description: string | null; scope: C.RoleScope; permissions: C.PermissionCode[] }
  >;
  catalog: C.Permission[];
  setValue: UseFormSetValue<C.CreateRoleRequest>;
}) {
  const scope = useWatch({ control, name: "scope" });
  const selected = useWatch({ control, name: "permissions" });
  useEffect(() => {
    if (scope === "unit" && selected.some(C.isNetworkOnlyPermission))
      setValue(
        "permissions",
        selected.filter((p) => !C.isNetworkOnlyPermission(p)),
      );
  }, [scope, selected, setValue]);
  return (
    <Controller
      control={control}
      name="permissions"
      render={({ field, fieldState }) => (
        <PermissionMatrix
          catalog={catalog}
          scope={scope}
          value={field.value}
          onChange={field.onChange}
          error={fieldState.error?.message}
        />
      )}
    />
  );
}
function RoleForm({ role, catalog, onDone }: { role?: C.Role; catalog: C.Permission[]; onDone: () => void }) {
  const api = useAdmin();
  if (role)
    return (
      <>
        <p className="text-sm text-muted-foreground">
          Escopo: {role.scope === "network" ? "Rede" : "Unidade"} · não editável.{" "}
          {role.isSystem
            ? "O nome e a descrição deste papel do sistema são protegidos."
            : "A exclusão só é permitida sem membros."}
        </p>
        <ContractForm
          schema={C.UpdateRoleRequestSchema}
          defaults={
            role.isSystem
              ? { permissions: role.permissions }
              : { name: role.name, description: role.description, permissions: role.permissions }
          }
          fields={
            role.isSystem
              ? []
              : [
                  { name: "name", label: "Nome do papel" },
                  { name: "description", label: "Descrição (opcional)" },
                ]
          }
          submit={(value) => api.updateRole(role.id, value)}
          onSuccess={onDone}
        >
          {(form) => (
            <>
              <p className="font-medium">{role.isSystem ? role.name : "Permissões"}</p>
              <Controller
                control={form.control}
                name="permissions"
                render={({ field, fieldState }) => (
                  <PermissionMatrix
                    catalog={catalog}
                    scope={role.scope}
                    value={field.value ?? []}
                    onChange={field.onChange}
                    error={fieldState.error?.message}
                  />
                )}
              />
            </>
          )}
        </ContractForm>
      </>
    );
  return (
    <ContractForm
      schema={C.CreateRoleRequestSchema}
      defaults={{ name: "", description: "", scope: "unit", permissions: [] }}
      fields={[
        { name: "name", label: "Nome do papel" },
        { name: "description", label: "Descrição (opcional)" },
        {
          name: "scope",
          label: "Escopo",
          options: [
            { value: "unit", label: "Unidade" },
            { value: "network", label: "Rede" },
          ],
        },
      ]}
      submit={api.createRole}
      submitLabel="Criar papel"
      onSuccess={onDone}
    >
      {(form) => <NewMatrix control={form.control} catalog={catalog} setValue={form.setValue} />}
    </ContractForm>
  );
}

function RoleEditor({ role, onDone }: { role?: C.Role; onDone: () => void }) {
  const api = useAdmin();
  const catalog = useLoad(useCallback(() => api.listPermissions(), [api]));
  return (
    <>
      <LoadState loading={catalog.loading} error={catalog.error} retry={catalog.refresh} />
      {catalog.data && <RoleForm role={role} catalog={catalog.data.items} onDone={onDone} />}
    </>
  );
}
