// T-0093: a aba "Transparência tributária – IBPT" no navegador, com a API fictícia. Só dados, token e percentuais fictícios.
import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });
const TOKEN = "token-ficticio-do-teste";
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const csv = (uf: string) => ({
  name: `TabelaIBPTax${uf}00.1.A.csv`,
  mimeType: "text/csv",
  buffer: Buffer.from(
    "codigo;ex;tipo;descricao;nacionalfederal;importadosfederal;estadual;municipal;vigenciainicio;vigenciafim;chave;versao;fonte\n" +
      `123019900;;1;Serviço fictício;8.88;0;0.00;3.33;2026-01-01;${day(400)};K;00.1.A;IBPT\n`,
  ),
});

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
    test(`IBPT: token, consulta, CSV, manual e restauração (${theme}, ${width} px)`, async ({ page, context }) => {
      test.setTimeout(120_000);
      await useProfile(context, "admin");
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      const urls: string[] = [];
      page.on("request", (r) => urls.push(r.url()));
      const logs: string[] = [];
      page.on("console", (m) => logs.push(m.text()));
      const dialog = page.getByRole("dialog");
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const tab = (name: string) => page.getByRole("tab", { name });

      await page.goto("/fiscal/configuracao?aba=ibpt");
      const situation = page.getByRole("region", { name: "Situação da tabela" });
      await expect(situation.getByText("Sem tabela", { exact: true })).toBeVisible();
      await expect(button("Importar tabela CSV")).toBeDisabled();
      await situation.getByRole("link", { name: "Dados do estabelecimento" }).click();
      await page.getByLabel("Código IBGE do município", { exact: true }).fill("2704302");
      await tab("Configuração da NFS-e").click();
      await page.getByLabel("Código NBS", { exact: true }).fill("123019900");
      await button("Salvar configuração").click();
      await expect(page.getByText(/^Configuração de .* salva\.$/)).toBeVisible();
      await tab("Transparência tributária").click();
      await expect(button("Importar tabela CSV")).toBeEnabled();
      await expect(button("Atualizar tabela agora")).toBeDisabled();
      await accessible(page);

      await page.getByRole("switch", { name: "Consultar o IBPT automaticamente" }).click();
      await page.getByLabel("Token do IBPT", { exact: true }).fill(TOKEN);
      await button("Salvar integração").click();
      await expect(page.getByText("Integração salva.")).toBeVisible();
      await expect(page.getByLabel("Token do IBPT", { exact: true })).toHaveValue("");

      await button("Testar e consultar tributação").click();
      await expect(page.getByText("Consulta de teste: nada foi guardado.")).toBeVisible();
      await expect(button("Testar e consultar tributação")).toBeFocused();
      await accessible(page);
      await button("Atualizar tabela agora").click();
      await expect(page.getByText(/^Tabela atualizada: versão 00\.0\.X/)).toBeVisible();
      await expect(situation.getByText("Consulta ao IBPT", { exact: true })).toBeVisible();
      await expect(button("Atualizar tabela agora")).toBeFocused();

      await button("Importar tabela CSV").click();
      await accessible(page);
      await dialog.getByLabel("Arquivo da tabela do IBPT").setInputFiles(csv("SP"));
      await dialog.getByRole("button", { name: "Enviar tabela" }).click();
      await expect(dialog.getByRole("alert")).toContainText("não é o da tabela do estado deste CNPJ");
      await dialog.getByLabel("Arquivo da tabela do IBPT").setInputFiles(csv("AL"));
      await dialog.getByRole("button", { name: "Enviar tabela" }).click();
      await expect(page.getByText(/^Tabela atualizada: versão 00\.1\.A/)).toBeVisible();

      await button("Preencher manualmente").click();
      await accessible(page);
      await dialog.getByLabel("Federal (%)").fill("10,1");
      await dialog.getByLabel("Estadual (%)").fill("0");
      await dialog.getByLabel("Municipal (%)").fill("1,1");
      await dialog.getByLabel("Início da vigência").fill("2026-01-01");
      await dialog.getByLabel("Fim da vigência").fill(day(200));
      await dialog.getByLabel("Versão da tabela").fill("00.0.M");
      await dialog.getByLabel("Motivo").fill("Percentuais fictícios do teste");
      await dialog.getByRole("button", { name: "Guardar percentuais" }).click();
      await expect(situation.getByText("10,10%", { exact: true })).toBeVisible();
      await accessible(page);

      await button("Restaurar configuração automática").click();
      await dialog.getByLabel("Motivo").fill("Voltar à tabela oficial");
      await dialog.getByRole("button", { name: "Confirmar restauração" }).click();
      await expect(page.getByText("Configuração automática restaurada.")).toBeVisible();
      await expect(button("Restaurar configuração automática")).toHaveCount(0);
      await expect(situation.getByText("8,88%", { exact: true })).toBeVisible();

      // O token só vai no corpo do pedido: nunca em URL, console nem armazenamento.
      const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
      expect([...urls, ...logs, stored, await page.content()].join("\n")).not.toContain(TOKEN);
    });
  }
