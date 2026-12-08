import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { SessionContext } from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { Dashboard, UPCOMING_BLOCKS } from "./dashboard";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/features/appointments/data", () => ({
  createAppointmentsData: () => ({
    list: async () => ({ items: [], timezone: "America/Maceio" }),
    // (A5) O cartão da ocupação da grade: aqui, a unidade sem grade.
    occupancy: async ({ unitId, from, to }: { unitId: string; from: string; to: string }) => ({
      unitId,
      timezone: "America/Maceio",
      from,
      to,
      configured: false,
      capacity: 0,
      occupied: 0,
      confirmed: 0,
      occupancyRate: null,
      confirmationRate: null,
      days: [],
    }),
  }),
}));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
const mount = (session: SessionContext) =>
  render(
    <SessionProvider session={session}>
      <Dashboard />
    </SessionProvider>,
  );
const sessionOf = (profile: MockProfile, user: Partial<SessionContext["user"]> = {}): SessionContext => {
  const base = getMockSession(profile);
  // Estes testes preservam os blocos anteriores para quem não tem acesso gerencial.
  // O painel com permissão é exercitado em tests/dashboard/screens.test.tsx.
  return {
    ...base,
    user: { ...base.user, ...user },
    permissions: base.permissions.filter((p) => p !== "dashboard.management.read"),
    networkPermissions: base.networkPermissions.filter((p) => p !== "dashboard.management.read"),
  };
};

describe("Dashboard (sessão real, sem números inventados)", () => {
  it("blocos dos módulos futuros com estado honesto, sem valores fictícios", async () => {
    const session = sessionOf("admin");
    // Prazo da sessão noutro dia: o "06/11/2026" fixo do antigo painel não pode aparecer.
    const { container } = mount({ ...session, session: { ...session.session, expiresAt: "2026-11-12T03:00:00Z" } });
    expect(screen.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    for (const block of UPCOMING_BLOCKS) {
      const card = screen.getByRole("heading", { level: 2, name: block.label }).closest('[data-slot="card"]')!;
      expect(card).toHaveTextContent(`Disponível quando o módulo de ${block.module} for implantado.`);
    }
    expect(screen.getByText(/Vendas e caixa \(M05\)/)).toBeVisible();
    expect(screen.getByText(/Registro de aplicações \(M08\)/)).toBeVisible();
    expect(screen.getByRole("heading", { name: "Agendamentos de hoje" })).toBeVisible();
    expect(await screen.findByText(/lotes · Ver vencimentos/)).toBeVisible();
    // Nada dos antigos dados de demonstração: valores em reais, data fixa, pacientes e lotes fictícios.
    expect(container.textContent).not.toMatch(/R\$|06\/11\/2026|\(demo\)|DEMO-0|\*{3}\.\d{3}/);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("cartão 'Seu acesso' mostra só dados da sessão (rede, unidade ativa, papel, MFA e prazo)", () => {
    const session = sessionOf("admin", { name: "Luis Thiago Leão Amorim", roleLabel: "Administrador da rede" });
    mount({ ...session, session: { ...session.session, expiresAt: "2026-11-11T23:40:00Z" } });
    const card = within(
      screen.getByRole("heading", { name: "Seu acesso" }).closest('[data-slot="card"]') as HTMLElement,
    );
    const value = (label: string) => card.getByText(label).nextElementSibling;
    expect(value("Usuário")).toHaveTextContent("Luis Thiago Leão Amorim");
    expect(value("Papel")).toHaveTextContent("Administrador da rede");
    expect(value("Rede")).toHaveTextContent(session.tenant.name);
    expect(value("Unidade ativa")).toHaveTextContent("Ponta Verde · Maceió/AL");
    expect(value("CNPJ da unidade")).toHaveTextContent("Saúde Livre Alagoas · CNPJ demo 01");
    expect(value("Unidades com acesso")).toHaveTextContent("5 unidades");
    expect(value("Verificação em duas etapas (MFA)")).toHaveTextContent("Ativa");
    // 23:40 UTC no fuso da unidade ativa (America/Maceio, UTC−3).
    expect(value("Sessão válida até")).toHaveTextContent("11/11/2026, 20:40");
  });

  it("MFA opcional não aparece como pendente e os atalhos seguem as permissões", () => {
    mount(sessionOf("recepcao"));
    const card = within(
      screen.getByRole("heading", { name: "Seu acesso" }).closest('[data-slot="card"]') as HTMLElement,
    );
    expect(card.getByText("Verificação em duas etapas (MFA)").nextElementSibling).toHaveTextContent(
      "Opcional — não ativada (ative em Meu perfil)",
    );
    const shortcuts = within(
      screen.getByRole("heading", { name: "Atalhos" }).closest('[data-slot="card"]') as HTMLElement,
    );
    expect(shortcuts.getAllByRole("link").map((link) => link.textContent)).toEqual(["Meu perfil"]);
  });

  it("administrador vê os atalhos do Módulo 01", () => {
    mount(sessionOf("admin"));
    const shortcuts = within(
      screen.getByRole("heading", { name: "Atalhos" }).closest('[data-slot="card"]') as HTMLElement,
    );
    expect(shortcuts.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/unidades",
      "/usuarios",
      "/papeis",
      "/auditoria",
      "/importar-planilhas",
      "/configuracoes",
      "/meu-perfil",
    ]);
  });
});

it("sem stock.read oculta o cartão de vencimentos", () => {
  const session = sessionOf("admin");
  mount({ ...session, permissions: session.permissions.filter((p) => p !== "stock.read") });
  expect(screen.queryByRole("heading", { name: "Lotes vencendo em 30 dias" })).not.toBeInTheDocument();
});
