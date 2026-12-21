// ADR-0049 §4.11: a nota de teste na Produção Restrita, no navegador, com a API fictícia. Nada é enviado; dados fictícios.
import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

/** Sem rolagem lateral da página e sem violação do axe (com o contraste de verdade). */
async function accessible(page: Page) {
  await page.mouse.move(0, 0);
  await expect(page.getByText("Carregando dados…")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(async () => {
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" && !a.pending));
    const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
  }).toPass({ intervals: [250, 500, 1000], timeout: 8000 });
}

for (const theme of ["light", "dark"] as const)
  for (const width of [375, 1280]) {
    test(`nota de teste: trava, o que falta e a resposta (${theme}, ${width} px)`, async ({ page, context }) => {
      test.setTimeout(120_000);
      await useProfile(context, "admin");
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      const dialog = page.getByRole("dialog");
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const tab = (name: string) => page.getByRole("tab", { name });
      const field = (name: string) => page.getByLabel(name, { exact: true });

      await page.goto("/fiscal/configuracao?aba=integracoes");
      await expect(button("Enviar nota de teste")).toBeDisabled();
      await expect(page.getByText("Envie antes o certificado A1 deste CNPJ.")).toBeVisible();
      await accessible(page);

      await tab("Certificado digital").click();
      await button("Enviar certificado").click();
      await dialog
        .locator('input[type="file"]')
        .setInputFiles({ name: "ficticio.pfx", mimeType: "application/x-pkcs12", buffer: Buffer.from("ficticio") });
      await dialog.locator('input[type="password"]').fill("senha-de-teste");
      await dialog.getByRole("button", { name: "Confirmar envio" }).click();
      await expect(page.getByText("Certificado enviado com sucesso.")).toBeVisible();

      // Com o certificado e a configuração vazia: nada sai, e a lista diz o que falta.
      await tab("Integrações").click();
      await button("Enviar nota de teste").click();
      await accessible(page);
      await dialog.getByRole("button", { name: "Enviar agora" }).click();
      await expect(page.getByRole("list", { name: "O que falta" })).toContainText("Código NBS");
      await accessible(page);

      await tab("Dados do estabelecimento").click();
      await field("Código IBGE do município").fill("2704302");
      await tab("Configuração da NFS-e").click();
      await field("Código de tributação nacional do serviço").fill("040303");
      await field("Descrição do serviço").fill("Serviço fictício de vacinação");
      await field("Código NBS").fill("123019900");
      await field("CST do IBS e da CBS").fill("200");
      await field("Classificação tributária").fill("200029");
      await tab("Série e numeração").click();
      await field("Série da DPS").fill("1");
      await tab("Integrações").click();
      await expect(button("Enviar nota de teste")).toBeDisabled();
      await expect(page.getByText(/^Salve a configuração antes de testar/)).toBeVisible();
      await tab("Transparência tributária").click();
      await field("Federal (%)").fill("11,11");
      await field("Estadual (%)").fill("0");
      await field("Municipal (%)").fill("2,22");
      await button("Salvar percentuais digitados").click();
      await expect(page.getByText(/^Configuração de .* salva\.$/)).toBeVisible();

      await tab("Integrações").click();
      await button("Enviar nota de teste").click();
      await dialog.getByRole("button", { name: "Enviar agora" }).click();
      const result = page.getByRole("group", { name: "Resultado do teste" });
      await expect(result).toContainText("Aceita");
      await expect(result).toContainText("1 / 1");
      await accessible(page);
      const download = page.waitForEvent("download");
      await result.getByRole("button", { name: "Baixar XML do teste" }).click();
      expect((await download).suggestedFilename()).toMatch(/^teste-DPS2704302.+\.xml$/);
    });
  }
