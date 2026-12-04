import { beforeAll, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import * as C from "@sl/contracts";
import { VaccinationCard } from "@/features/applications/vaccination-card";
import { Receipt } from "@/features/sales/receipt";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createPatientsMock } from "@/mocks/patients/data";
import { patientId } from "@/mocks/patients/store";
import { brandImageSource } from "@/components/shell/network-brand";
import { installBrowserMocks } from "../browser-mocks";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
const session = { ...getMockSession(), brand: { name: "Rede de teste", logoUrl: "/api/v1/brand/logo" } };
it.each([session.brand.logoUrl, null])(
  "capa do cartão com logotipo %s: o da rede; sem ele, a Saúde Livre",
  async (logoUrl) => {
    const patient = await createPatientsMock(getMockSession()).get(patientId(3));
    render(
      <SessionProvider session={{ ...session, brand: { ...session.brand, logoUrl } }}>
        <VaccinationCard patient={patient} items={[]} timezone="America/Maceio" />
      </SessionProvider>,
    );
    const cover = screen.getByRole("region", { name: "Capa do cartão" });
    if (logoUrl) {
      expect(within(cover).getByText("Rede de teste")).toBeVisible();
      expect(within(cover).getByAltText("")).toHaveAttribute("src", logoUrl);
    } else {
      // Sem logotipo próprio, vale a marca da Saúde Livre (o nome sozinho fazia a marca sumir da capa).
      expect(within(cover).getByAltText("Saúde Livre")).toHaveAttribute("src", "/brand/saude-livre-marca-branca.png");
      expect(within(cover).queryByText("Rede de teste")).not.toBeInTheDocument();
    }
  },
);
it("recibo inclui marca na prévia e na cópia impressa", () => {
  const receipt = C.SaleReceiptSchema.parse({
    kind: "payment",
    number: 1,
    copy: false,
    unit: { name: "Unidade de teste", legalEntityName: "Empresa de teste", cnpj: "11.222.333/0001-81" },
    saleNumber: 1,
    payerName: "Pagador fictício",
    items: [],
    method: "Dinheiro",
    amount: "10.00",
    change: null,
    installments: null,
    saleTotal: "10.00",
    openBalance: "0.00",
    issuedAt: "2026-12-01T12:00:00Z",
    operatorName: "Operador fictício",
    notice: C.RECEIPT_NOTICE,
  });
  render(
    <SessionProvider session={session}>
      <Receipt receipt={receipt} onClose={vi.fn()} />
    </SessionProvider>,
  );
  expect(screen.getAllByText("Rede de teste")).toHaveLength(2);
  expect(document.querySelector(".commerce-receipt img")).toHaveAttribute("src", session.brand.logoUrl);
});
it.each([
  "https://externo.test/logo",
  "//externo.test/logo",
  "/\\externo.test/logo",
  "/\n/externo.test/logo",
  "data:image/svg+xml,x",
])("não renderiza origem externa: %s", (url) => {
  expect(brandImageSource(url)).toBeUndefined();
});
