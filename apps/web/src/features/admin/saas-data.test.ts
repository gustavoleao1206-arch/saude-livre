import type { SessionContext } from "@sl/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProblemError } from "@/lib/api/problem";
import { brandLogoProblem, createSaasData } from "./saas-data";

const UNIT = "019a0000-0000-7000-8000-000000000001";
const session = { activeUnitId: UNIT } as unknown as SessionContext;

const brandBody = {
  tenantName: "Rede Fictícia",
  displayName: null,
  logo: null,
  domains: [],
  updatedAt: null,
};

describe("fachada da administração SaaS (M15)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("o logotipo vai como os próprios bytes, com o tipo da imagem, o CSRF e a unidade", async () => {
    const seen: Request[] = [];
    vi.stubGlobal("fetch", async (input: Request) => {
      seen.push(input.clone());
      return Response.json(brandBody);
    });
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "logo.png", { type: "image/png" });
    await createSaasData(session).uploadLogo(file);
    const request = seen[0]!;
    expect(request.method).toBe("PUT");
    expect(new URL(request.url).pathname).toBe("/api/v1/settings/brand/logo");
    expect(request.headers.get("content-type")).toBe("image/png");
    expect(request.headers.get("x-sl-requested-with")).toBe("fetch");
    expect(request.headers.get("x-unit-id")).toBe(UNIT);
    expect(new Uint8Array(await request.arrayBuffer())).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  });

  it("recusa antes da rede o que a API recusaria (tipo e tamanho)", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const svg = new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" });
    expect(brandLogoProblem(svg)).toMatch(/PNG, JPEG ou WebP/);
    await expect(createSaasData(session).uploadLogo(svg)).rejects.toBeInstanceOf(ProblemError);
    const big = new File([new Uint8Array(201 * 1024)], "logo.png", { type: "image/png" });
    expect(brandLogoProblem(big)).toMatch(/200 KB/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("o download devolve o ZIP, o nome e o SHA-256 anunciado", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(new Uint8Array([0x50, 0x4b]), {
          headers: {
            "content-type": "application/zip",
            "content-disposition": 'attachment; filename="exportacao-rede-20261201-1200.zip"',
            "x-content-sha256": "a".repeat(64),
          },
        }),
    );
    const file = await createSaasData(session).downloadExport("019a0000-0000-7000-8000-000000000002");
    expect(file.fileName).toBe("exportacao-rede-20261201-1200.zip");
    expect(file.sha256).toBe("a".repeat(64));
    expect(file.blob.size).toBe(2);
  });
});
