"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { RecordActions, type RecordAction } from "@/components/ds/record-actions";
import { Button } from "@/components/ui/button";
import {
  AppliedFilters,
  Cell,
  Choice,
  DataTable,
  ListFooter,
  Panel,
  Problem,
  Row,
  SearchBox,
  Toolbar,
} from "@/features/finance/workspace/ui";
import { oneOf, useFinanceUrl, useRemembered, validId } from "@/features/finance/workspace/url";
import { useList } from "@/features/finance/workspace/use-list";
import { allPages, useCommerce, useDebounced, useLoad } from "@/features/sales/shared";
import { UnitChoice } from "./companies";
import { ContractDialog } from "./contract-form";
import { CloseContractDialog } from "./contract-status";
import { CompaniesFrame, CompaniesGate, ImportButton, importHref, Summary, useSummary } from "./frame";
import { useListPlace } from "./place";
import { period, rowClick, StatusChip, ValidityText } from "./view";

export function ContractsWorkspace() {
  return (
    <CompaniesGate title="Empresas e contratos">
      <Contracts />
    </CompaniesGate>
  );
}
type Task = { kind: "create" } | { kind: "edit"; id: string } | { kind: "close"; contract: C.CompanyContractListItem };

function Contracts() {
  const router = useRouter();
  const { companies, session, network } = useCommerce();
  const manage = network("companies.manage");
  const { params, update } = useFinanceUrl();
  const [search, setSearch] = useRemembered("contracts");
  const [task, setTask] = useState<Task | null>(null);
  const q = useDebounced(search.trim());
  const status = oneOf(C.COMPANY_CONTRACT_STATUSES, params.get("situacao"));
  const validity = oneOf(C.CONTRACT_VALIDITY_FILTERS, params.get("vigencia"));
  const unitId = validId(params.get("unidade"));
  const companyId = validId(params.get("empresa"));
  const summary = useSummary(unitId);
  const options = useLoad(
    useCallback(() => allPages((cursor) => companies.companies({ cursor, limit: 100 })), [companies]),
  );
  const list = useList(
    useCallback(
      (cursor) =>
        companies.searchContracts({
          q: q || undefined,
          status: status ?? undefined,
          validity: validity ?? undefined,
          unitId: unitId ?? undefined,
          companyId: companyId ?? undefined,
          cursor,
        }),
      [companies, q, status, validity, unitId, companyId],
    ),
  );
  const leave = useListPlace("/empresas/contratos", list, params.toString());
  const open = (id: string) => {
    leave();
    router.push(`/empresas/contratos/${id}`);
  };
  const refresh = (message: string) => {
    setTask(null);
    list.reload();
    summary.reload();
    toast.success(message);
  };
  const clear = () => {
    setSearch("");
    update({ situacao: null, vigencia: null, unidade: null, empresa: null });
  };
  const unitName = session.units.find((u) => u.id === unitId)?.name;
  const company = options.data?.find((c) => c.id === companyId);
  const applied = [
    companyId && { key: "empresa", label: company?.corporateName ?? "Uma empresa" },
    status && { key: "situacao", label: C.COMPANY_CONTRACT_STATUS_LABELS[status] },
    validity && { key: "vigencia", label: C.CONTRACT_VALIDITY_FILTER_LABELS[validity] },
    unitId && unitName && { key: "unidade", label: `Atende ${unitName}` },
  ].flatMap((f) => (f ? [{ ...f, onRemove: () => update({ [f.key]: null }) }] : []));
  return (
    <CompaniesFrame
      title="Empresas e contratos"
      tab="contracts"
      action={
        manage && (
          <>
            <ImportButton className="flex-1 sm:flex-none" />
            <Button variant="outline" className="bg-card" onClick={() => setTask({ kind: "create" })}>
              <Plus aria-hidden="true" />
              Novo contrato
            </Button>
          </>
        )
      }
    >
      <Problem state={summary} />
      <Summary
        state={summary}
        active={validity === "in_force" || validity === "expiring" ? validity : null}
        onFilter={(key) =>
          key === "active"
            ? router.push(`/empresas?situacao=active${unitId ? `&unidade=${unitId}` : ""}`)
            : update({ vigencia: validity === key ? null : key, situacao: null })
        }
      />
      <div className="space-y-2">
        <Toolbar>
          <SearchBox
            label="Buscar contrato ou convênio"
            placeholder="CNPJ, empresa ou número"
            value={search}
            onChange={setSearch}
          />
          <Choice
            label="Empresa"
            className="sm:max-w-48"
            value={companyId ?? ""}
            options={[["", "Todas"], ...(options.data ?? []).map((c) => [c.id, c.corporateName] as const)]}
            onChange={(v) => update({ empresa: v || null })}
          />
          <UnitChoice value={unitId} onChange={(v) => update({ unidade: v })} />
          <Choice
            label="Situação"
            value={status ?? ""}
            options={[
              ["", "Todas"],
              ...C.COMPANY_CONTRACT_STATUSES.map((s) => [s, C.COMPANY_CONTRACT_STATUS_LABELS[s]] as const),
            ]}
            onChange={(v) => update({ situacao: v || null })}
          />
          <Choice
            label="Vigência"
            className="sm:max-w-44"
            value={validity ?? ""}
            options={[
              ["", "Todas"],
              ...C.CONTRACT_VALIDITY_FILTERS.map((v) => [v, C.CONTRACT_VALIDITY_FILTER_LABELS[v]] as const),
            ]}
            onChange={(v) => update({ vigencia: v || null })}
          />
        </Toolbar>
        <AppliedFilters items={applied} onClear={clear} />
      </div>
      <Panel>
        {list.items.length > 0 && (
          <DataTable
            caption="Contratos"
            columns={[
              { label: "Contrato e empresa", kind: "main" },
              { label: "Unidades", kind: "date" },
              { label: "Vigência", kind: "date" },
              { label: "Situação", kind: "aux" },
              { label: "Vendas", kind: "date" },
              { label: "Ações", kind: "action" },
            ]}
          >
            {list.items.map((c) => (
              <Row key={c.id} className="cursor-pointer" onClick={rowClick(() => open(c.id))}>
                <Cell kind="main">
                  <Link
                    href={`/empresas/contratos/${c.id}`}
                    onClick={leave}
                    className="font-semibold break-words underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Nº {c.number}
                    <span className="sr-only">, contrato</span> · {c.company.corporateName}
                  </Link>
                  <span className="block text-xs break-words text-muted-foreground">
                    {[
                      c.externalNumber && `No contrato: ${c.externalNumber}`,
                      c.payer === "beneficiary" ? "Convênio, pago pelo beneficiário" : "Pago pela empresa",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </Cell>
                <Cell kind="date" className="whitespace-normal">
                  {c.units.map((u) => u.name).join(", ")}
                </Cell>
                <Cell kind="date">{period(c)}</Cell>
                <Cell kind="aux">
                  <StatusChip contract={c} />
                  <ValidityText contract={c} />
                </Cell>
                <Cell kind="date" label="Vendas">
                  {c.salesCount}
                </Cell>
                <Cell kind="action">
                  <RecordActions
                    label={`contrato nº ${c.number}`}
                    items={contractActions(c, manage, {
                      open: () => open(c.id),
                      amend: () => router.push(importHref({ contractId: c.id })),
                      edit: () => setTask({ kind: "edit", id: c.id }),
                      close: () => setTask({ kind: "close", contract: c }),
                    })}
                  />
                </Cell>
              </Row>
            ))}
          </DataTable>
        )}
        <ListFooter
          list={list}
          noun={["contrato", "contratos"]}
          filtered={!!q || applied.length > 0}
          onClear={clear}
          empty={
            manage
              ? {
                  title: "Nenhum contrato cadastrado",
                  description: "Anexe o PDF para preencher a empresa, as condições e os preços.",
                  action: <ImportButton label="Importar primeiro contrato" />,
                }
              : { title: "Nenhum contrato cadastrado", description: "Quem cuida da rede cadastra os contratos." }
          }
        />
      </Panel>
      {(task?.kind === "create" || task?.kind === "edit") && (
        <ContractDialog
          contractId={task.kind === "edit" ? task.id : undefined}
          onClose={() => setTask(null)}
          onDone={(saved) => {
            if (task.kind === "edit") return refresh("Contrato atualizado.");
            leave();
            router.push(`/empresas/contratos/${saved.id}`);
          }}
        />
      )}
      {task?.kind === "close" && (
        <CloseContractDialog contract={task.contract} onClose={() => setTask(null)} onDone={refresh} />
      )}
    </CompaniesFrame>
  );
}

/** O que dá para fazer com o contrato, na mesma ordem na lista e na ficha. */
export function contractActions(
  c: Pick<C.CompanyContractListItem, "status" | "salesCount">,
  manage: boolean,
  on: { open?: () => void; amend: () => void; edit: () => void; close: () => void },
): RecordAction[] {
  const live = c.status === "draft" || c.status === "active";
  return [
    ...(on.open ? [{ key: "open", label: "Abrir ficha", onSelect: on.open }] : []),
    ...(manage && c.status === "active" ? [{ key: "amend", label: "Importar aditivo", onSelect: on.amend }] : []),
    ...(manage && c.status === "draft" ? [{ key: "edit", label: "Editar rascunho", onSelect: on.edit }] : []),
    ...(manage && live
      ? [
          {
            key: "close",
            label: c.salesCount === 0 ? "Cancelar contrato" : "Encerrar contrato",
            tone: "danger" as const,
            onSelect: on.close,
          },
        ]
      : []),
  ];
}
