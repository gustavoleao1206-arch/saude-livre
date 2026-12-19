// Transferência de vacina e insumo da Matriz para a Filial (ADR-0054 §12), com a API fictícia: a nota em XML, o item de cada
// insumo, a conferência cega, a diferença e o histórico.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { nfeAccessKeyCheckDigit } from "@sl/contracts";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

async function check(page: Page, name: string) {
  await page.mouse.move(0, 0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(async () => {
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
  }).toPass({ intervals: [250, 500, 1000], timeout: 8000 });
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
}

const [MATRIZ, FILIAL] = ["11222333000181", "12ABC34501DE35"];
function xml(number: number) {
  const prefix = `272611${MATRIZ}55001${String(number).padStart(9, "0")}100001234`;
  const key = prefix + nfeAccessKeyCheckDigit(prefix);
  return `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${key}" versao="4.00"><ide><natOp>Transferencia</natOp><mod>55</mod><serie>1</serie><nNF>${number}</nNF><dhEmi>2026-11-13T09:00:00-03:00</dhEmi></ide><emit><CNPJ>${MATRIZ}</CNPJ><xNome>Matriz sintética</xNome></emit><dest><CNPJ>${FILIAL}</CNPJ></dest><det nItem="1"><prod><cProd>VAC-1</cProd><cEAN>SEM GTIN</cEAN><xProd>Vacina sintética</xProd><CFOP>6152</CFOP><uCom>DOSE</uCom><qCom>1.0000</qCom><vProd>30.00</vProd></prod></det><det nItem="2"><prod><cProd>SER-3</cProd><cEAN>SEM GTIN</cEAN><xProd>SERINGA 3ML C/100</xProd><NCM>90183119</NCM><CFOP>6152</CFOP><uCom>CX</uCom><qCom>2.0000</qCom><vProd>90.00</vProd></prod></det><total><ICMSTot><vNF>120.00</vNF></ICMSTot></total></infNFe></NFe><protNFe versao="4.00"><infProt><chNFe>${key}</chNFe><cStat>100</cStat></infProt></protNFe></nfeProc>`;
}
const SYRINGE = "Seringa descartável 3 mL sintética";

for (const [width, theme] of [
  [375, "light"],
  [1440, "dark"],
] as const)
  test(`vacina e seringa da Matriz para a Filial em ${width}px ${theme}`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await useProfile(context, "admin");
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);

    await page.goto("/estoque/transferencias");
    await page.getByRole("link", { name: "Enviar vacinas e insumos" }).click();
    await page.getByLabel("Destino", { exact: true }).selectOption({ label: "Boa Viagem" });
    await page.getByRole("button", { name: "Adicionar insumo" }).click();
    await page.getByLabel("Insumo 1", { exact: true }).selectOption({ label: SYRINGE });
    await page.getByLabel("Quantidade do insumo 1", { exact: true }).fill("200");
    await expect(page.getByText("Envie o XML da nota para escolher o item.")).toBeVisible();
    await expect(page.getByText(/leva só os insumos/)).toBeVisible();
    await check(page, "envio-sem-nota");
    await page
      .getByLabel("Enviar o XML da nota", { exact: true })
      .setInputFiles({ name: "nota.xml", mimeType: "text/xml", buffer: Buffer.from(xml(7001)) });
    await expect(page.getByText(/^Nota 7001 de/)).toBeVisible();
    await page.getByLabel("Item da nota do insumo 1", { exact: true }).selectOption("2");
    await page.getByLabel("Lote 1", { exact: true }).selectOption({ index: 2 });
    await page.getByLabel("Doses do lote 1", { exact: true }).fill("1");
    await page.getByLabel("Temperatura da caixa na saída (°C)", { exact: true }).fill("5");
    await check(page, "envio");
    await page.getByRole("button", { name: "Revisar envio" }).click();
    const review = page.getByRole("dialog");
    await expect(review.getByText(`${SYRINGE} · 200 unidades · item 2 da nota`)).toBeVisible();
    await check(page, "envio-confirmar");
    await review.getByRole("button", { name: "Confirmar envio" }).click();
    await expect(page.getByRole("heading", { name: "Transferência 1", exact: true })).toBeVisible();
    await expect(page.getByText("Em trânsito: 200 unidades")).toBeVisible();
    await expect(page.getByText("Item 2 da nota")).toBeVisible();
    await check(page, "detalhe");
    const url = page.url();

    await page.goto("/estoque/insumos");
    const history = page.getByRole("list", { name: "Movimentos dos insumos" });
    await expect(history.getByText("Saída por transferência")).toBeVisible();
    await expect(history.getByRole("link", { name: "Transferência nº 1" })).toBeVisible();
    await expect(page.getByText("200 unidades").filter({ visible: true }).first()).toBeVisible();

    // Na Filial, quem recebe conta sem ver o enviado.
    await page.getByRole("combobox", { name: /^Unidade ativa: / }).click();
    await page.getByRole("option", { name: /^Boa Viagem Recife/ }).click();
    await expect(page.getByRole("combobox", { name: "Unidade ativa: Boa Viagem" })).toBeVisible();
    await page.goto(url);
    await expect(page.getByRole("button", { name: "Receber vacinas e insumos" })).toBeVisible();
    await expect(page.getByText(/Enviado:|200 unidades/)).toHaveCount(0);
    await page.getByRole("button", { name: "Receber vacinas e insumos" }).click();
    const receive = page.getByRole("dialog");
    await receive.getByLabel(/^Contagem do lote/).fill("1");
    await receive.getByLabel(`Contagem de ${SYRINGE}`).fill("198");
    await receive.getByLabel("Temperatura da caixa na chegada (°C)", { exact: true }).fill("5");
    await check(page, "recebimento");
    await receive.getByRole("button", { name: "Confirmar recebimento" }).click();
    await expect(page.getByText("Em apuração: 2 unidades")).toBeVisible();
    await page.getByRole("button", { name: "Resolver a diferença" }).click();
    const resolve = page.getByRole("dialog");
    await resolve.getByLabel(`Destino da diferença de ${SYRINGE}`).selectOption("lost");
    await resolve.getByLabel("Motivo", { exact: true }).fill("Caixa aberta na viagem");
    await check(page, "diferenca");
    await resolve.getByRole("button", { name: "Confirmar resolução" }).click();
    await expect(page.getByText("Destino da diferença: Perda em trânsito")).toBeVisible();
    await check(page, "resolvida");
  });
