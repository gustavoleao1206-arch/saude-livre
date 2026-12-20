// Insumos (ADR-0054 §11): cadastro, saldo, uso, contagem e a nota com vacina e seringa, com a API fictícia.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { nfeAccessKeyCheckDigit } from "@sl/contracts";
import { openClassicCatalog } from "./support/catalog";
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

const issuer = "55667788000186";
function xml(number: number) {
  const prefix = `272611${issuer}55001${String(number).padStart(9, "0")}100001234`;
  const key = prefix + nfeAccessKeyCheckDigit(prefix);
  return `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${key}" versao="4.00"><ide><mod>55</mod><serie>1</serie><nNF>${number}</nNF><dhEmi>2026-11-13T09:00:00-03:00</dhEmi></ide><emit><CNPJ>${issuer}</CNPJ></emit><dest><CNPJ>11222333000181</CNPJ></dest><det nItem="1"><prod><cProd>VAC-1</cProd><cEAN>7891234567895</cEAN><xProd>Vacina sintética</xProd><uCom>CX</uCom><qCom>1.0000</qCom><vProd>300.00</vProd><rastro><nLote>TESTE-A</nLote><qLote>1.000</qLote><dVal>2099-06-30</dVal></rastro></prod></det><det nItem="2"><prod><cProd>SER-3</cProd><cEAN>SEM GTIN</cEAN><xProd>SERINGA 3ML C/100</xProd><NCM>90183119</NCM><CFOP>5102</CFOP><uCom>CX</uCom><qCom>2.0000</qCom><vProd>90.00</vProd></prod></det><total><ICMSTot><vNF>390.00</vNF></ICMSTot></total></infNFe></NFe><protNFe versao="4.00"><infProt><chNFe>${key}</chNFe><cStat>100</cStat></infProt></protNFe></nfeProc>`;
}
const SYRINGE = "Seringa descartável 3 mL sintética";

for (const [width, theme] of [
  [375, "light"],
  [1440, "dark"],
] as const)
  test(`insumos: do cadastro à nota em ${width}px ${theme}`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await useProfile(context, "admin");
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);

    await openClassicCatalog(page);
    await page.getByRole("tab", { name: "Insumos" }).click();
    await expect(page).toHaveURL(/aba=insumos/);
    await expect(page.getByRole("heading", { name: SYRINGE })).toBeVisible();
    await check(page, "catalogo-insumos");
    await page.getByRole("button", { name: "Novo insumo" }).click();
    const form = page.getByRole("dialog");
    await form.getByLabel("Nome do insumo", { exact: true }).fill("Algodão hidrófilo E2E");
    await form.getByLabel("Categoria", { exact: true }).selectOption("application");
    await form.getByLabel("Unidade de controle", { exact: true }).selectOption("pack");
    await check(page, "catalogo-novo");
    await form.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect(page.getByText("Insumo salvo com sucesso.")).toBeVisible();

    await page.goto("/estoque/insumos");
    await expect(page.getByRole("heading", { name: "Insumos", exact: true })).toBeVisible();
    await expect(page.getByText("400 unidades").filter({ visible: true }).first()).toBeVisible();
    await check(page, "insumos");
    await page.getByRole("button", { name: "Registrar uso" }).click();
    const use = page.getByRole("dialog");
    await use
      .getByRole("group", { name: new RegExp(`^${SYRINGE}`) })
      .getByLabel("Quantidade usada")
      .fill("25");
    await check(page, "insumos-uso");
    await use.getByRole("button", { name: "Confirmar uso" }).click();
    await expect(page.getByText("Uso registrado.")).toBeVisible();
    await expect(page.getByText("375 unidades").filter({ visible: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Saldo inicial", exact: true }).click();
    const opening = page.getByRole("dialog");
    const cotton = opening.getByRole("group", { name: /^Algodão/ });
    await cotton.getByLabel("Quantidade em estoque").fill("8");
    await cotton.getByLabel("Custo de cada pacote (R$)").fill("6,5");
    await opening.getByLabel("De onde vem este saldo").fill("Contagem de abertura");
    await opening.getByRole("button", { name: "Confirmar saldo inicial" }).click();
    await expect(page.getByText("Saldo inicial registrado.")).toBeVisible();

    await page.goto("/estoque/recebimentos/novo");
    await page
      .getByLabel("Enviar a nota (XML, PDF ou foto)", { exact: true })
      .setInputFiles({ name: "mista.xml", mimeType: "text/xml", buffer: Buffer.from(xml(5001)) });
    await expect(page.getByText(/Pela GTIN/)).toBeVisible();
    await page.getByRole("button", { name: "O item 2 é insumo" }).click();
    const supply = page.getByRole("group", { name: /^Insumo 1 —/ });
    await supply.getByLabel("Insumo", { exact: true }).selectOption({ label: SYRINGE });
    await supply.getByLabel("Quantas vêm em cada uma", { exact: true }).fill("100");
    await expect(supply.getByText("Entram no estoque: 200 unidades")).toBeVisible();
    await check(page, "nota-com-insumo");
    await page.getByLabel("Temperatura de chegada (°C)", { exact: true }).fill("5");
    await page.getByLabel("Justificativa do recebimento sem pedido", { exact: true }).fill("Urgência sintética");
    await page.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
    await page.getByRole("button", { name: "Confirmar recebimento" }).click();
    await expect(page.getByRole("heading", { name: "Insumos da nota" })).toBeVisible();
    await expect(page.getByText(/Entraram 200 unidades/)).toBeVisible();
    await check(page, "recebimento");
  });
