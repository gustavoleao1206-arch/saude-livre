"use client";
import { TenantLimitNotice, withLimitMessage } from "./limits/notice";
import { RecordControls } from "@/components/ds/record-controls";
import Link from "next/link";
import { ProfessionalRegistry } from "@/features/applications/professional-registry";
import { useCallback, useRef, useState } from "react";
import { Controller } from "react-hook-form";
import * as C from "@sl/contracts";
import { useRouter, useSearchParams } from "next/navigation";
import { useSession } from "@/lib/session/session-provider";
import { DataTable } from "@/components/ds/data-table";
import { StatusBadge } from "@/components/ds/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AdminPage,
  ConfirmAction,
  ContractForm,
  EditorSheet,
  FilterSelect,
  LoadState,
  dateTime,
  useAdmin,
  useCursor,
  useLoad,
} from "./components/shared";
import { MembershipEditor } from "./components/memberships";
import { TemporaryPasswordDialog } from "./components/temporary-password";
const userFields = [
  { name: "name" as const, label: "Nome completo" },
  { name: "email" as const, label: "E-mail", type: "email" },
];
/** Situação do MFA: "pendente" só quando algum papel o exige e ele ainda não foi cadastrado. */
export function mfaStatus(user: Pick<C.User, "mfaEnrolled" | "mfaRequired">) {
  if (user.mfaEnrolled) return "MFA ativo" as const;
  return user.mfaRequired ? ("MFA pendente" as const) : ("MFA opcional" as const);
}
export function UserBadges({ user }: { user: C.User }) {
  return (
    <div className="flex max-w-72 flex-wrap gap-1 whitespace-normal">
      <StatusBadge status={user.status === "active" ? "Ativo" : "Desativado"} />
      {user.mustChangePassword && <StatusBadge status="Troca de senha pendente" />}
      <StatusBadge status={mfaStatus(user)} />
      {user.mfaRequired && <StatusBadge status="MFA obrigatório" />}
      {user.lockedUntil && (
        <span className="inline-flex flex-wrap items-center gap-1 text-xs">
          <StatusBadge status="Bloqueado" /> até {dateTime(user.lockedUntil)}
        </span>
      )}
    </div>
  );
}
export function UsersPage() {
  return (
    <AdminPage
      title="Usuários"
      description="Gerencie os acessos da equipe e entregue as senhas provisórias pessoalmente."
      permission="admin.users.manage"
    >
      <UsersContent />
    </AdminPage>
  );
}
function UsersContent() {
  const api = useAdmin();
  const session = useSession();
  const params = useSearchParams();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [unitId, setUnitId] = useState("");
  const [roleId, setRoleId] = useState("");
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<C.TemporaryPassword>();
  const [revision, setRevision] = useState(0);
  const roles = useLoad(
    useCallback(async () => {
      // Uma chamada para a rede e todas as unidades da sessão (lote de papéis concedíveis).
      const lists = await api.assignableRolesByUnit([null, ...session.units.map((u) => u.id)]);
      return [...new Map(lists.items.flatMap((l) => l.roles).map((r) => [r.id, r])).values()];
    }, [api, session.units]),
  );
  const profile =
    process.env.NODE_ENV !== "production" && params.get("profile")
      ? `?profile=${encodeURIComponent(params.get("profile")!)}`
      : "";
  return (
    <div className="space-y-5">
      <TenantLimitNotice key={revision} kind="activeUsers" />
      <div className="flex justify-end">
        <Button id="admin-new-user" onClick={() => setCreating(true)}>
          Novo usuário
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <label className="space-y-2 text-sm">
          <span>Buscar usuários</span>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nome ou e-mail" />
        </label>
        <FilterSelect
          label="Situação"
          value={status}
          onChange={setStatus}
          options={[
            { value: "active", label: "Ativo" },
            { value: "disabled", label: "Desativado" },
          ]}
        />
        <FilterSelect
          label="Unidade"
          value={unitId}
          onChange={setUnitId}
          options={session.units.map((u) => ({ value: u.id, label: u.name }))}
        />
        <FilterSelect
          label="Papel"
          value={roleId}
          onChange={setRoleId}
          options={(roles.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
        />
      </div>
      <UsersResults
        key={`${q}|${status}|${unitId}|${roleId}|${revision}`}
        query={{
          q,
          status: (status as C.UserStatus) || undefined,
          unitId: unitId || undefined,
          roleId: roleId || undefined,
        }}
        profile={profile}
      />
      {creating && (
        <EditorSheet
          title="Novo usuário"
          description="Após o cadastro, a senha provisória será exibida uma única vez. Não há envio de e-mail."
          onClose={() => setCreating(false)}
        >
          <ContractForm
            schema={C.CreateUserRequestSchema}
            defaults={{ name: "", email: "", memberships: [{ roleId: "", unitId: "" }] }}
            fields={userFields}
            submitLabel="Criar usuário"
            submit={async (value) => {
              const response = await withLimitMessage(api.createUser(value));
              setCreating(false);
              setSecret(response.credentials);
              setRevision((v) => v + 1);
            }}
          >
            {(form) => (
              <Controller
                control={form.control}
                name="memberships"
                render={({ field }) => (
                  <MembershipEditor
                    value={field.value}
                    onChange={field.onChange}
                    errors={form.formState.errors.memberships}
                  />
                )}
              />
            )}
          </ContractForm>
        </EditorSheet>
      )}
      {secret && (
        <TemporaryPasswordDialog
          returnFocusId="admin-new-user"
          credentials={secret}
          onClose={() => setSecret(undefined)}
        />
      )}
    </div>
  );
}
function UsersResults({ query, profile }: { query: C.UserListQuery; profile: string }) {
  const api = useAdmin();
  const { q, status, unitId, roleId } = query;
  const router = useRouter();
  const result = useCursor(
    useCallback(
      (cursor?: string) => api.listUsers({ q, status, unitId, roleId, cursor, limit: 10 }),
      [api, q, status, unitId, roleId],
    ),
  );
  return (
    <>
      <LoadState loading={result.loading && !result.data} error={result.error} retry={result.refresh} />
      {result.data && (
        <DataTable
          caption="Usuários da rede"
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
              accessorKey: "name",
              header: "Usuário",
              cell: ({ row }) => (
                <div>
                  <Link
                    className="font-medium underline underline-offset-4"
                    href={`/usuarios/${row.original.id}${profile}`}
                  >
                    {row.original.name}
                  </Link>
                  <p className="text-xs text-muted-foreground">{row.original.email}</p>
                </div>
              ),
            },
            {
              id: "memberships",
              header: "Vínculos",
              cell: ({ row }) => (
                <div className="max-w-64 whitespace-normal text-xs">
                  {row.original.memberships.map((m) => (
                    <p key={m.id}>
                      {m.roleName} · {m.unitName ?? "Todas as unidades"}
                    </p>
                  ))}
                </div>
              ),
            },
            { id: "status", header: "Situação e segurança", cell: ({ row }) => <UserBadges user={row.original} /> },
            {
              id: "actions",
              header: "Ações",
              cell: ({ row }) => (
                <RecordControls
                  label={row.original.name}
                  edit={{ onSelect: () => router.push(`/usuarios/${row.original.id}${profile}#dados-cadastrais`) }}
                  remove={{
                    effect: "deactivate",
                    recordName: "este usuário",
                    description:
                      "O acesso será interrompido e as sessões serão encerradas. O cadastro permanece no histórico e pode ser reativado.",
                    disabledReason: row.original.status !== "active" ? "Este usuário já está inativo." : null,
                    onConfirm: async () => {
                      await api.setUserStatus(row.original.id, "disabled");
                      result.refresh();
                    },
                  }}
                />
              ),
            },
          ]}
        />
      )}
    </>
  );
}
export function UserDetailPage({ id }: { id: string }) {
  return (
    <AdminPage
      title="Detalhes do usuário"
      description="Dados cadastrais, vínculos e segurança da conta."
      permission="admin.users.manage"
    >
      <UserDetail id={id} />
    </AdminPage>
  );
}
function UserDetail({ id }: { id: string }) {
  const api = useAdmin();
  const result = useLoad(useCallback(() => api.getUser(id), [api, id]));
  const [secret, setSecret] = useState<C.TemporaryPassword>();
  const pendingSecret = useRef<C.TemporaryPassword | undefined>(undefined);
  const user = result.data;
  return (
    <>
      <LoadState loading={result.loading && !result.data} error={result.error} retry={result.refresh} />
      {user && (
        <div className="space-y-6">
          <section className="surface space-y-4 p-5">
            <h2 className="text-lg font-semibold">{user.name}</h2>
            <UserBadges user={user} />
            <RecordControls
              label={user.name}
              variant="detail"
              edit={{ onSelect: () => document.getElementById("dados-cadastrais")?.focus() }}
              remove={{
                effect: "deactivate",
                recordName: "este usuário",
                description:
                  "O acesso será interrompido e as sessões serão encerradas. O cadastro permanece no histórico e pode ser reativado.",
                disabledReason: user.status !== "active" ? "Este usuário já está inativo." : null,
                onConfirm: async () => {
                  await api.setUserStatus(id, "disabled");
                  result.refresh();
                },
              }}
            />
            {user.mustChangePassword && (
              <div className="flex items-center gap-2 text-sm">
                <StatusBadge status="Pendente" />
                Troca obrigatória da senha no próximo acesso.
              </div>
            )}
          </section>
          <div className="grid items-start gap-6 xl:grid-cols-2">
            <section className="surface space-y-5 p-5">
              <h2 id="dados-cadastrais" tabIndex={-1} className="font-semibold">
                Dados cadastrais
              </h2>
              <p className="text-sm text-muted-foreground">
                Mudar o e-mail encerra todas as sessões e revoga os dispositivos confiáveis do usuário.
              </p>
              <ContractForm
                key={`${user.id}-${user.updatedAt}`}
                schema={C.UpdateUserRequestSchema}
                defaults={{ name: user.name, email: user.email }}
                fields={userFields}
                submit={(value) => api.updateUser(id, value)}
                onSuccess={result.refresh}
              />
            </section>
            <section className="surface space-y-5 p-5">
              <h2 className="font-semibold">Papéis e unidades</h2>
              <ContractForm
                key={`memberships-${user.updatedAt}`}
                schema={C.ReplaceMembershipsRequestSchema}
                defaults={{ memberships: user.memberships.map((m) => ({ roleId: m.roleId, unitId: m.unitId })) }}
                fields={[]}
                submitLabel="Salvar vínculos"
                submit={(value) => api.replaceMemberships(id, value)}
                onSuccess={result.refresh}
              >
                {(form) => (
                  <Controller
                    control={form.control}
                    name="memberships"
                    render={({ field }) => (
                      <MembershipEditor
                        value={field.value}
                        onChange={field.onChange}
                        errors={form.formState.errors.memberships}
                      />
                    )}
                  />
                )}
              </ContractForm>
            </section>
          </div>
          <ProfessionalRegistry key={id} userId={id} />
          <section className="surface space-y-4 p-5">
            <h2 className="font-semibold">Segurança e acesso</h2>
            <p className="text-sm text-muted-foreground">
              Estas ações afetam o acesso do usuário. Confirme a identidade antes de prosseguir.
            </p>
            <div className="flex flex-wrap gap-3">
              <ConfirmAction
                label="Redefinir senha"
                triggerId="admin-reset-password"
                description="As sessões serão encerradas. Uma nova senha provisória será exibida uma única vez, válida por 72 horas."
                action={async () => {
                  pendingSecret.current = await api.resetPassword(id);
                }}
                onDone={() => {
                  setSecret(pendingSecret.current);
                  pendingSecret.current = undefined;
                  result.refresh();
                }}
              />
              <ConfirmAction
                label="Redefinir MFA"
                description="O usuário precisará cadastrar novamente o autenticador. Os dispositivos confiáveis serão revogados."
                action={() => api.resetMfa(id)}
                onDone={result.refresh}
              />
              {user.status !== "active" && (
                <ConfirmAction
                  label="Reativar usuário"
                  description="O usuário poderá voltar a acessar o sistema."
                  action={() => withLimitMessage(api.setUserStatus(id, "active"))}
                  onDone={result.refresh}
                />
              )}
            </div>
          </section>
        </div>
      )}
      {secret && (
        <TemporaryPasswordDialog
          returnFocusId="admin-reset-password"
          credentials={secret}
          onClose={() => setSecret(undefined)}
        />
      )}
    </>
  );
}
