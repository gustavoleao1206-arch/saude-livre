"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Field, Filter, Modal, SupplyBadge, useLoad } from "@/features/purchases/shared";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { Check, LoadState, Result, Section, Table } from "@/features/stock/shared";
import { Mappings } from "./mappings";
import { AccountingPage, monthLabel, useAccounting } from "./shared";
import { WithContext } from "./with-context";

const TABS = { contas: "Contas", vinculos: "Vínculos", centros: "Centros de custo", inicio: "Início" } as const;
type Tab = keyof typeof TABS;
export function ChartPage({ tab }: { tab?: string }) {
  const [current, setCurrent] = useState<Tab>(tab && tab in TABS ? (tab as Tab) : "contas");
  return (
    <AccountingPage
      title="Plano de contas"
      description="Contas contábeis, vínculos com o Financeiro e centros de custo"
      permission="accounting.read"
    >
      <Tabs value={current} onValueChange={(value) => setCurrent(value as Tab)}>
        <TabsList aria-label="Cadastros do Contábil" className="h-auto min-h-11 max-w-full flex-wrap">
          {Object.entries(TABS).map(([value, label]) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="contas">
          <Accounts />
        </TabsContent>
        <TabsContent value="vinculos">
          <Mappings />
        </TabsContent>
        <TabsContent value="centros">
          <CostCenters />
        </TabsContent>
        <TabsContent value="inicio">
          <WithContext>{(context, reload) => <Start context={context} onChanged={reload} />}</WithContext>
        </TabsContent>
      </Tabs>
    </AccountingPage>
  );
}

/** Aviso com foco depois de uma gravação. */
function useNotice() {
  const [notice, setNotice] = useState({ text: "", key: 0 });
  return {
    view: <Result focusKey={notice.key || undefined}>{notice.text}</Result>,
    say: (text: string) => setNotice({ text, key: Date.now() }),
  };
}
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
const STATUS = { active: "Ativa", inactive: "Inativa" };

// ---------------------------------------------------------------- contas

function Accounts() {
  const { api, can } = useAccounting();
  const state = useLoad(useCallback(() => api.accounts(), [api]));
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<C.AccountingAccount | "new">();
  const notice = useNotice();
  if (!state.data) return <LoadState state={state} />;
  const all = state.data.items;
  const term = plain(search.trim());
  const rows = all.filter((a) => !term || plain(`${a.code} ${a.name}`).includes(term));
  const manage = can("accounting.manage");
  const saved = (text: string) => {
    setEditing(undefined);
    notice.say(text);
    state.reload();
  };
  return (
    <Section title="Contas">
      <p className="text-sm text-muted-foreground">
        O plano já vem preenchido para clínica de vacinas. Código, nome e a marca de dedutível são editáveis; a marca
        vale para os meses ainda abertos.
      </p>
      {notice.view}
      <div className="grid items-end gap-4 sm:grid-cols-[1fr_auto]">
        <Filter label="Código ou nome" type="search" value={search} onChange={setSearch} />
        {manage && <Button onClick={() => setEditing("new")}>Nova conta</Button>}
      </div>
      {rows.length ? (
        <Table caption="Plano de contas" labels={["Conta", "Na base do Lucro Real", ...(manage ? ["Ações"] : [])]}>
          {rows.map((a) => (
            <tr key={a.id} className={a.postable ? "" : "bg-muted font-medium"}>
              <td className="min-w-52">
                {a.code} {a.name}
                {(a.unclassified || a.status === "inactive") && (
                  <span className="mt-1 block">
                    <SupplyBadge warning>
                      {a.status === "inactive" ? STATUS.inactive : "O fechamento cobra a conta certa"}
                    </SupplyBadge>
                  </span>
                )}
              </td>
              <td>{!a.postable || !hasDeductible(a) ? "—" : a.deductible ? "Dedutível" : "Indedutível"}</td>
              {manage && (
                <td>
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-11"
                    aria-label={`Editar ${a.name}`}
                    onClick={() => setEditing(a)}
                  >
                    Editar
                  </Button>
                </td>
              )}
            </tr>
          ))}
        </Table>
      ) : (
        <p role="status" className="text-sm">
          Nenhuma conta com “{search.trim()}”.
        </p>
      )}
      {editing === "new" && (
        <NewAccount accounts={all} onClose={() => setEditing(undefined)} onSaved={() => saved("Conta criada.")} />
      )}
      {editing && editing !== "new" && (
        <EditAccount
          account={editing}
          onClose={() => setEditing(undefined)}
          onReload={() => {
            setEditing(undefined);
            state.reload();
          }}
          onSaved={() => saved("Conta salva.")}
        />
      )}
    </Section>
  );
}
const hasDeductible = (a: C.AccountingAccount) => C.DEDUCTIBLE_SECTIONS.includes(a.section);

const NewAccountSchema = z
  .object({ parentId: z.string(), code: z.string(), name: z.string(), deductible: z.boolean() })
  .transform(contractInput(C.AccountingAccountCreateRequestSchema));
function NewAccount({
  accounts,
  onClose,
  onSaved,
}: {
  accounts: readonly C.AccountingAccount[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { api } = useAccounting();
  const groups = accounts.filter((a) => !a.postable && a.parentId !== null);
  return (
    <Modal
      title="Nova conta"
      description="A conta nova fica dentro de um grupo e recebe lançamentos."
      onClose={onClose}
    >
      <SupplyForm
        schema={NewAccountSchema}
        defaults={{ parentId: "", code: "", name: "", deductible: true }}
        label="Criar conta"
        onSave={async (input) => {
          await api.createAccount(input);
          onSaved();
        }}
      >
        <Field
          name="parentId"
          label="Grupo"
          options={Object.fromEntries(groups.map((g) => [g.id, `${g.code} ${g.name}`]))}
          required
        />
        <Field name="code" label="Código" help="Números separados por ponto. Por exemplo: 5.3.11." required />
        <Field name="name" label="Nome" required />
        <Check name="deductible" label="Dedutível no Lucro Real (vale para custos e despesas)" />
      </SupplyForm>
    </Modal>
  );
}

const EditAccountSchema = z.object({
  code: z.string(),
  name: z.string(),
  deductible: z.boolean(),
  status: z.string(),
  version: z.number(),
});
function EditAccount({
  account,
  onClose,
  onReload,
  onSaved,
}: {
  account: C.AccountingAccount;
  onClose: () => void;
  onReload: () => void;
  onSaved: () => void;
}) {
  const { api } = useAccounting();
  const { id, code, name, deductible, status, version } = account;
  return (
    <Modal title={`${code} ${name}`} description={C.ACCOUNTING_SECTION_LABELS[account.section]} onClose={onClose}>
      <SupplyForm
        schema={EditAccountSchema.transform(contractInput(C.AccountingAccountUpdateRequestSchema))}
        defaults={{ code, name, deductible, status, version }}
        preventUnchanged
        onReload={onReload}
        onSave={async (input) => {
          await api.updateAccount(id, input);
          onSaved();
        }}
      >
        <Field name="code" label="Código" required />
        <Field name="name" label="Nome" required />
        {account.postable && hasDeductible(account) && <Check name="deductible" label="Dedutível no Lucro Real" />}
        {account.postable && !account.automatic ? (
          <Field name="status" label="Situação" options={STATUS} required />
        ) : (
          account.postable && (
            <p className="text-sm text-muted-foreground">
              O CRM lança nesta conta sozinho: ela não pode ser inativada.
            </p>
          )
        )}
      </SupplyForm>
    </Modal>
  );
}

// ---------------------------------------------------------------- centros de custo

function CostCenters() {
  const { api, can } = useAccounting();
  const state = useLoad(useCallback(() => api.costCenters(), [api]));
  const [editing, setEditing] = useState<C.AccountingCostCenter | "new">();
  const notice = useNotice();
  if (!state.data) return <LoadState state={state} />;
  const manage = can("accounting.manage");
  const saved = (text: string) => {
    setEditing(undefined);
    notice.say(text);
    state.reload();
  };
  return (
    <Section title="Centros de custo">
      <p className="text-sm text-muted-foreground">
        Cada unidade já tem o seu. Crie outros para separar, por exemplo, Marketing ou Administrativo, e ligue cada um à
        categoria em Vínculos.
      </p>
      {notice.view}
      {manage && <Button onClick={() => setEditing("new")}>Novo centro de custo</Button>}
      <ul className="divide-y text-sm">
        {state.data.items.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
            <span className="min-w-0 flex-1 basis-48">
              <span className="font-medium">{c.name}</span>
              {c.unitId && <span className="block text-muted-foreground">Da unidade: muda em Unidades</span>}
            </span>
            {c.status === "inactive" && <SupplyBadge warning>Inativo</SupplyBadge>}
            {manage && !c.unitId && (
              <Button
                variant="outline"
                size="sm"
                className="min-h-11"
                aria-label={`Editar ${c.name}`}
                onClick={() => setEditing(c)}
              >
                Editar
              </Button>
            )}
          </li>
        ))}
      </ul>
      {editing === "new" && (
        <Modal
          title="Novo centro de custo"
          description="O nome aparece na DRE e no diário."
          onClose={() => setEditing(undefined)}
        >
          <SupplyForm
            schema={C.AccountingCostCenterCreateRequestSchema}
            defaults={{ name: "" }}
            label="Criar"
            onSave={async (input) => {
              await api.createCostCenter(input);
              saved("Centro de custo criado.");
            }}
          >
            <Field name="name" label="Nome" required />
          </SupplyForm>
        </Modal>
      )}
      {editing && editing !== "new" && (
        <Modal title={editing.name} description="Centro de custo" onClose={() => setEditing(undefined)}>
          <SupplyForm
            schema={z
              .object({ name: z.string(), status: z.string(), version: z.number() })
              .transform(contractInput(C.AccountingCostCenterUpdateRequestSchema))}
            defaults={{ name: editing.name, status: editing.status, version: editing.version }}
            preventUnchanged
            onReload={() => {
              setEditing(undefined);
              state.reload();
            }}
            onSave={async (input) => {
              await api.updateCostCenter(editing.id, input);
              saved("Centro de custo salvo.");
            }}
          >
            <Field name="name" label="Nome" required />
            <Field name="status" label="Situação" options={{ active: "Ativo", inactive: "Inativo" }} required />
          </SupplyForm>
        </Modal>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- início

function Start({ context, onChanged }: { context: C.AccountingContext; onChanged: () => void }) {
  const { api, can } = useAccounting();
  const notice = useNotice();
  const editable = can("accounting.manage") && !context.startLocked;
  return (
    <Section title="Início do Contábil">
      <p className="text-sm">
        O Contábil começa em <strong>{monthLabel(context.startMonth)}</strong>. O que aconteceu antes entra resumido no
        primeiro dia, em “Saldos de implantação”, sem receita nem despesa.
      </p>
      {context.startLocked && (
        <p className="text-sm text-muted-foreground">
          Já existe mês fechado: para mudar o início, reabra os meses em Fechamento do mês.
        </p>
      )}
      {notice.view}
      {editable && (
        <div className="max-w-sm">
          <SupplyForm
            key={context.startMonth}
            schema={C.AccountingSettingsUpdateRequestSchema}
            defaults={{ startMonth: context.startMonth }}
            label="Mudar o início"
            preventUnchanged
            onSave={async (input) => {
              await api.updateSettings(input);
              notice.say("Início alterado.");
              onChanged();
            }}
          >
            <Field name="startMonth" label="Primeiro mês" type="month" help="Muda até o primeiro fechamento." />
          </SupplyForm>
        </div>
      )}
    </Section>
  );
}
