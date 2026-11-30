"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { useCallback, useState } from "react";
import Link from "next/link";
import { DeferredRecordControls } from "@/components/ds/record-controls";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ds/status-badge";
import {
  Field,
  Filter,
  ListState,
  Modal,
  SupplyError,
  SupplyForm,
  SupplyPage,
  useCursor,
  useLoad,
  useSupplies,
} from "@/features/purchases/shared";
export function SuppliersPage() {
  return (
    <SupplyPage title="Fornecedores" permission="suppliers.read">
      <SuppliersList />
    </SupplyPage>
  );
}
function SuppliersList() {
  const { suppliers } = useSupplies();
  const session = useSession();
  const manage = session.networkPermissions.includes("suppliers.manage");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("active");
  const [create, setCreate] = useState(false);
  const [editing, setEditing] = useState<C.Supplier>();
  const [message, setMessage] = useState("");
  const list = useCursor(
    useCallback(
      (cursor) =>
        suppliers.list({
          q,
          status: (status as C.ActiveStatus) || undefined,
          cursor,
        }),
      [suppliers, q, status],
    ),
  );
  return (
    <>
      <div className="flex flex-wrap justify-between gap-3">
        <p className="text-sm text-muted-foreground">Cadastro e contato dos fornecedores</p>
        {manage && <Button onClick={() => setCreate(true)}>Novo fornecedor</Button>}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Filter label="Buscar razão social, nome fantasia ou CNPJ" value={q} onChange={setQ} />
        <Filter
          label="Situação"
          value={status}
          onChange={setStatus}
          options={{ active: "Ativos", inactive: "Desativados", "": "Todos" }}
        />
      </div>
      <p role="status" tabIndex={-1} data-supply-result className="text-success">
        {message}
      </p>
      <ul className="divide-y rounded-xl border bg-card">
        {list.items.map((s) => (
          <li key={s.id} className="space-y-3 break-words p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <Link
                  className="font-semibold text-link underline-offset-4 hover:underline"
                  href={`/fornecedores/${s.id}`}
                >
                  {s.corporateName}
                </Link>
                <p className="text-sm text-muted-foreground">
                  {s.tradeName} · {C.formatCnpj(s.cnpj)}
                </p>
              </div>
              <StatusBadge status={s.status === "active" ? "Ativo" : "Desativado"} />
              <DeferredRecordControls label={s.corporateName} load={() => suppliers.get(s.id)}>
                {(record) => ({
                  edit: {
                    onSelect: () => setEditing(record),
                    disabledReason: !manage ? "Sem permissão para gerir fornecedores." : null,
                  },
                  remove: {
                    effect: "deactivate",
                    recordName: "este fornecedor",
                    disabledReason: !manage
                      ? "Sem permissão para gerir fornecedores."
                      : record.status !== "active"
                        ? "Este fornecedor já está inativo."
                        : null,
                    onConfirm: async () => {
                      await suppliers.deactivate(record.id, { version: record.version });
                      setMessage("Situação atualizada com sucesso.");
                      list.reload();
                    },
                  },
                })}
              </DeferredRecordControls>
            </div>
          </li>
        ))}
      </ul>
      <ListState list={list} />
      {editing && (
        <Modal title="Editar fornecedor" onClose={() => setEditing(undefined)}>
          <SupplierForm
            supplier={editing}
            onReload={() => {
              setEditing(undefined);
              list.reload();
            }}
            onSaved={() => {
              setEditing(undefined);
              list.reload();
              setMessage("Fornecedor atualizado com sucesso.");
            }}
          />
        </Modal>
      )}
      {create && (
        <Modal title="Novo fornecedor" onClose={() => setCreate(false)}>
          <SupplierForm
            onSaved={() => {
              setCreate(false);
              setMessage("Fornecedor cadastrado com sucesso.");
              list.reload();
            }}
            onReload={() => {
              setCreate(false);
              list.reload();
            }}
          />
        </Modal>
      )}
    </>
  );
}
export function SupplierDetailPage({ id }: { id: string }) {
  return (
    <SupplyPage title="Detalhes do fornecedor" permission="suppliers.read">
      <SupplierDetail id={id} />
    </SupplyPage>
  );
}
function SupplierDetail({ id }: { id: string }) {
  const { suppliers } = useSupplies();
  const session = useSession();
  const manage = session.networkPermissions.includes("suppliers.manage");
  const load = useLoad(useCallback(() => suppliers.get(id), [suppliers, id]));
  const [edit, setEdit] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState("");
  const s = load.data;
  const reload = () => {
    setEdit(false);
    setConfirm(false);
    load.reload();
  };
  if (!s)
    return (
      <>
        <SupplyError error={load.error} reload={load.reload} />
        {load.loading && <p role="status">Carregando fornecedor…</p>}
      </>
    );
  return (
    <>
      <Link className="text-link underline" href="/fornecedores">
        Voltar aos fornecedores
      </Link>
      <SupplyError error={load.error} reload={load.reload} />
      {load.loading && <p role="status">Atualizando fornecedor…</p>}
      <section className="surface space-y-5 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <h2 className="break-words text-xl font-semibold">{s.corporateName}</h2>
          <StatusBadge status={s.status === "active" ? "Ativo" : "Desativado"} />
        </div>
        <dl className="grid gap-4 sm:grid-cols-2">
          {Object.entries({
            CNPJ: C.formatCnpj(s.cnpj),
            "Razão social": s.corporateName,
            "Nome fantasia": s.tradeName,
            "Contato comercial": s.contactName,
            "E-mail comercial": s.contactEmail,
            "Telefone comercial": s.contactPhone ? C.formatPhone(s.contactPhone) : null,
          }).map(([label, value]) => (
            <div key={label}>
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="break-words font-medium">{value ?? "Não informado"}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap gap-3">
          <RecordControls
            label={s.corporateName}
            variant="detail"
            edit={{
              onSelect: () => setEdit(true),
              disabledReason: !manage ? "Sem permissão para gerir fornecedores." : null,
            }}
            remove={{
              effect: "deactivate",
              recordName: "este fornecedor",
              disabledReason: !manage
                ? "Sem permissão para gerir fornecedores."
                : s.status !== "active"
                  ? "Este fornecedor já está inativo."
                  : null,
              onConfirm: async () => {
                await suppliers.deactivate(s.id, { version: s.version });
                reload();
                setMessage("Situação atualizada com sucesso.");
              },
            }}
          />
          {manage && s.status !== "active" && (
            <Button variant="outline" aria-label={`Reativar ${s.corporateName}`} onClick={() => setConfirm(true)}>
              Reativar
            </Button>
          )}
        </div>
      </section>
      <p role="status" tabIndex={-1} data-supply-result className="text-success">
        {message}
      </p>
      {edit && (
        <Modal title="Editar fornecedor" onClose={() => setEdit(false)}>
          <SupplierForm
            supplier={s}
            onReload={reload}
            onSaved={() => {
              reload();
              setMessage("Fornecedor atualizado com sucesso.");
            }}
          />
        </Modal>
      )}
      {confirm && (
        <Modal
          title={`${s.status === "active" ? "Desativar" : "Reativar"} fornecedor`}
          onClose={() => setConfirm(false)}
        >
          <SupplyForm
            schema={C.VersionedRequestSchema}
            defaults={{ version: s.version }}
            label="Confirmar"
            onReload={reload}
            onSave={async (input) => {
              await (s.status === "active" ? suppliers.deactivate : suppliers.reactivate)(s.id, input);
              reload();
              setMessage("Situação atualizada com sucesso.");
            }}
          >
            <p>{s.corporateName}</p>
          </SupplyForm>
        </Modal>
      )}
    </>
  );
}
export function SupplierForm({
  supplier,
  onSaved,
  onReload,
}: {
  supplier?: C.Supplier;
  onSaved: () => void;
  onReload: () => void;
}) {
  const { suppliers } = useSupplies();
  return (
    <SupplyForm
      preventUnchanged={!!supplier}
      schema={C.SupplierCreateRequestSchema}
      defaults={
        supplier
          ? {
              ...supplier,
              cnpj: C.formatCnpj(supplier.cnpj),
              contactPhone: supplier.contactPhone ? C.formatPhone(supplier.contactPhone) : "",
            }
          : {
              cnpj: "",
              corporateName: "",
              tradeName: "",
              contactName: "",
              contactEmail: "",
              contactPhone: "",
            }
      }
      onReload={onReload}
      onSave={async (data) => {
        if (supplier) {
          const { cnpj: _cnpj, ...fields } = data;
          void _cnpj;
          await suppliers.update(supplier.id, { ...fields, version: supplier.version });
        } else await suppliers.create(data);
        onSaved();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="cnpj"
          label="CNPJ"
          readOnly={!!supplier}
          format={C.formatCnpj}
          help={
            supplier
              ? "O CNPJ não muda. Cadastre outro fornecedor para usar outro CNPJ."
              : "Aceita CNPJ numérico ou alfanumérico."
          }
          required
        />
        <Field name="corporateName" label="Razão social" required />
        <Field name="tradeName" label="Nome fantasia" />
      </div>
      <fieldset className="space-y-4 rounded-lg border p-4">
        <legend className="px-2 font-medium">Contato comercial</legend>
        <p className="text-sm text-muted-foreground">
          Dados disponíveis somente no detalhe e no formulário do fornecedor.
        </p>
        <Field name="contactName" label="Nome do contato" />
        <Field name="contactEmail" label="E-mail do contato" type="email" />
        <Field
          format={C.formatPhone}
          name="contactPhone"
          label="Telefone do contato"
          help="Informe DDD e número, ou o prefixo internacional com +."
        />
      </fieldset>
    </SupplyForm>
  );
}
