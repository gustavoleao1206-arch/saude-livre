"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { RecordActions } from "@/components/ds/record-actions";
import { Button } from "@/components/ui/button";
import {
  AppliedFilters,
  Cell,
  Chip,
  Choice,
  DataTable,
  ListFooter,
  Panel,
  Problem,
  Row,
  SearchBox,
  shortDate,
  Toolbar,
} from "@/features/finance/workspace/ui";
import { oneOf, useFinanceUrl, useRemembered, validId } from "@/features/finance/workspace/url";
import { useList } from "@/features/finance/workspace/use-list";
import { LoadState, Modal, useCommerce, useDebounced, useLoad } from "@/features/sales/shared";
import { CompaniesFrame, CompaniesGate, ImportButton, Summary, importHref, useSummary } from "./frame";
import { CompanyForm } from "./company-form";
import { CompanyStatusDialog } from "./company-status";
import { ContractDialog } from "./contract-form";
import { useListPlace } from "./place";
import { rowClick } from "./view";

export function CompaniesWorkspace() {
  return (
    <CompaniesGate title="Empresas e contratos">
      <Companies />
    </CompaniesGate>
  );
}
type Task =
  | { kind: "create" }
  | { kind: "edit"; id: string }
  | { kind: "contract"; id: string }
  | { kind: "status"; company: C.ClientCompanyListItem };

function Companies() {
  const router = useRouter();
  const { companies, session, network } = useCommerce();
  const manage = network("companies.manage");
  const { params, update } = useFinanceUrl();
  const [search, setSearch] = useRemembered("companies");
  const [task, setTask] = useState<Task | null>(null);
  const q = useDebounced(search.trim());
  const status = oneOf(["active", "inactive"] as const, params.get("situacao"));
  const unitId = validId(params.get("unidade"));
  const summary = useSummary(unitId);
  const list = useList(
    useCallback(
      (cursor) =>
        companies.companies({ status: status ?? undefined, unitId: unitId ?? undefined, q: q || undefined, cursor }),
      [companies, status, unitId, q],
    ),
  );
  const leave = useListPlace("/empresas", list, params.toString());
  const open = (id: string) => {
    leave();
    router.push(`/empresas/${id}`);
  };
  const refresh = (message: string) => {
    setTask(null);
    list.reload();
    summary.reload();
    toast.success(message);
  };
  const clear = () => {
    setSearch("");
    update({ situacao: null, unidade: null });
  };
  const unitName = session.units.find((u) => u.id === unitId)?.name;
  return (
    <CompaniesFrame
      title="Empresas e contratos"
      tab="companies"
      action={
        manage && (
          <>
            <ImportButton className="flex-1 sm:flex-none" />
            <Button variant="outline" className="bg-card" onClick={() => setTask({ kind: "create" })}>
              <Plus aria-hidden="true" />
              Nova empresa
            </Button>
          </>
        )
      }
    >
      <Problem state={summary} />
      <Summary
        state={summary}
        active={status === "active" ? "active" : null}
        onFilter={(key) =>
          key === "active"
            ? update({ situacao: status === "active" ? null : "active" })
            : router.push(`/empresas/contratos?vigencia=${key}${unitId ? `&unidade=${unitId}` : ""}`)
        }
      />
      <div className="space-y-2">
        <Toolbar>
          <SearchBox
            label="Buscar empresa ou convênio"
            placeholder="CNPJ, razão social ou nome fantasia"
            value={search}
            onChange={setSearch}
          />
          <Choice
            label="Situação"
            value={status ?? ""}
            options={[
              ["", "Todas"],
              ["active", "Ativas"],
              ["inactive", "Inativas"],
            ]}
            onChange={(v) => update({ situacao: v || null })}
          />
          <UnitChoice value={unitId} onChange={(v) => update({ unidade: v })} />
        </Toolbar>
        <AppliedFilters
          items={[
            ...(status
              ? [
                  {
                    key: "status",
                    label: status === "active" ? "Ativas" : "Inativas",
                    onRemove: () => update({ situacao: null }),
                  },
                ]
              : []),
            ...(unitId && unitName
              ? [{ key: "unit", label: `Atendidas em ${unitName}`, onRemove: () => update({ unidade: null }) }]
              : []),
          ]}
          onClear={clear}
        />
      </div>
      <Panel>
        {list.items.length > 0 && (
          <DataTable
            caption="Empresas"
            columns={[
              { label: "Empresa", kind: "main" },
              { label: "CNPJ", kind: "date" },
              { label: "Contratos vigentes", kind: "date" },
              { label: "Próximo vencimento", kind: "date" },
              { label: "Situação", kind: "aux" },
              { label: "Ações", kind: "action" },
            ]}
          >
            {list.items.map((c) => (
              <Row key={c.id} className="cursor-pointer" onClick={rowClick(() => open(c.id))}>
                <Cell kind="main">
                  <Link
                    href={`/empresas/${c.id}`}
                    onClick={leave}
                    className="font-semibold break-words underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {c.corporateName}
                  </Link>
                  {c.tradeName && (
                    <span className="block text-xs break-words text-muted-foreground">{c.tradeName}</span>
                  )}
                </Cell>
                <Cell kind="date">{C.formatCnpj(c.cnpj)}</Cell>
                <Cell kind="date" label="Contratos vigentes">
                  {c.contractsInForce || <span className="text-muted-foreground">Nenhum</span>}
                </Cell>
                <Cell kind="date" label="Próximo vencimento">
                  {c.nextEndsOn ? shortDate(c.nextEndsOn) : <span className="text-muted-foreground">Sem data</span>}
                </Cell>
                <Cell kind="aux">
                  <Chip tone={c.status === "active" ? "success" : "neutral"}>
                    {c.status === "active" ? "Ativa" : "Inativa"}
                  </Chip>
                </Cell>
                <Cell kind="action">
                  <RecordActions
                    label={c.corporateName}
                    items={[
                      { key: "open", label: "Abrir ficha", onSelect: () => open(c.id) },
                      ...(manage
                        ? [
                            {
                              key: "import",
                              label: "Importar contrato",
                              disabledReason: c.status === "active" ? null : "Reative a empresa para importar.",
                              onSelect: () => router.push(importHref({ companyId: c.id })),
                            },
                            {
                              key: "contract",
                              label: "Novo contrato",
                              disabledReason: c.status === "active" ? null : "Reative a empresa para contratar.",
                              onSelect: () => setTask({ kind: "contract", id: c.id }),
                            },
                            { key: "edit", label: "Editar", onSelect: () => setTask({ kind: "edit", id: c.id }) },
                            {
                              key: "status",
                              label: c.status === "active" ? "Desativar" : "Reativar",
                              ...(c.status === "active" && { tone: "danger" as const }),
                              onSelect: () => setTask({ kind: "status", company: c }),
                            },
                          ]
                        : []),
                    ]}
                  />
                </Cell>
              </Row>
            ))}
          </DataTable>
        )}
        <ListFooter
          list={list}
          noun={["empresa", "empresas"]}
          filtered={!!q || !!status || !!unitId}
          onClear={clear}
          empty={
            manage
              ? {
                  title: "Nenhuma empresa cadastrada",
                  description: "Anexe o PDF para preencher a empresa, as condições e os preços.",
                  action: <ImportButton label="Importar primeiro contrato" />,
                }
              : { title: "Nenhuma empresa cadastrada", description: "Quem cuida da rede cadastra as empresas." }
          }
        />
      </Panel>
      {task?.kind === "create" && (
        <Modal
          title="Nova empresa"
          description="O CNPJ e a razão social são obrigatórios."
          onClose={() => setTask(null)}
        >
          <CompanyForm
            onDone={(saved) => {
              setTask(null);
              toast.success("Empresa cadastrada.");
              open(saved.id);
            }}
          />
        </Modal>
      )}
      {task?.kind === "edit" && (
        <EditCompany
          id={task.id}
          onClose={() => setTask(null)}
          onDone={() => refresh("Empresa atualizada.")}
          onConflict={list.reload}
        />
      )}
      {task?.kind === "contract" && (
        <ContractDialog
          companyId={task.id}
          onClose={() => setTask(null)}
          onDone={(saved) => {
            leave();
            router.push(`/empresas/contratos/${saved.id}`);
          }}
        />
      )}
      {task?.kind === "status" && (
        <CompanyStatusDialog company={task.company} onClose={() => setTask(null)} onDone={refresh} />
      )}
    </CompaniesFrame>
  );
}

function EditCompany({
  id,
  onClose,
  onDone,
  onConflict,
}: {
  id: string;
  onClose: () => void;
  onDone: () => void;
  onConflict: () => void;
}) {
  const { companies } = useCommerce();
  const state = useLoad(useCallback(() => companies.company(id), [companies, id]));
  return (
    <Modal title="Editar empresa" description="O CNPJ e o histórico não mudam." onClose={onClose}>
      {state.data ? (
        <CompanyForm
          key={state.data.version}
          company={state.data}
          onDone={onDone}
          onConflict={() => {
            state.reload();
            onConflict();
          }}
        />
      ) : (
        <LoadState state={state} />
      )}
    </Modal>
  );
}

/** As unidades que a pessoa consulta: com uma só, não há o que escolher. */
export function UnitChoice({ value, onChange }: { value: string | null; onChange: (value: string | null) => void }) {
  const { session, canAt } = useCommerce();
  const units = session.units.filter((u) => canAt(u.id, "companies.read"));
  if (units.length < 2) return null;
  return (
    <Choice
      label="Unidade"
      className="sm:max-w-48"
      value={value ?? ""}
      options={[["", "Todas"], ...units.map((u) => [u.id, u.name] as const)]}
      onChange={(v) => onChange(v || null)}
    />
  );
}
