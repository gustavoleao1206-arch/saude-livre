"use client";
// (ADR-0062) Os serviços vendáveis no mesmo padrão de leitura da lista de preços: uma linha por serviço, a situação e
// as ações à direita. Cadastro, edição, desativação e reativação são os mesmos da tela anterior (price-parts).
import { useCallback, useState } from "react";
import { Plus } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { RecordControls } from "@/components/ds/record-controls";
import { useCommerce, useCursor, ListState, Modal } from "../shared";
import { ServiceForm, ServiceStatusForm } from "../price-parts";
import { useLayoutWidth } from "./use-width";

export function ServicesTab({ onResult }: { onResult: (message: string) => void }) {
  const { sales, network } = useCommerce();
  const manage = network("sales.prices.manage");
  const services = useCursor(useCallback((cursor?: string) => sales.services({ cursor }), [sales]));
  const [ref, layout] = useLayoutWidth<HTMLElement>();
  const [editing, setEditing] = useState<C.SaleService | "new" | null>(null);
  const [toggle, setToggle] = useState<C.SaleService | null>(null);
  const status = (s: C.SaleService) => (
    <span
      className={`inline-flex rounded px-1.5 py-0.5 text-xs font-medium ${s.status === "active" ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" : "bg-muted text-muted-foreground"}`}
    >
      {s.status === "active" ? "Ativo" : "Desativado"}
    </span>
  );
  const actions = (s: C.SaleService) =>
    manage && (
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {s.status !== "active" && (
          <Button
            variant="outline"
            size="sm"
            className="h-9"
            aria-label={`Reativar ${s.name}`}
            onClick={() => setToggle(s)}
          >
            Reativar
          </Button>
        )}
        <RecordControls
          label={s.name}
          edit={{ onSelect: () => setEditing(s), disabledReason: null }}
          remove={{
            effect: "deactivate",
            recordName: "este serviço",
            disabledReason: s.status !== "active" ? "Este serviço já está inativo." : null,
            onConfirm: async () => {
              await sales.deactivateService(s.id, { version: s.version });
              services.reload();
              onResult("Situação do serviço atualizada.");
            },
          }}
        />
      </div>
    );
  return (
    <section ref={ref} aria-labelledby="servicos-titulo" className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id="servicos-titulo" className="text-lg font-semibold">
          Serviços vendáveis
        </h2>
        {manage && (
          <Button variant="outline" className="ms-auto" onClick={() => setEditing("new")}>
            <Plus aria-hidden />
            Novo serviço
          </Button>
        )}
      </div>
      {services.items.length > 0 &&
        (layout === "list" ? (
          <ul aria-label="Serviços vendáveis" className="divide-y rounded-lg border bg-card">
            {services.items.map((s) => (
              <li key={s.id} className="space-y-2 p-3">
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 font-medium break-words">{s.name}</p>
                  {status(s)}
                </div>
                {s.description && <p className="text-sm break-words text-muted-foreground">{s.description}</p>}
                {actions(s)}
              </li>
            ))}
          </ul>
        ) : (
          <div className="rounded-lg border bg-card">
            <table className="w-full table-fixed border-separate border-spacing-0 text-sm">
              <caption className="sr-only">Serviços vendáveis</caption>
              <colgroup>
                <col />
                <col className="w-[8rem]" />
                {manage && <col className="w-[13rem]" />}
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className={th}>
                    Serviço
                  </th>
                  <th scope="col" className={th}>
                    Situação
                  </th>
                  {manage && (
                    <th scope="col" className={`${th} text-right`}>
                      Ações
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {services.items.map((s) => (
                  <tr key={s.id} className="group hover:bg-muted/50 focus-within:bg-muted/50">
                    <td className={td}>
                      <div className="font-medium break-words">{s.name}</div>
                      {s.description && (
                        <div className="line-clamp-2 text-xs break-words text-muted-foreground">{s.description}</div>
                      )}
                    </td>
                    <td className={td}>{status(s)}</td>
                    {manage && <td className={td}>{actions(s)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      <ListState
        list={services}
        empty={{ title: "Nenhum serviço cadastrado", description: "Os serviços vendáveis aparecem aqui." }}
      />
      {editing && (
        <Modal title={editing === "new" ? "Novo serviço" : "Editar serviço"} onClose={() => setEditing(null)}>
          <ServiceForm
            service={editing}
            onDone={() => {
              setEditing(null);
              services.reload();
              onResult("Serviço salvo.");
            }}
          />
        </Modal>
      )}
      {toggle && (
        <Modal
          title={toggle.status === "active" ? "Desativar serviço" : "Reativar serviço"}
          onClose={() => setToggle(null)}
        >
          <ServiceStatusForm
            service={toggle}
            onDone={() => {
              setToggle(null);
              services.reload();
              onResult("Situação do serviço atualizada.");
            }}
          />
        </Modal>
      )}
    </section>
  );
}
const th =
  "sticky top-20 z-10 border-b bg-card px-3 py-2 text-left text-xs font-semibold whitespace-nowrap text-muted-foreground first:rounded-tl-lg last:rounded-tr-lg";
const td = "border-b px-3 py-2 align-middle group-last:border-b-0";
