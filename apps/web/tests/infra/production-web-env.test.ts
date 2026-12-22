import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Em produção, o `infra/production/supervise.sh` sobe o web com `env -i` e uma lista fechada de variáveis. Uma
// variável que o web lê e que falta na lista nunca chega a ele: ligar uma tela nova no Coolify (`*_UNITS`) não teria
// efeito nenhum. Este teste compara o que o código do web lê com o que o supervisor repassa.

// O Vitest roda a partir de apps/web.
const src = join(process.cwd(), "src");
const supervisor = readFileSync(join(process.cwd(), "../../infra/production/supervise.sh"), "utf8");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const read = new Set(
  files(src).flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1]!),
  ),
);
/** As atribuições da linha `env -i` do web até o `setpriv`. */
const webBlock = supervisor.slice(
  supervisor.indexOf("env -i"),
  supervisor.indexOf("sem_privilegio[@]", supervisor.indexOf("env -i")),
);
const passed = new Set([...webBlock.matchAll(/\b([A-Z0-9_]+)=/g)].map((m) => m[1]!));

describe("ambiente do web em produção", () => {
  it("a busca achou as variáveis e o bloco do web", () => {
    expect(read.size).toBeGreaterThan(3);
    expect(passed.has("API_INTERNAL_URL")).toBe(true);
  });

  it("toda variável que o web lê chega a ele pelo supervisor", () => {
    expect([...read].filter((name) => !passed.has(name)).sort()).toEqual([]);
  });

  it("as telas ligadas por unidade estão todas na lista", () => {
    const rollout = [...read].filter((name) => name.endsWith("_UNITS"));
    expect(rollout).toContain("PRICES_REDESIGN_UNITS");
    for (const name of rollout) expect(webBlock).toContain(`${name}="\${${name}:-}"`);
  });
});
