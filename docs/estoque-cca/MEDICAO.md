# Reprodução da medição

O teste é opcional e usa apenas a API sintética do projeto. Em duas cópias isoladas, uma em `fa463cce` e a outra com o pacote da entrega, salve o código como `apps/web/e2e/cca-bench.spec.ts`. Instale dependências e compile em condições equivalentes. Use `CI=1` para compilar a versão otimizada. O ensaio local reutilizou os dois builds com `next start`. O tempo de compilação fica fora das amostras.

Em cada execução use `SNAPSHOT_PATH` apontando para um novo arquivo de imagem temporário, `STOCK_CENTRAL_UNITS` vazio na base ou igual a `*` na entrega. Execute `pnpm --filter @sl/web test:e2e cca-bench.spec.ts --project=chromium --workers=1 --retries=0 --reporter=list`. Alterne as versões na ordem do [arquivo de amostras](evidencias/carregamento.csv). O tempo medido em cada passagem começa antes de `page.goto` e termina com o indicador visível. Recolha a linha `MEDIDA` de cada execução e calcule a mediana das dez leituras de cada versão.

```ts
import { test, expect } from "@playwright/test";
import { useProfile } from "./support/env";
test("carregamento da central", async ({ context, page }) => {
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1440, height: 920 });
  const samples = [];
  for (let i = 0; i < 6; i++) {
    let api = 0;
    const listen = (r: import("@playwright/test").Request) => {
      if (r.url().includes("/api/v1/stock/")) api++;
    };
    page.on("request", listen);
    const start = Date.now();
    await page.goto("/estoque");
    await expect(
      page.getByText("Doses físicas", { exact: true }).first(),
    ).toBeVisible();
    const elapsed = Date.now() - start;
    await page.waitForLoadState("networkidle");
    page.off("request", listen);
    if (i) samples.push({ elapsed, api });
    if (i === 1) await page.screenshot({ path: process.env.SNAPSHOT_PATH! });
  }
  console.log("MEDIDA", JSON.stringify(samples));
});
```
