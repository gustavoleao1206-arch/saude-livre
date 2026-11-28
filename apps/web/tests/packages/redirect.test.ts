import { beforeEach, expect, it, vi } from "vitest";
import { Children, isValidElement } from "react";
import Page from "@/app/(app)/pacotes/relatorios/page";
import LegacyPage from "@/app/(app)/relatorios/[codigo]/page";
import { PackageReportsPage } from "@/features/packages/reports";
import { SessionSync } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
const mocks = vi.hoisted(() => ({ requireSession: vi.fn(), redirect: vi.fn(), notFound: vi.fn() }));
vi.mock("@/lib/session/server", () => ({ requireSession: mocks.requireSession }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, notFound: mocks.notFound }));
beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireSession.mockResolvedValue(getMockSession());
  mocks.redirect.mockImplementation(() => {
    throw new Error("NEXT_REDIRECT");
  });
});
it("abre Relatórios na moldura de Pacotes com sessão sincronizada, sem redirecionar", async () => {
  const page = await Page();
  const children = Children.toArray(page.props.children).filter(isValidElement);
  expect(children.map((child) => child.type)).toEqual([SessionSync, PackageReportsPage]);
  expect(children[0]?.props).toEqual({ session: getMockSession() });
  expect(mocks.requireSession).toHaveBeenCalledOnce();
  expect(mocks.redirect).not.toHaveBeenCalled();
});
it.each([
  ["pacotes", "/pacotes/relatorios"],
  ["demanda-para-compras", "/pacotes/demanda"],
])("aguarda a sessão antes de redirecionar /relatorios/%s", async (codigo, destination) => {
  let resolveSession!: (session: ReturnType<typeof getMockSession>) => void;
  mocks.requireSession.mockReturnValue(
    new Promise((resolve) => {
      resolveSession = resolve;
    }),
  );
  const page = LegacyPage({ params: Promise.resolve({ codigo }) });
  expect(mocks.requireSession).toHaveBeenCalledOnce();
  expect(mocks.redirect).not.toHaveBeenCalled();
  resolveSession(getMockSession());
  await expect(page).rejects.toThrow("NEXT_REDIRECT");
  expect(mocks.redirect).toHaveBeenCalledWith(destination);
});
it.each(["pacotes", "demanda-para-compras"])("não redireciona %s quando a sessão é recusada", async (codigo) => {
  mocks.requireSession.mockRejectedValue(new Error("Sessão necessária"));
  await expect(LegacyPage({ params: Promise.resolve({ codigo }) })).rejects.toThrow("Sessão necessária");
  await expect(Page()).rejects.toThrow("Sessão necessária");
  expect(mocks.redirect).not.toHaveBeenCalled();
});
