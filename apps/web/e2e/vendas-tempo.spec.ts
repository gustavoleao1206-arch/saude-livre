import { test, expect } from "@playwright/test";
import { useProfile } from "./support/env";

test.skip(process.env.SALES_DESK_UNITS !== "*", "Avaliação A/B do balcão sintético");
test.use({ reducedMotion: "reduce", viewport: { width: 1280, height: 800 } });
for (const variant of ["clássico", "balcão"] as const) {
  test("receber uma venda já confirmada · " + variant, async ({ page, context }) => {
    const classic = variant === "clássico";
    await useProfile(context, "caixa");
    await page.goto("/vendas/caixa");
    await page.getByLabel("Caixa da unidade", { exact: true }).selectOption("90000000-0000-4000-8000-000000000102");
    await page.getByLabel("Dinheiro contado na abertura", { exact: true }).fill("0,00");
    await page.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
    await page.getByRole("button", { name: "Confirmar abertura", exact: true }).click();
    await expect(page.getByText("Caixa aberto. Você já pode receber vendas.")).toBeVisible();
    if (classic) {
      await page.goto("/vendas");
      await page.getByRole("button", { name: "Visão clássica" }).click();
      await expect(page.getByRole("link", { name: "Venda 3", exact: true })).toBeVisible();
    }
    const ready: number[] = [],
      opened: number[] = [],
      clicks: number[] = [];
    for (let i = 0; i < 6; i++) {
      let n = 0;
      const start = performance.now();
      await page.goto("/vendas");
      const target = classic
        ? page.getByRole("link", { name: "Venda 3", exact: true })
        : page
            .getByRole("listitem")
            .filter({ has: page.getByRole("button", { name: /^Venda 3\b/ }) })
            .getByRole("button", { name: /^Receber R\$/ });
      await expect(target).toBeVisible();
      const t = performance.now();
      ready.push(Math.round(t - start));
      await target.click();
      n++;
      if (classic) {
        await page.getByRole("button", { name: "Receber", exact: true }).click();
        n++;
      }
      await expect(page.getByRole("dialog").getByLabel("Valor a receber", { exact: true })).toHaveValue("100,00");
      opened.push(Math.round(performance.now() - t));
      clicks.push(n);
      await page.keyboard.press("Escape");
    }
    expect(new Set(clicks)).toEqual(new Set([classic ? 2 : 1]));
    console.warn("comparativo", variant, JSON.stringify({ ready, opened, clicks }));
  });
}
