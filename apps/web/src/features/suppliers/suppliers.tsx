"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { useCallback, useState, useEffect, useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormContext, useWatch } from "react-hook-form";
import { ProblemError } from "@/lib/api/problem";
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
const subscribeSearch = (listener: () => void) => {
  window.addEventListener("popstate", listener);
  return () => window.removeEventListener("popstate", listener);
};
function SuppliersList() {
  const router = useRouter();
  const search = useSyncExternalStore(
    subscribeSearch,
    () => window.location.search,
    () => "",
  );
  const params = new URLSearchParams(search);
  const { suppliers } = useSupplies();
  const session = useSession();
  const manage = session.networkPermissions.includes("suppliers.manage");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("active");
  const [create, setCreate] = useState(false);
  const [dismissedSearch, setDismissedSearch] = useState<string>();
  const linkedCreate = manage && params.get("novo") === "1" && dismissedSearch !== search;
  const rawCnpj = params.get("cnpj") ?? "";
  const initialCnpj = rawCnpj.length === 14 && C.CnpjSchema.safeParse(rawCnpj).success ? rawCnpj : "";
  const closeCreate = () => {
    setCreate(false);
    setDismissedSearch(search);
    if (params.has("novo") || params.has("cnpj")) {
      params.delete("novo");
      params.delete("cnpj");
      router.replace(`/fornecedores${params.size ? `?${params}` : ""}`, { scroll: false });
    }
  };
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
      {manage && (create || linkedCreate) && (
        <Modal title="Novo fornecedor" onClose={closeCreate}>
          <SupplierForm
            initialCnpj={linkedCreate ? initialCnpj : ""}
            onSaved={() => {
              closeCreate();
              setMessage("Fornecedor cadastrado com sucesso.");
              list.reload();
            }}
            onReload={() => {
              closeCreate();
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
  initialCnpj = "",
  onSaved,
  onReload,
}: {
  supplier?: C.Supplier;
  initialCnpj?: string;
  onSaved: () => void;
  onReload: () => void;
}) {
  const { suppliers } = useSupplies();
  const session = useSession();
  const [lookupBlocked, setLookupBlocked] = useState(false);
  return (
    <SupplyForm
      preventUnchanged={!!supplier}
      disabled={!supplier && lookupBlocked}
      schema={C.SupplierCreateRequestSchema}
      defaults={
        supplier
          ? {
              ...supplier,
              cnpj: C.formatCnpj(supplier.cnpj),
              contactPhone: supplier.contactPhone ? C.formatPhone(supplier.contactPhone) : "",
            }
          : {
              cnpj: C.formatCnpj(initialCnpj),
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
        {!supplier && session.networkPermissions.includes("suppliers.manage") ? (
          <SupplierCnpjFields onBlocked={setLookupBlocked} />
        ) : (
          <>
            <Field name="corporateName" label="Razão social" required />
            <Field name="tradeName" label="Nome fantasia" />
          </>
        )}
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

function SupplierCnpjFields({ onBlocked }: { onBlocked: (blocked: boolean) => void }) {
  const { suppliers } = useSupplies();
  const form = useFormContext();
  const cnpj = useWatch({ control: form.control, name: "cnpj" });
  const corporateName = useWatch({ control: form.control, name: "corporateName" });
  const tradeName = useWatch({ control: form.control, name: "tradeName" });
  const parsed = C.CnpjSchema.safeParse(cnpj);
  const value = parsed.success ? parsed.data : "";
  const attempted = useRef(new Set<string>());
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<C.SupplierCnpjLookup>();
  const [error, setError] = useState<{ cnpj: string; value: unknown }>();
  const [filled, setFilled] = useState<{ corporateName?: string; tradeName?: string }>({});
  const current = result?.cnpj === value ? result : undefined;
  const lookup = useCallback(
    async (cnpjValue: string) => {
      if (!cnpjValue || pending.current) return;
      attempted.current.add(cnpjValue);
      pending.current = true;
      setBusy(true);
      setError(undefined);
      try {
        const response = await suppliers.lookupCnpj(cnpjValue);
        if (C.CnpjSchema.safeParse(form.getValues("cnpj")).data !== cnpjValue) return;
        setResult(response);
        const marks: { corporateName?: string; tradeName?: string } = {};
        for (const name of ["corporateName", "tradeName"] as const) {
          const text = response.receita?.[name];
          if (text && (!form.getValues(name) || !form.getFieldState(name).isDirty)) {
            form.setValue(name, text, { shouldValidate: true });
            marks[name] = text;
          }
        }
        setFilled(marks);
      } catch (e) {
        setError({ cnpj: cnpjValue, value: e });
      } finally {
        pending.current = false;
        setBusy(false);
      }
    },
    [suppliers, form],
  );
  useEffect(() => {
    if (value && !attempted.current.has(value) && !busy) void lookup(value);
  }, [value, lookup, busy]);
  useEffect(() => {
    onBlocked(busy || !!current?.existing);
  }, [busy, current?.existing, onBlocked]);
  const failure = error?.cnpj === value ? error.value : undefined;
  const wait =
    failure instanceof ProblemError && failure.status === 429 ? failure.problem.retryAfterSeconds : undefined;
  return (
    <>
      <div className="space-y-2 self-start">
        <Button type="button" variant="outline" disabled={!value || busy} onClick={() => void lookup(value)}>
          Buscar pelo CNPJ
        </Button>
        {busy && (
          <p role="status" className="text-sm">
            Consultando o CNPJ…
          </p>
        )}
      </div>
      <Field
        name="corporateName"
        label="Razão social"
        required
        help={filled.corporateName && filled.corporateName === corporateName ? "preenchido pela Receita" : undefined}
      />
      <Field
        name="tradeName"
        label="Nome fantasia"
        help={filled.tradeName && filled.tradeName === tradeName ? "preenchido pela Receita" : undefined}
      />
      <div className="space-y-2 break-words text-sm sm:col-span-2">
        {current?.existing && (
          <p role="status">
            Este fornecedor já está cadastrado:{" "}
            <Link
              className="inline-flex min-h-6 items-center text-link underline"
              href={`/fornecedores/${current.existing.id}`}
            >
              {current.existing.corporateName}
            </Link>
          </p>
        )}
        {current?.receita && (
          <>
            {current.receita.status && current.receita.status !== "ATIVA" && (
              <p role="status">Na Receita, a situação deste CNPJ é {current.receita.status}.</p>
            )}
            {(current.receita.city || current.receita.uf) && (
              <p>{[current.receita.city, current.receita.uf].filter(Boolean).join(" / ")}</p>
            )}
            {current.receita.source === "simulated" && <p>{C.CNPJ_LOOKUP_SOURCE_LABELS.simulated}</p>}
          </>
        )}
        <SupplyError error={failure} />
        {wait !== undefined && <p role="status">Tente de novo em {Math.ceil(wait / 60)} minutos.</p>}
      </div>
    </>
  );
}
