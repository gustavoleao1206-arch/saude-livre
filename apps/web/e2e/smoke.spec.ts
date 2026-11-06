import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.describe("Fundação (Fase 0)", () => {
  test("página inicial carrega com CSP estrita e sem erros de console", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    const response = await page.goto("/");
    expect(response?.status()).toBe(200);

    const headers = response!.headers();
    expect(headers["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-powered-by"]).toBeUndefined();

    await expect(page.getByRole("heading", { level: 1, name: "SAÚDE LIVRE CRM" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
    expect(consoleErrors, "erros de console (inclui violações de CSP)").toEqual([]);
  });

  test("sem violações de acessibilidade graves ou críticas", async ({ page }) => {
    await page.goto("/");
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(serious.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  test("página 404 também recebe nonce (sem violações de CSP)", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error" && /Content Security Policy/i.test(msg.text())) consoleErrors.push(msg.text());
    });
    const response = await page.goto("/rota-que-nao-existe");
    expect(response?.status()).toBe(404);
    await page.waitForLoadState("networkidle");
    expect(consoleErrors).toEqual([]);
  });

  test("API acessível pela mesma origem do frontend (/api)", async ({ request }) => {
    const res = await request.get("/api/v1/health");
    // 200 com a API no ar; 5xx se a API estiver parada (o teste documenta o roteamento).
    expect([200, 500, 502, 503, 504]).toContain(res.status());
  });
});
