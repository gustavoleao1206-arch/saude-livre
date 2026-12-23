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
  Cell,
  Chip,
  DataTable,
  Facts,
  ListFooter,
  Loading,
  Panel,
  plural,
  Problem,
  Row,
} from "@/features/finance/workspace/ui";
import { useList } from "@/features/finance/workspace/use-list";
import { Modal, useCommerce, useLoad } from "@/features/sales/shared";
import { CompanyForm } from "./company-form";
import { CompanyStatusDialog } from "./company-status";
import { ContractDialog } from "./contract-form";
import { CompaniesFrame, CompaniesGate, ImportButton } from "./frame";
import { Documents, History } from "./records";
import { period, rowClick, StatusChip, ValidityText } from "./view";

const BACK = { path: "/empresas", label: "Empresas" };

export function CompanyWorkspace({ id }: { id: string }) {
  return (
    <CompaniesGate title="Empresa">
      <Company id={id} />
    </CompaniesGate>
  );
}
function Company({ id }: { id: string }) {
  const router = useRouter();
  const { companies, network } = useCommerce();
  const manage = network("companies.manage");
  const state = useLoad(useCallback(() => companies.company(id), [companies, id]));
  const contracts = useList(useCallback((cursor) => companies.contracts({ companyId: id, cursor }), [companies, id]));
  const [task, setTask] = useState<"edit" | "status" | "contract" | null>(null);
  const [round, setRound] = useState(0);
  const c = state.data;
  if (!c)
    return (
      <CompaniesFrame title="Empresa" back={BACK}>
        <Problem state={state} />
        {!state.error && <Loading />}
      </CompaniesFrame>
    );
  const refresh = (message: string) => {
    setTask(null);
    state.reload();
    contracts.reload();
    setRound((n) => n + 1);
    toast.success(message);
  };
  const stale = () => {
    setTask(null);
    state.reload();
    toast.warning("A empresa mudou enquanto você olhava. Confira os dados de novo.");
  };
  const active = c.status === "active";
  return (
    <CompaniesFrame
      title={c.corporateName}
      back={BACK}
      description={
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {c.tradeName && <span>{c.tradeName}</span>}
          <span className="tabular-nums">{C.formatCnpj(c.cnpj)}</span>
          <Chip tone={active ? "success" : "neutral"}>{active ? "Ativa" : "Inativa"}</Chip>
        </span>
      }
      action={
        manage && (
          <>
            {active && (
              <ImportButton from={{ companyId: c.id }} label="Importar contrato" className="flex-1 sm:flex-none" />
            )}
            {active && (
              <Button variant="outline" className="bg-card" onClick={() => setTask("contract")}>
                <Plus aria-hidden="true" />
                Novo contrato
              </Button>
            )}
            <RecordActions
              label={c.corporateName}
              items={[
                { key: "edit", label: "Editar cadastro", onSelect: () => setTask("edit") },
                {
                  key: "status",
                  label: active ? "Desativar" : "Reativar",
                  ...(active && { tone: "danger" as const }),
                  onSelect: () => setTask("status"),
                },
              ]}
            />
          </>
        )
      }
    >
      <Problem state={state} />
      <div className="grid items-start gap-4 @4xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          <Panel title="Contratos" aside={<Count list={contracts} />}>
            {contracts.items.length > 0 && (
              <DataTable
                caption={`Contratos de ${c.corporateName}`}
                columns={[
                  { label: "Contrato", kind: "main" },
                  { label: "Unidades", kind: "date" },
                  { label: "Vigência", kind: "date" },
                  { label: "Situação", kind: "aux" },
                ]}
              >
                {contracts.items.map((k) => (
                  <Row
                    key={k.id}
                    className="cursor-pointer"
                    onClick={rowClick(() => router.push(`/empresas/contratos/${k.id}`))}
                  >
                    <Cell kind="main">
                      <Link
                        href={`/empresas/contratos/${k.id}`}
                        className="font-semibold underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        Contrato nº {k.number}
                      </Link>
                      <span className="block text-xs break-words text-muted-foreground">
                        {[k.externalNumber, plural(k.salesCount, "venda", "vendas")].filter(Boolean).join(" · ")}
                      </span>
                    </Cell>
                    <Cell kind="date" className="whitespace-normal">
                      {k.units.map((u) => u.name).join(", ")}
                    </Cell>
                    <Cell kind="date">{period(k)}</Cell>
                    <Cell kind="aux">
                      <StatusChip contract={k} />
                      <ValidityText contract={k} />
                    </Cell>
                  </Row>
                ))}
              </DataTable>
            )}
            <ListFooter
              list={contracts}
              noun={["contrato", "contratos"]}
              filtered={false}
              empty={{
                title: "Nenhum contrato nas suas unidades",
                description: "Anexe o PDF para preencher as condições e os preços.",
                action:
                  manage && active ? <ImportButton from={{ companyId: c.id }} label="Importar contrato" /> : undefined,
              }}
            />
          </Panel>
          <Panel title="Documentos">
            <Documents of="company" id={c.id} />
          </Panel>
        </div>
        <div className="min-w-0 space-y-4">
          <Panel title="Dados da empresa">
            <div className="@container space-y-4 p-4">
              <Facts items={companyFacts(c)} />
              {c.contactHidden ? (
                <p className="border-t pt-3 text-xs text-muted-foreground">
                  O contato aparece só para quem cuida das empresas da rede.
                </p>
              ) : (
                <div className="border-t pt-3">
                  <Facts
                    items={[
                      ["Contato", c.contact?.name || "Não informado"],
                      ["Telefone", c.contact?.phone ? C.formatPhone(c.contact.phone) : "Não informado"],
                      ["E-mail", c.contact?.email || "Não informado"],
                    ]}
                  />
                </div>
              )}
            </div>
          </Panel>
          <Panel title="Histórico">
            <History of="company" id={c.id} refresh={round} />
          </Panel>
        </div>
      </div>
      {task === "edit" && (
        <Modal title="Editar empresa" description="O CNPJ e o histórico não mudam." onClose={() => setTask(null)}>
          <CompanyForm company={c} onDone={() => refresh("Empresa atualizada.")} onConflict={stale} />
        </Modal>
      )}
      {task === "status" && (
        <CompanyStatusDialog company={c} onClose={() => setTask(null)} onDone={refresh} onConflict={stale} />
      )}
      {task === "contract" && (
        <ContractDialog
          companyId={c.id}
          onClose={() => setTask(null)}
          onDone={(saved) => router.push(`/empresas/contratos/${saved.id}`)}
        />
      )}
    </CompaniesFrame>
  );
}
function Count({ list }: { list: { items: readonly unknown[]; next: string | null } }) {
  if (!list.items.length) return null;
  return (
    <span className="text-xs text-muted-foreground tabular-nums">
      {list.items.length}
      {list.next && "+"}
    </span>
  );
}
function companyFacts(c: C.ClientCompany) {
  const a = c.address;
  const line = [
    [a.street, a.number].filter(Boolean).join(", "),
    a.complement,
    a.district,
    [a.city, a.uf].filter(Boolean).join("/"),
    a.postalCode && `CEP ${C.formatCep(a.postalCode)}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return [
    ["E-mail de cobrança", c.billingEmail || "Não informado"],
    ["Endereço", line || "Não informado"],
    ["Inscrição estadual", c.stateRegistration || "Não informada"],
    ["Inscrição municipal", c.municipalRegistration || "Não informada"],
  ] as const;
}
