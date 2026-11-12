"use client";
// Painel da área logada (revisão final do M01, F1). Nada aqui é inventado: os blocos de Vendas,
// Aplicações, Agendamentos e Estoque ficam num estado honesto até os módulos existirem, e o cartão
// "Seu acesso" mostra só o que veio da sessão no servidor (GET /me → SessionContext). Os dados
// fictícios de demonstração vivem apenas na vitrine (/dev/design-system) e nos testes.
import Link from "next/link";
import { ArrowRight, Boxes, CalendarDays, ShoppingBag, Syringe, UserRound, type LucideIcon } from "lucide-react";
import { ADMIN_GROUP_LABEL, visibleNavigation } from "@/config/navigation";
import { formatDateTimeIn } from "@/lib/format";
import { useActiveUnit, useSession } from "@/lib/session/session-provider";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ds/page-header";

/** Blocos que dependem de módulos ainda não implantados (numeração do ROADMAP). */
export const UPCOMING_BLOCKS: readonly { id: string; label: string; module: string; icon: LucideIcon }[] = [
  { id: "sales", label: "Vendas do dia", module: "Vendas e caixa (M05)", icon: ShoppingBag },
  { id: "applications", label: "Aplicações do dia", module: "Registro de aplicações (M08)", icon: Syringe },
  { id: "appointments", label: "Agendamentos de hoje", module: "Agendamentos (M07)", icon: CalendarDays },
  { id: "stock", label: "Lotes vencendo em 30 dias", module: "Estoque de vacinas (M04)", icon: Boxes },
];

function UpcomingBlock({ label, module, icon: Icon }: (typeof UPCOMING_BLOCKS)[number]) {
  return (
    <Card className="shadow-sm">
      <CardContent>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">{label}</h2>
          <span className="rounded-lg bg-secondary p-2 text-secondary-foreground">
            <Icon className="size-4" aria-hidden="true" />
          </span>
        </div>
        <p className="mt-3 text-base font-semibold">Ainda sem dados</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Disponível quando o módulo de {module} for implantado.
        </p>
      </CardContent>
    </Card>
  );
}

function Info({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 break-words text-sm font-medium">{children}</dd>
    </div>
  );
}

export function Dashboard() {
  const { user, tenant, units, permissions, session } = useSession();
  const { activeUnit } = useActiveUnit();
  const shortcuts = [
    ...(visibleNavigation(permissions).find((group) => group.label === ADMIN_GROUP_LABEL)?.items ?? []),
    { id: "profile", label: "Meu perfil", href: "/meu-perfil", icon: UserRound },
  ];
  const mfa = user.mfaEnrolled
    ? "Ativa"
    : user.mfaRequired
      ? "Obrigatória — cadastro pendente"
      : "Opcional — não ativada (ative em Meu perfil)";
  return (
    <>
      <PageHeader
        title="Dashboard"
        breadcrumb={[{ label: "Visão geral" }, { label: "Dashboard" }]}
        description={`Visão geral da unidade ${activeUnit.name}.`}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {UPCOMING_BLOCKS.map((block) => (
          <UpcomingBlock key={block.id} {...block} />
        ))}
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-[1.65fr_1fr]">
        <Card className="min-w-0 shadow-sm">
          <CardHeader>
            <h2 className="font-semibold">Seu acesso</h2>
            <p className="mt-1 text-xs text-muted-foreground">Dados da sua sessão atual, conferidos pelo servidor.</p>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-4 sm:grid-cols-2">
              <Info label="Usuário">{user.name}</Info>
              <Info label="Papel">{user.roleLabel}</Info>
              <Info label="Rede">{tenant.name}</Info>
              <Info label="Unidade ativa">
                {activeUnit.name} · {activeUnit.city}/{activeUnit.uf}
              </Info>
              <Info label="CNPJ da unidade">{activeUnit.legalEntityName}</Info>
              <Info label="Unidades com acesso">{units.length === 1 ? "1 unidade" : `${units.length} unidades`}</Info>
              <Info label="Verificação em duas etapas (MFA)">{mfa}</Info>
              <Info label="Sessão válida até">
                {formatDateTimeIn(session.expiresAt, activeUnit.timezone)}
                <span className="mt-1 block text-xs font-normal text-muted-foreground">
                  Horário da unidade. Antes disso, a sessão termina após o período sem uso definido pela administração.
                </span>
              </Info>
            </dl>
          </CardContent>
        </Card>

        <Card className="shadow-sm">
          <CardHeader>
            <h2 className="font-semibold">Atalhos</h2>
            <p className="mt-1 text-xs text-muted-foreground">O que já funciona para o seu papel nesta etapa.</p>
          </CardHeader>
          <CardContent>
            <ul className="divide-y rounded-lg border">
              {shortcuts.map((item) => (
                <li key={item.id}>
                  <Link
                    href={item.href}
                    className="flex items-center gap-3 px-4 py-3 text-sm font-medium outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <item.icon className="size-4 text-muted-foreground" aria-hidden="true" />
                    {item.label}
                    <ArrowRight className="ml-auto size-4 text-muted-foreground" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
