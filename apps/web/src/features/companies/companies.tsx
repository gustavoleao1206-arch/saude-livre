"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { Filter } from "@/features/finance/shared";
import Link from "next/link";
import { DeferredRecordControls } from "@/components/ds/record-controls";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { CommerceForm } from "@/features/sales/form-errors";
import {
  CommercePage,
  useCommerce,
  useCursor,
  useLoad,
  ListState,
  LoadState,
  Section,
  Table,
  Field,
  Modal,
  Result,
  Notice,
  useDebounced,
} from "@/features/sales/shared";
import { withConflict } from "@/features/finance/shared";
import { Contracts } from "./contracts";
export const companyOptions = (items: C.ClientCompanyListItem[]) =>
  Object.fromEntries(items.map((c) => [c.id, c.corporateName]));
export function CompaniesPage() {
  return (
    <CommercePage title="Empresas e contratos" permission="companies.read">
      <Companies />
    </CommercePage>
  );
}
function Companies() {
  const { companies, network } = useCommerce();
  const [q, setQ] = useState(""),
    [status, setStatus] = useState(""),
    [create, setCreate] = useState(false),
    [result, setResult] = useState("");
  const [editing, setEditing] = useState<C.ClientCompany>();
  const query = useDebounced(q);
  const list = useCursor(
    useCallback(
      (cursor) =>
        companies.companies({ q: query || undefined, status: (status as C.ActiveStatus) || undefined, cursor }),
      [companies, query, status],
    ),
  );
  return (
    <>
      <Result focusKey={result}>{result}</Result>
      <Section title="Empresas clientes">
        <div className="flex flex-wrap justify-between gap-3">
          <p className="text-sm text-muted-foreground">Cadastros da rede e situação comercial.</p>
          {network("companies.manage") && <Button onClick={() => setCreate(true)}>Nova empresa</Button>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Filter label="Buscar CNPJ ou razão social" value={q} onChange={setQ} />
          <Filter
            label="Situação"
            emptyLabel="Todas / todos"
            value={status}
            onChange={setStatus}
            options={{ active: "Ativa", inactive: "Inativa" }}
          />
        </div>
        <Table caption="Empresas clientes" labels={["CNPJ", "Razão social", "Nome fantasia", "Situação", "Ações"]}>
          {list.items.map((c) => (
            <tr key={c.id}>
              <td>{C.formatCnpj(c.cnpj)}</td>
              <td>
                <Link className="underline" href={`/empresas/${c.id}`}>
                  {c.corporateName}
                </Link>
              </td>
              <td>{c.tradeName ?? "—"}</td>
              <td>{c.status === "active" ? "Ativa" : "Inativa"}</td>
              <td>
                <DeferredRecordControls label={c.corporateName} load={() => companies.company(c.id)}>
                  {(record) => ({
                    edit: {
                      onSelect: () => setEditing(record),
                      disabledReason: !network("companies.manage") ? "Sem permissão para gerir empresas." : null,
                    },
                    remove: {
                      effect: "deactivate",
                      recordName: "esta empresa",
                      description:
                        "A empresa será inativada e sai das novas vendas, mantendo o histórico. Os contratos existentes não são encerrados automaticamente. Você pode reativá-la depois.",
                      disabledReason: !network("companies.manage")
                        ? "Sem permissão para gerir empresas."
                        : record.status !== "active"
                          ? "Esta empresa já está inativa."
                          : null,
                      onConfirm: async () => {
                        await companies.deactivateCompany(record.id, { version: record.version });
                        list.reload();
                        setResult("Situação da empresa atualizada.");
                      },
                    },
                  })}
                </DeferredRecordControls>
              </td>
            </tr>
          ))}
        </Table>
        <ListState list={list} />
      </Section>
      {editing && (
        <Modal title="Editar empresa" onClose={() => setEditing(undefined)}>
          <CompanyForm
            company={editing}
            onConflict={() => {
              setEditing(undefined);
              list.reload();
            }}
            onDone={() => {
              setEditing(undefined);
              list.reload();
              setResult("Empresa atualizada.");
            }}
          />
        </Modal>
      )}
      {create && (
        <Modal title="Nova empresa" onClose={() => setCreate(false)}>
          <CompanyForm
            onDone={() => {
              setCreate(false);
              list.reload();
              setResult("Empresa cadastrada.");
            }}
          />
        </Modal>
      )}
    </>
  );
}
export function CompanyDetailPage({ id }: { id: string }) {
  return (
    <CommercePage title="Detalhe da empresa" permission="companies.read">
      <CompanyDetail id={id} />
    </CommercePage>
  );
}
function CompanyDetail({ id }: { id: string }) {
  const { companies, network } = useCommerce();
  const state = useLoad(useCallback(() => companies.company(id), [companies, id]));
  const [edit, setEdit] = useState(false),
    [toggle, setToggle] = useState(false),
    [result, setResult] = useState("");
  const c = state.data;
  const reload = () => {
    setEdit(false);
    setToggle(false);
    state.reload();
    setResult("O registro mudou. Dados recarregados; confira e confirme novamente.");
  };
  return (
    <>
      <LoadState state={state} />
      <Result focusKey={result}>{result}</Result>
      {c && (
        <>
          <Section title={c.corporateName}>
            <p>
              {C.formatCnpj(c.cnpj)} · {c.status === "active" ? "Ativa" : "Inativa"} · {c.activeContracts} contratos
              ativos
            </p>
            <dl className="grid gap-3 sm:grid-cols-2">
              {[
                ["Nome fantasia", c.tradeName],
                ["Inscrição estadual", c.stateRegistration],
                ["Inscrição municipal", c.municipalRegistration],
                ["E-mail de cobrança", c.billingEmail],
                ["Endereço", Object.values(c.address).filter(Boolean).join(", ")],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="break-words">{value || "Não informado"}</dd>
                </div>
              ))}
            </dl>
            {c.contactHidden ? (
              <Notice>
                O contato é dado pessoal e aparece somente para quem tem permissão de gerir empresas na rede.
              </Notice>
            ) : (
              <div>
                <h3 className="font-medium">Contato</h3>
                <p>{c.contact?.name ?? "Não informado"}</p>
                <p>{c.contact?.email}</p>
                <p>{c.contact?.phone}</p>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <RecordControls
                label={c.corporateName}
                variant="detail"
                edit={{
                  onSelect: () => setEdit(true),
                  disabledReason: !network("companies.manage") ? "Sem permissão para gerir empresas." : null,
                }}
                remove={{
                  effect: "deactivate",
                  recordName: "esta empresa",
                  description:
                    "A empresa será inativada e sai das novas vendas, mantendo o histórico. Os contratos existentes não são encerrados automaticamente. Você pode reativá-la depois.",
                  disabledReason: !network("companies.manage")
                    ? "Sem permissão para gerir empresas."
                    : c.status !== "active"
                      ? "Esta empresa já está inativa."
                      : null,
                  onConfirm: async () => {
                    await companies.deactivateCompany(id, { version: c.version });
                    state.reload();
                    setResult("Situação da empresa atualizada.");
                  },
                }}
              />
              {network("companies.manage") && c.status !== "active" && (
                <Button variant="outline" onClick={() => setToggle(true)}>
                  Reativar empresa
                </Button>
              )}
            </div>
          </Section>
          <Contracts companyId={id} />
          {edit && (
            <Modal title="Editar empresa" onClose={() => setEdit(false)}>
              <CompanyForm
                company={c}
                onConflict={reload}
                onDone={() => {
                  setEdit(false);
                  state.reload();
                  setResult("Empresa atualizada.");
                }}
              />
            </Modal>
          )}
          {toggle && (
            <Modal
              title={`${c.status === "active" ? "Desativar" : "Reativar"} empresa`}
              onClose={() => setToggle(false)}
            >
              <CommerceForm
                schema={C.VersionedRequestSchema}
                defaults={{ version: c.version }}
                onSave={async (v) => {
                  await withConflict(
                    companies[c.status === "active" ? "deactivateCompany" : "reactivateCompany"](id, v),
                    reload,
                  );
                  setToggle(false);
                  state.reload();
                  setResult("Situação da empresa atualizada.");
                }}
              >
                <p>{c.corporateName}</p>
                <Notice>
                  Desativar impede novas vendas. Os contratos existentes não são encerrados automaticamente.
                </Notice>
              </CommerceForm>
            </Modal>
          )}
        </>
      )}
    </>
  );
}
/** Os valores do cadastro no formulário: vazio no lugar de nulo. */
export function companyFormDefaults(company?: C.ClientCompany) {
  return {
    ...company,
    cnpj: company?.cnpj ?? "",
    corporateName: company?.corporateName ?? "",
    tradeName: company?.tradeName ?? "",
    stateRegistration: company?.stateRegistration ?? "",
    municipalRegistration: company?.municipalRegistration ?? "",
    billingEmail: company?.billingEmail ?? "",
    contactName: company?.contact?.name ?? "",
    contactEmail: company?.contact?.email ?? "",
    contactPhone: company?.contact?.phone ?? "",
    address: company?.address ?? {
      postalCode: "",
      street: "",
      number: "",
      complement: "",
      district: "",
      city: "",
      uf: "",
    },
  };
}
/** A UF em branco vira nula, e o endereço vai inteiro. */
export const companyFormSchema = (company?: C.ClientCompany) =>
  z.preprocess(
    (value) => {
      const v = value as Record<string, unknown>;
      const address = v.address as Record<string, unknown> | undefined;
      return { ...v, address: address ? { ...address, uf: address.uf || null } : null };
    },
    company ? C.ClientCompanyUpdateRequestSchema : C.ClientCompanyCreateRequestSchema,
  );
function CompanyForm({
  company,
  onDone,
  onConflict = () => {},
}: {
  company?: C.ClientCompany;
  onDone: () => void;
  onConflict?: () => void;
}) {
  const { companies } = useCommerce();
  return (
    <CommerceForm
      schema={companyFormSchema(company)}
      defaults={companyFormDefaults(company)}
      label="Salvar empresa"
      onSave={async (v) => {
        if (company)
          await withConflict(
            companies.updateCompany(company.id, C.ClientCompanyUpdateRequestSchema.parse(v)),
            onConflict,
          );
        else await companies.createCompany(C.ClientCompanyCreateRequestSchema.parse(v));
        onDone();
      }}
    >
      <Field
        name="cnpj"
        label="CNPJ"
        readOnly={!!company}
        help="Numérico ou alfanumérico. Não muda depois do cadastro."
      />
      <Field name="corporateName" label="Razão social" />
      <Field name="tradeName" label="Nome fantasia" />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field name="stateRegistration" label="Inscrição estadual" />
        <Field name="municipalRegistration" label="Inscrição municipal" />
      </div>
      <Field name="billingEmail" label="E-mail de cobrança" type="email" />
      <fieldset className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-3 font-medium">Endereço opcional (substitui o endereço inteiro)</legend>
        {Object.entries({
          postalCode: "CEP",
          street: "Logradouro",
          number: "Número",
          complement: "Complemento",
          district: "Bairro",
          city: "Cidade",
          uf: "UF",
        }).map(([name, label]) => (
          <Field key={name} name={`address.${name}`} label={label} />
        ))}
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="mb-3 font-medium">Contato restrito à gestão</legend>
        <Field name="contactName" label="Nome do contato" />
        <Field name="contactEmail" label="E-mail do contato" type="email" />
        <Field name="contactPhone" label="Telefone do contato" />
      </fieldset>
    </CommerceForm>
  );
}
