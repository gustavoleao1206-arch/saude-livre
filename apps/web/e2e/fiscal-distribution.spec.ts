// Notas emitidas e recebidas no Ambiente Nacional (ADR-0050, T-0092), com a API fictícia: ligar a busca, esperar a
// rotina, ver os totais e abrir uma nota. Nada sai da máquina: notas, CNPJs e CPFs são fictícios.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

async function axe(page: Page) {
  await page.mouse.move(0, 0);
  await expect(async () => {
    const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
  }).toPass({ intervals: [250, 500, 1000], timeout: 8000 });
}

for (const [width, theme] of [
  [1440, "light"],
  [375, "dark"],
] as const)
  test(`liga a busca, recebe as notas e abre uma (${width} px, ${theme})`, async ({ page, context }, info) => {
    await useProfile(context, "admin");
    await page.setViewportSize({ width, height: 1000 });
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    await page.clock.install();
    await page.goto("/fiscal");
    await page
      .getByRole("navigation", { name: "Fiscal", exact: true })
      .getByRole("link", { name: "Emitidas e recebidas", exact: true })
      .click();
    await expect(page.getByRole("heading", { name: "Notas emitidas e recebidas", exact: true })).toBeVisible();
    const sync = page.getByRole("region", { name: "Busca no Ambiente Nacional" });
    await expect(sync.getByText("Desligada", { exact: true })).toBeVisible();

    await sync.getByRole("switch", { name: "Buscar as notas deste CNPJ" }).click();
    const confirmation = page.getByRole("dialog", { name: "Ligar a busca das notas?" });
    await expect(confirmation.getByText(/Nada é emitido nem cancelado/)).toBeVisible();
    await axe(page);
    await confirmation.getByRole("button", { name: "Ligar a busca", exact: true }).click();
    await expect(sync.getByText("Aguardando a primeira busca")).toBeVisible();

    // A tela relê a situação a cada 15 segundos.
    await page.clock.fastForward(16_000);
    await expect(sync.getByText("Em dia", { exact: true })).toBeVisible();

    const notes = page.getByRole("region", { name: "Notas do CNPJ" });
    // As notas fictícias são dos últimos 4 dias: no começo do mês, parte delas é do mês anterior.
    await notes.getByLabel("Todo o período").check();
    await expect(notes.getByText(/2 notas · ISS R\$\s54,40/)).toBeVisible();
    await expect(notes.getByText("•••.•••.•••-09")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await axe(page);
    await info.attach("lista", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

    await notes.getByRole("button", { name: "Abrir nota 880, Recebida" }).click();
    const note = page.getByRole("dialog", { name: "Nota 880" });
    await expect(note.getByText("Limpeza e conservação")).toBeVisible();
    await expect(note.getByRole("button", { name: "Baixar XML" })).toBeVisible();
    await axe(page);
    await info.attach("nota", { body: await page.screenshot(), contentType: "image/png" });

    // A nota emitida antes de ligar a busca vira conta a pagar pelo botão (ADR-0054 §13).
    const payables = note.getByRole("region", { name: "Contas a pagar" });
    await payables.getByRole("button", { name: "Lançar conta a pagar" }).click();
    await expect(payables.getByText(/Conta lançada\./)).toBeVisible();
    const href = await payables.getByRole("link", { name: "Abrir a conta" }).getAttribute("href");
    await axe(page);
    await info.attach("conta", { body: await page.screenshot(), contentType: "image/png" });
    await page.keyboard.press("Escape");
    await expect(notes.getByRole("button", { name: "Abrir nota 880, Recebida" })).toBeFocused();

    // Nada da nota vai para o endereço da página.
    expect(new URL(page.url()).search).toBe("");

    await page.goto(href!);
    await expect(page.getByText("Nota recebida", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Conferir título", exact: true }).click();
    await expect(page.getByRole("dialog").getByLabel("Vencimento", { exact: true })).toBeVisible();
    await axe(page);
    await info.attach("conferência", { body: await page.screenshot(), contentType: "image/png" });
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Abrir a nota fiscal", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Nota 880", exact: true })).toBeVisible();
    await axe(page);
    await info.attach("página da nota", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  });
