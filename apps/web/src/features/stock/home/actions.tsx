"use client";
import Link from "next/link";
import { ArrowRightLeft, ChevronDown, Ellipsis, Plus } from "lucide-react";
import type { PermissionCode } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { unitsWithPermission } from "@/lib/session/unit-permissions";
import { useStock } from "../shared";
import { uiScope } from "../workspace/model";
import { useWorkspace } from "../workspace/rollout";

/**
 * Uma ação principal ("Nova entrada") e o resto em dois menus. Com outra unidade na tela, ou todas, a operação pede
 * antes a unidade de origem, para nada ser lançado na unidade errada.
 */
export function HomeActions({ unit, selectOrigin }: { unit?: string; selectOrigin: () => void }) {
  const { session, unitId, can } = useStock();
  const { show } = useWorkspace();
  const ready = unit === unitId;
  const allowed = (key: PermissionCode) =>
    ready
      ? can(key)
      : unitsWithPermission(session, key).some(
          (u) => (!unit || unit === u.id) && unitsWithPermission(session, "stock.read").some((r) => r.id === u.id),
        );
  const scope = uiScope(unit);
  const moves = [
    allowed("stock.transfer") && ["/estoque/transferencias/enviar", "Transferir para outra unidade"],
    allowed("stock.transfer.request") && ["/estoque/transferencias/pedir", "Pedir transferência"],
    allowed("applications.write") && ["/aplicacoes", "Confirmar aplicação"],
    allowed("stock.loss") && [`/estoque/lotes?${scope}`, "Registrar perda por lote"],
    (allowed("stock.count") || allowed("stock.adjust")) && ["/estoque/inventarios", "Contar o estoque (inventário)"],
  ].filter((v) => v !== false) as [string, string][];
  const more = [
    ["/estoque/saidas?" + scope, "Consultar saídas"],
    ["/estoque/aprovacoes", "Aprovações"],
    ["/estoque/cadastro-pendente?" + scope, "Cadastro pendente"],
    ["/catalogo", "Catálogo de vacinas e insumos"],
    can("purchases.read") && ["/compras", "Compras"],
    can("suppliers.read") && ["/fornecedores", "Fornecedores"],
    [`/estoque?painel=indicadores&${scope}`, "Indicadores e resumo diário"],
    ["/estoque/historico?unitId=" + (unit ?? "0"), can("reports.export") ? "Histórico e exportação" : "Histórico"],
  ].filter((v) => v !== false) as [string, string][];
  return (
    <div className="flex items-center gap-2 print:hidden">
      {allowed("stock.receive") &&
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
      {moves.length > 0 &&
        (ready ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" aria-label="Movimentar" className="max-sm:size-10 max-sm:px-0">
                <ArrowRightLeft />
                <span className="max-sm:sr-only">Movimentar</span>
                <ChevronDown className="size-3.5 max-sm:hidden" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              {moves.map(([href, label]) => (
                <DropdownMenuItem key={href} asChild>
                  <Link href={href}>{label}</Link>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <Button
            variant="outline"
            aria-label="Movimentar"
            className="max-sm:size-10 max-sm:px-0"
            onClick={selectOrigin}
          >
            <ArrowRightLeft />
            <span className="max-sm:sr-only">Movimentar</span>
          </Button>
        ))}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="icon" title="Mais ações" aria-label="Mais ações">
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          {more.map(([href, label]) => (
            <DropdownMenuItem key={href} asChild>
              <Link href={href}>{label}</Link>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => show("central")}>Usar a central anterior</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
