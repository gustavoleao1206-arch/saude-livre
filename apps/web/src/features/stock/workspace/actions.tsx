"use client";
import { ArrowRightLeft, ArrowUpRight, Ellipsis, Plus, ClipboardCheck } from "lucide-react";
import Link from "next/link";
import type { PermissionCode } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { unitsWithPermission } from "@/lib/session/unit-permissions";
import { useStock } from "../shared";
import { useStockLocation } from "../center/url";
import { uiScope } from "./model";
import { useWorkspace } from "./rollout";
export function Actions({
  unit,
  vaccine,
  selectOrigin,
}: {
  unit?: string;
  vaccine?: string;
  selectOrigin: () => void;
}) {
  const { session, unitId, can } = useStock();
  const { params } = useStockLocation();
  const { toggle, redesignAvailable, show } = useWorkspace();
  const ready = unit === unitId;
  const allowed = (key: PermissionCode) =>
    ready
      ? can(key)
      : unitsWithPermission(session, key).some(
          (u) => (!unit || unit === u.id) && unitsWithPermission(session, "stock.read").some((r) => r.id === u.id),
        );
  const transfer = allowed("stock.transfer"),
    request = allowed("stock.transfer.request"),
    receive = allowed("stock.receive");
  const values = uiScope(unit, vaccine);
  const output = allowed("applications.write") || allowed("stock.loss");
  const adjust = allowed("stock.count") || allowed("stock.adjust");
  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      {receive &&
        (ready ? (
          <Button asChild>
            <Link href="/estoque/recebimentos/novo">
              <Plus />
              Nova entrada
            </Link>
          </Button>
        ) : (
          <Button onClick={selectOrigin}>
            <Plus />
            Nova entrada
          </Button>
        ))}
      {(transfer || request) &&
        (ready ? (
          <Button aria-label="Transferir" className="max-sm:size-10 max-sm:px-0" variant="outline" asChild>
            <Link href={"/estoque/transferencias/" + (transfer ? "enviar" : "pedir")}>
              <ArrowRightLeft />
              <span className="max-sm:sr-only">Transferir</span>
            </Link>
          </Button>
        ) : (
          <Button
            aria-label="Transferir"
            className="max-sm:size-10 max-sm:px-0"
            variant="outline"
            onClick={selectOrigin}
          >
            <ArrowRightLeft />
            <span className="max-sm:sr-only">Transferir</span>
          </Button>
        ))}
      {output &&
        (ready ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" aria-label="Registrar saída" className="max-sm:size-10 max-sm:px-0">
                <ArrowUpRight />
                <span className="max-sm:sr-only">Registrar saída</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-60">
              {can("applications.write") && (
                <DropdownMenuItem asChild>
                  <Link href="/aplicacoes">Confirmar aplicação</Link>
                </DropdownMenuItem>
              )}
              {can("stock.loss") && (
                <DropdownMenuItem asChild>
                  <Link href={"/estoque/lotes?" + values}>Registrar perda por lote</Link>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem asChild>
                <Link href={"/estoque/saidas?" + values}>Consultar saídas</Link>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <Button
            aria-label="Registrar saída"
            className="max-sm:size-10 max-sm:px-0"
            variant="outline"
            onClick={selectOrigin}
          >
            <ArrowUpRight />
            <span className="max-sm:sr-only">Registrar saída</span>
          </Button>
        ))}
      {vaccine &&
        adjust &&
        (ready ? (
          <Button variant="outline" asChild>
            <Link href="/estoque/inventarios">
              <ClipboardCheck />
              Ajuste por inventário
            </Link>
          </Button>
        ) : (
          <Button variant="outline" onClick={selectOrigin}>
            Ajuste por inventário
          </Button>
        ))}
      {!vaccine && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" title="Mais ações" aria-label="Mais ações">
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuItem asChild>
              <Link href="/estoque/aprovacoes">Aprovações</Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link href={"/estoque/cadastro-pendente?" + values}>Cadastro pendente</Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link href="/catalogo">Catálogo de vacinas e insumos</Link>
            </DropdownMenuItem>
            {can("purchases.read") && (
              <DropdownMenuItem asChild>
                <Link href="/compras">Compras</Link>
              </DropdownMenuItem>
            )}
            {can("suppliers.read") && (
              <DropdownMenuItem asChild>
                <Link href="/fornecedores">Fornecedores</Link>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem asChild>
              <Link href={"/estoque?painel=indicadores&" + values + "&periodo=" + (params.get("periodo") ?? "90")}>
                Indicadores e resumo diário
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link href={"/estoque/historico?unitId=" + (unit ?? "0")}>
                {can("reports.export") ? "Histórico e exportação" : "Histórico"}
              </Link>
            </DropdownMenuItem>
            {redesignAvailable && (
              <DropdownMenuItem onSelect={() => show("redesign")}>Usar a tela nova do estoque</DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={toggle}>Usar visão clássica</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
