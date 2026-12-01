import type { DataImport, SessionContext } from "@sl/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProblemError } from "@/lib/api/problem";
import { createImportsData, importFileProblem, issuesCsv, issuesFileName, isWorking } from "./imports-data";

const UNIT = "019a0000-0000-7000-8000-000000000001";
const ID = "019a0000-0000-7000-8000-000000000009";
const session = { activeUnitId: UNIT } as unknown as SessionContext;

const item: DataImport = {
  id: ID,
  kind: "suppliers",
  status: "ready",
  format: "csv",
  fileName: "Fornecedores março.csv",
  rows: 3,
  unit: null,
  progress: { processed: 3, total: 3 },
  createdAt: "2026-12-01T12:34:56.000Z",
  createdBy: { userId: "019a0000-0000-7000-8000-000000000002", name: "Admin Fictício" },
  expiresAt: "2026-12-01T13:04:56.000Z",
  confirmed: null,
  finishedAt: null,
  preview: {
    kind: "suppliers",
    total: 3,
    created: 1,
    alreadyRegistered: 1,
    invalid: 1,
    invalidReasons: {
      cnpj_ausente: 0,
      cnpj_invalido: 1,
      cnpj_repetido: 0,
      razao_social_ausente: 0,
      razao_social_invalida: 0,
    },
    warnings: { nome_fantasia: 0, contato: 0, email: 0, telefone: 0 },
    errors: {},
  },
  result: null,
  issues: [
    { line: 3, reasons: ["ja_cadastrado"] },
    { line: 4, reasons: ["cnpj_invalido", "email"] },
  ],
  issuesTotal: 2,
  failureType: null,
  can: { confirm: true, cancel: true },
};

describe("fachada da importação de planilhas (ADR-0033)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const capture = () => {
    const seen: Request[] = [];
    vi.stubGlobal("fetch", async (input: Request) => {
      seen.push(input.clone());
      return Response.json(item, { status: input.method === "POST" && input.url.endsWith("/suppliers") ? 202 : 200 });
    });
    return seen;
  };

  it("o arquivo vai como os próprios bytes, com o tipo pela extensão, o nome codificado, o CSRF e a unidade", async () => {
    const seen = capture();
    // O Windows dá `application/vnd.ms-excel` a um CSV: o tipo enviado é o da extensão.
    const bytes = new TextEncoder().encode("CNPJ;Razão social\n11222333000181;Fictícia Ltda\n");
    const file = new File([bytes], "Fornecedores março.csv", { type: "application/vnd.ms-excel" });
    const created = await createImportsData(session).upload("suppliers", file);
    expect(created.status).toBe("ready");
    const request = seen[0]!;
    expect(request.method).toBe("POST");
    expect(new URL(request.url).pathname).toBe("/api/v1/imports/suppliers");
    expect(request.headers.get("content-type")).toBe("text/csv");
    expect(request.headers.get("x-file-name")).toBe(encodeURIComponent("Fornecedores março.csv"));
    expect(request.headers.get("x-sl-requested-with")).toBe("fetch");
    expect(request.headers.get("x-unit-id")).toBe(UNIT);
    expect(Array.from(new Uint8Array(await request.arrayBuffer()))).toEqual(Array.from(bytes));

    const xlsx = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "pacientes.xlsx", { type: "" });
    await createImportsData(session).upload("patients", xlsx);
    expect(new URL(seen[1]!.url).pathname).toBe("/api/v1/imports/patients");
    expect(seen[1]!.headers.get("content-type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
  });

  it("recusa antes da rede o que a API recusaria (.xls antigo, outro tipo, vazio, acima de 5 MB)", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(importFileProblem(new File(["x"], "antigo.xls"))).toMatch(/formato antigo/);
    expect(importFileProblem(new File(["x"], "planilha.ods"))).toMatch(/\.xlsx \(Excel\) ou \.csv/);
    expect(importFileProblem(new File([], "vazio.csv"))).toMatch(/vazio/);
    expect(importFileProblem(new File([new Uint8Array(5 * 1024 * 1024 + 1)], "grande.csv"))).toMatch(/5 MB/);
    expect(importFileProblem(new File(["a;b"], "ok.CSV"))).toBeNull();
    await expect(createImportsData(session).upload("suppliers", new File(["x"], "antigo.xls"))).rejects.toMatchObject({
      problem: { code: "data_import.file_invalid" },
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("cadastrar leva o Idempotency-Key (o dado, para repetir o mesmo pedido, ou um novo); ler e cancelar pelo id", async () => {
    const seen = capture();
    const data = createImportsData(session);
    await data.confirm(ID, "chave-de-teste-123");
    await data.confirm(ID);
    await data.get(ID);
    await data.cancel(ID);
    await data.list().catch(() => undefined);
    expect(seen.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      `POST /api/v1/imports/${ID}/confirm`,
      `POST /api/v1/imports/${ID}/confirm`,
      `GET /api/v1/imports/${ID}`,
      `POST /api/v1/imports/${ID}/cancel`,
      "GET /api/v1/imports",
    ]);
    expect(seen[0]!.headers.get("idempotency-key")).toBe("chave-de-teste-123");
    expect(seen[1]!.headers.get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[1]!.headers.get("idempotency-key")).not.toBe("chave-de-teste-123");
    expect(seen[2]!.headers.get("idempotency-key")).toBeNull();
    // Id fora do formato: não é de ninguém, e a rede nem é chamada.
    await expect(data.get("../outra-rota")).rejects.toBeInstanceOf(ProblemError);
    expect(seen).toHaveLength(5);
  });

  it("o problema da API vira ProblemError com o código (a tela mostra a mensagem do catálogo)", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { type: "about:blank", title: "Já existe", status: 409, code: "data_import.already_open" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    );
    const file = new File(["CNPJ;Razão social\n1;2\n"], "f.csv");
    await expect(createImportsData(session).upload("suppliers", file)).rejects.toMatchObject({
      problem: { code: "data_import.already_open" },
    });
  });

  it("o CSV das linhas com problema: só a linha e os motivos, com os rótulos e o BOM do Excel", () => {
    const csv = issuesCsv(item);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1).split("\r\n")).toEqual([
      "linha;motivos;descricao",
      "3;ja_cadastrado;CNPJ já cadastrado na rede (pulado, sem alterar)",
      "4;cnpj_invalido,email;CNPJ inválido | E-mail inválido (descartado)",
      "",
    ]);
    expect(issuesCsv({ issues: [{ line: 2, reasons: ['texto;com "aspas"'] }] })).toContain('"texto;com ""aspas"""');
    expect(issuesFileName(item)).toBe("importacao-fornecedores-20261201-1234-problemas.csv");
    expect(isWorking("checking")).toBe(true);
    expect(isWorking("running")).toBe(true);
    expect(isWorking("ready")).toBe(false);
  });
});
