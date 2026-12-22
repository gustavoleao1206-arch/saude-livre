"use client";
import Link from "next/link";
import { Banknote, ChartNoAxesColumn, ClipboardCheck, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { registerSetupHref } from "@/features/sales/pdv/return";
import { CommercePage, useCommerce } from "@/features/sales/shared";
import { useSession } from "@/lib/session/session-provider";
import { CashReview } from "./review";

/**
 * (ADR-0063, 2.3) A entrada do Financeiro para as mesmas sessões do balcão: conferência, sangrias, suprimentos e
 * diferenças. É a tela de conferência de Aprovações, com as mesmas permissões e rotas. Não há segunda gaveta.
 */
export function CashManagementPage() {
  const { permissions } = useSession();
  const read = permissions.includes("finance.read");
  const finance = read || permissions.includes("finance.write");
  const approve = permissions.includes("sales.approve");
  return (
    <CommercePage
      title="Gestão de caixas"
      finance={finance}
      permission={read ? "finance.read" : finance ? "finance.write" : "sales.approve"}
    >
      <Shortcuts />
      {(finance || approve) && <CashReview />}
    </CommercePage>
  );
}
function Shortcuts() {
  const { can } = useCommerce();
  const links = [
    can("sales.cash.operate") && (["/caixa", "Meu caixa", Wallet] as const),
    can("finance.read") && ([registerSetupHref("/financeiro/caixas"), "Cadastro de caixas", Banknote] as const),
    can("sales.approve") && (["/vendas/aprovacoes", "Pedidos e aprovações", ClipboardCheck] as const),
    can("sales.read") && (["/vendas/relatorios", "Relatórios e diferenças", ChartNoAxesColumn] as const),
  ].filter((l) => !!l);
  return (
    <div className="flex flex-wrap gap-2">
      {links.map(([href, label, Icon]) => (
        <Button key={href} asChild variant="outline">
          <Link href={href} prefetch={false}>
            <Icon aria-hidden />
            {label}
          </Link>
        </Button>
      ))}
    </div>
  );
}
