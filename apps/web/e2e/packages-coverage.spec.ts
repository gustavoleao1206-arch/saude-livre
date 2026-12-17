import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import * as C from "@sl/contracts";
import { getMockSession } from "../src/mocks/session";
import { FULLSTACK, useProfile } from "./support/env";

test.skip(FULLSTACK || process.env.PACKAGE_WORKSPACE_UNITS !== "*", "Área nova e API de demonstração");
test.use({ reducedMotion: "reduce" });

const session = getMockSession("admin");
const active = session.units.find((unit) => unit.id === session.activeUnitId)!;
const origin = session.units.find((unit) => unit.id !== active.id && unit.legalEntityId === active.legalEntityId)!;
const id = (n: number) => "61000000-0000-4000-8000-" + String(n).padStart(12, "0");
const names = ["HPV nonavalente", "Meningocócica ACWY", "Influenza tetravalente"];
const doses = (applied: number, pending: number, scheduled: number, expired: number) => ({
  applied,
  pending,
  scheduled,
  expired,
});

function summary(q: C.PackageReportQuery) {
  const byPackage = [
    {
      packageId: id(11),
      packageName: "Primeiros cuidados",
      sold: 12,
      total: "10200.00",
      received: "8900.00",
      toReceive: "1300.00",
      doses: doses(16, 8, 5, 1),
    },
    {
      packageId: id(12),
      packageName: "Proteção de férias",
      sold: 8,
      total: "7200.00",
      received: "7200.00",
      toReceive: "0.00",
      doses: doses(12, 3, 2, 0),
    },
    {
      packageId: id(13),
      packageName: "Família em viagem",
      sold: 5,
      total: "3600.00",
      received: "3000.00",
      toReceive: "600.00",
      doses: doses(4, 6, 1, 0),
    },
  ];
  return C.PackageReportSchema.parse({
    unitId: q.unitId,
    from: q.from,
    to: q.to,
    packageId: null,
    vaccineId: null,
    sold: { packages: 25, total: "21000.00", received: "19100.00", toReceive: "1900.00" },
    doses: doses(32, 17, 8, 1),
    toCall: { people: 9, doses: 12 },
    byPackage,
    byVaccine: names.map((vaccineName, i) => ({
      vaccineName,
      vaccineId: id(i + 1),
      doses: [doses(9, 6, 3, 0), doses(13, 7, 2, 1), doses(10, 4, 3, 0)][i],
    })),
  });
}

function demand(q: C.PackageDemandQuery) {
  const date = C.addDays(q.from, 6);
  const days = [
    {
      date: C.addDays(q.from, 1),
      scheduled: 2,
      reserved: 2,
      fromFreeStock: 0,
      missing: 0,
      fromOrders: 0,
      projectedMissing: 0,
    },
    {
      date: C.addDays(q.from, 3),
      scheduled: 3,
      reserved: 0,
      fromFreeStock: 3,
      missing: 0,
      fromOrders: 0,
      projectedMissing: 0,
    },
    { date, scheduled: 3, reserved: 0, fromFreeStock: 0, missing: 3, fromOrders: 1, projectedMissing: 2 },
  ];
  const counts = [
    {
      scheduled: 8,
      reserved: 2,
      fromFreeStock: 3,
      missing: 3,
      fromOrders: 1,
      projectedMissing: 2,
      withoutDate: 4,
      firstShortage: date,
      firstProjectedShortage: date,
    },
    {
      scheduled: 4,
      reserved: 1,
      fromFreeStock: 3,
      missing: 0,
      fromOrders: 0,
      projectedMissing: 0,
      withoutDate: 3,
      firstShortage: null,
      firstProjectedShortage: null,
    },
    {
      scheduled: 0,
      reserved: 0,
      fromFreeStock: 0,
      missing: 0,
      fromOrders: 0,
      projectedMissing: 0,
      withoutDate: 5,
      firstShortage: null,
      firstProjectedShortage: null,
    },
  ];
  const items = names
    .map((vaccineName, i) => {
      const row = counts[i]!;
      const unit = { unitId: active.id, unitName: active.name };
      return {
        vaccineId: id(i + 1),
        vaccineName,
        toDeliver: { packages: [9, 5, 3][i], single: [3, 2, 2][i] },
        scheduled: row.scheduled,
        missingForScheduled: row.missing,
        stock: [{ ...unit, available: [3, 8, 12][i] }],
        coverage: { ...row, units: [{ ...row, ...unit, days: i === 0 ? days : i === 1 ? [{ ...row, date }] : [] }] },
      };
    })
    .filter((v) => !q.vaccineId || v.vaccineId === q.vaccineId);
  return C.PackageDemandSchema.parse({ from: q.from, to: q.to, unitIds: [active.id], items });
}

async function scenario(page: Page) {
  await page.route("**/api/v1/reports/catalog**", (route) => {
    const json = C.ReportCatalogSchema.parse({
      items: ["packages", "package-demand"].map((code) => ({
        code,
        unitIds: [active.id],
        exportUnitIds: [active.id],
      })),
    });
    return route.fulfill({ json });
  });
  await page.route("**/api/v1/package-reports/**", (route) => {
    const url = new URL(route.request().url());
    const query = Object.fromEntries(url.searchParams);
    const json = url.pathname.endsWith("/demand")
      ? demand(C.PackageDemandQuerySchema.parse(query))
      : summary(C.PackageReportQuerySchema.parse(query));
    return route.fulfill({ json });
  });
  await page.route("**/api/v1/stock/transfer-suggestions**", (route) => {
    const url = new URL(route.request().url());
    const today = C.localDateTimeOf(new Date(), active.timezone).date;
    const json = C.StockTransferSuggestionListSchema.parse({
      today,
      horizonDays: Number(url.searchParams.get("horizonDays")),
      crossEntityEnabled: false,
      skippedCrossEntity: 0,
      financial: false,
      items: [
        {
          vaccineId: id(1),
          vaccineName: names[0],
          doses: 1,
          reasons: ["rupture"],
          from: {
            unitId: origin.id,
            unitName: origin.name,
            usable: 7,
            demand: 4,
            minimum: 2,
            dailyAverage: 0.1,
            atRisk: 0,
            surplus: 1,
            ruptureOn: null,
          },
          to: {
            unitId: active.id,
            unitName: active.name,
            usable: 3,
            demand: 6,
            minimum: 0,
            dailyAverage: 0.2,
            shortage: 2,
            incoming: 0,
            onOrder: 1,
            ruptureOn: C.addDays(today, 6),
          },
          lots: [
            {
              lotId: id(21),
              productId: id(22),
              tradeName: "HPV nonavalente",
              lotNumber: "DEMO-21",
              expiresOn: C.addDays(today, 80),
              daysToExpiry: 80,
              doses: 1,
              atRiskAtOrigin: 0,
            },
          ],
          canRequest: true,
          canDispatch: false,
          crossEntity: false,
          avoidedPurchase: null,
        },
      ],
    });
    return route.fulfill({ json });
  });
}

async function inspect(page: Page, key: string) {
  await page.mouse.move(0, 0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo({ top: 0, behavior: "instant" });
  });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(async () => {
    const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(audit.violations.map((v) => [v.id, v.nodes.slice(0, 4).map((n) => [n.target, n.failureSummary])])).toEqual(
      [],
    );
  }).toPass({ timeout: 8000, intervals: [250, 500, 1000] });
  if (process.env.CCA_EVIDENCE)
    await page.screenshot({
      path: process.env.CCA_EVIDENCE + "/pacotes-" + key + ".png",
      fullPage: true,
      animations: "disabled",
    });
}

for (const theme of ["light", "dark"] as const)
  for (const width of [1280, 768, 390]) {
    test(`demanda, cálculo e relatórios · ${width}px · ${theme}`, async ({ page, context }) => {
      test.setTimeout(120000);
      await useProfile(context, "admin");
      await page.setViewportSize({ width, height: width === 1280 ? 800 : width === 768 ? 1024 : 844 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      await scenario(page);
      await page.goto("/pacotes/demanda");
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect(page.getByText("Faltam 3 doses", { exact: true })).toBeVisible();
      await expect(page.getByText(/Primeira falta possível em/)).toContainText("HPV nonavalente");
      await expect(page.getByRole("button", { name: "Baixar CSV (Excel)", exact: true })).toBeEnabled();
      const key = theme + "-" + width;
      await inspect(page, "demanda-" + key);
      const period = page.getByRole("button", { name: "15 dias", exact: true });
      await period.focus();
      await page.keyboard.press("Enter");
      await expect(period).toHaveAttribute("aria-pressed", "true");
      const open = page.getByRole("button", { name: "Ver cálculo de HPV nonavalente" });
      await open.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByText(/8 agendadas − 2 com reserva válida − 3 cobertas/)).toContainText(
        "3 doses sem cobertura atual.",
      );
      await expect(page.getByText(/Falta projetada de/)).toContainText("2 doses");
      await expect(page.getByText(origin.name + " · até 1 dose")).toBeVisible();
      const buy = page.getByRole("link", { name: /Revisar em Compras/ });
      await expect(buy).toHaveAttribute("href", /origem=pacotes.*coverageDays=15/);
      await expect(page.getByRole("table", { name: /Cobertura diária/ })).toBeVisible();
      await inspect(page, "calculo-" + key);
      await page.getByRole("button", { name: "Filtrar pela primeira falta" }).click();
      await expect(page.getByRole("button", { name: "Remover filtro HPV nonavalente" })).toBeVisible();
      await expect(page.getByRole("link", { name: /Imprimir ou salvar em PDF/ })).toHaveAttribute(
        "href",
        new RegExp("vaccineId=" + id(1)),
      );
      await expect(page.getByRole("table", { name: "Demanda para compras por vacina" })).not.toContainText(
        "Meningocócica",
      );
      await page.goto("/pacotes/relatorios");
      await expect(page.getByRole("heading", { name: "Resultado do período" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Pendências de hoje" })).toBeVisible();
      await expect(page.getByRole("table", { name: "Relatório por pacote" })).toBeVisible();
      await expect(page.getByRole("table", { name: "Relatório por vacina" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Ver retornos no CRM" })).toHaveAttribute(
        "href",
        "/crm?origem=pacotes",
      );
      await expect(page.getByRole("button", { name: "Baixar CSV (Excel)", exact: true })).toBeEnabled();
      await inspect(page, "relatorios-" + key);
      await page.getByRole("combobox", { name: "Comparar por" }).selectOption("vaccineId", { timeout: 5000 });
      await expect(page.getByRole("button", { name: "Filtrar por HPV nonavalente, 6 doses" })).toBeVisible();
    });
  }

test("as duas consultas permanecem acessíveis na visão clássica", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(
    (key) => sessionStorage.setItem(key, "classic"),
    ["package-view", session.tenant.id, session.user.id, active.id].join("."),
  );
  await scenario(page);
  for (const [name, heading] of [
    ["demanda", "Demanda para compras por vacina"],
    ["relatorios", "Relatório por pacote"],
  ] as const) {
    await page.goto("/pacotes/" + name);
    await expect(page.getByRole("table", { name: heading })).toBeVisible();
    await inspect(page, name + "-anterior");
  }
});
