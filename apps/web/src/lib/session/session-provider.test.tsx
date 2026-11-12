import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { SessionContext } from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { SessionProvider, SessionSync, useActiveUnit, useSession } from "./session-provider";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }) }));
vi.mock("./data", () => ({ changeActiveUnit: vi.fn() }));

function Probe() {
  const session = useSession();
  const { activeUnit } = useActiveUnit();
  return (
    <p>
      {session.user.name} · {session.permissions.length} permissões · {activeUnit.name}
    </p>
  );
}

function Shell({ layout, page }: { layout: SessionContext; page?: SessionContext }) {
  return (
    <SessionProvider session={layout}>
      <Probe />
      {page && <SessionSync session={page} />}
    </SessionProvider>
  );
}

describe("SessionSync (contexto validado pela página)", () => {
  const admin = getMockSession("admin");
  // Permissões revogadas e unidade trocada depois que o layout foi renderizado.
  const revoked: SessionContext = {
    ...admin,
    permissions: admin.permissions.slice(0, 2),
    activeUnitId: admin.units[2]!.id,
  };

  it("o shell passa a mostrar o contexto que a página acabou de validar", () => {
    const { rerender } = render(<Shell layout={admin} page={admin} />);
    expect(screen.getByText(`${admin.user.name} · ${admin.permissions.length} permissões · Ponta Verde`)).toBeVisible();
    // Navegação no cliente: o layout não roda de novo, a página entrega o contexto novo.
    rerender(<Shell layout={admin} page={revoked} />);
    expect(screen.getByText(`${admin.user.name} · 2 permissões · Boa Viagem`)).toBeVisible();
  });

  it("um contexto novo do layout (reload ou refresh) volta a valer", () => {
    const { rerender } = render(<Shell layout={admin} page={revoked} />);
    expect(screen.getByText(/2 permissões/)).toBeVisible();
    const fresh = getMockSession("auditor");
    rerender(<Shell layout={fresh} page={fresh} />);
    expect(screen.getByText(`${fresh.user.name} · ${fresh.permissions.length} permissões · Ponta Verde`)).toBeVisible();
  });
});
