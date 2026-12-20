import { render } from "@testing-library/react";
import { CatalogEntry } from "@/features/catalog/entry";
import { CatalogViewProvider } from "@/features/catalog/workspace/rollout";
import { SessionProvider } from "@/lib/session/session-provider";
import { resetCommerceStore } from "@/mocks/commerce/store";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { resetCatalogMockControls } from "@/mocks/supplies/catalog-workspace";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";

/** Massa sintética nova, sem atraso, e o navegador sem endereço nem preferência de outro teste. */
export function resetCatalog() {
  resetSuppliesStore();
  resetCommerceStore();
  resetCatalogMockControls();
  suppliesMockControls.latencyMs = 0;
  localStorage.clear();
  window.history.replaceState(null, "", "/catalogo");
}
/** Abre `/catalogo` como o layout do app: com as unidades ligadas e o endereço pedido. */
export function openCatalog(
  search = "",
  { profile = "admin", units }: { profile?: MockProfile; units?: readonly string[] } = {},
) {
  window.history.replaceState(null, "", `/catalogo${search}`);
  const session = getMockSession(profile);
  return {
    session,
    ...render(
      <SessionProvider session={session}>
        <CatalogViewProvider units={units ?? session.units.map((u) => u.id)}>
          <CatalogEntry />
        </CatalogViewProvider>
      </SessionProvider>,
    ),
  };
}
