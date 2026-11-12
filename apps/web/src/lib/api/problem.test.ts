import { describe, expect, it } from "vitest";
import { ProblemError, problemFieldErrors, problemFromCode, problemMessage, toProblemError } from "./problem";

describe("ProblemError", () => {
  it("usa a mensagem do catálogo quando não há detail", () => {
    const error = new ProblemError(problemFromCode("auth.invalid_credentials"));
    expect(error.code).toBe("auth.invalid_credentials");
    expect(problemMessage(error)).toMatch(/[a-zà-ú]/i);
  });

  it("converte corpo inválido em erro genérico, sem vazar detalhes", () => {
    expect(toProblemError({ stack: "x" }, 500).code).toBe("internal_error");
    expect(toProblemError("<html>", 404).code).toBe("resource.not_found");
  });

  it("preserva erros por campo", () => {
    const error = new ProblemError(
      problemFromCode("validation_failed", {
        errors: [{ path: "memberships.0.unitId", message: "Selecione a unidade" }],
      }),
    );
    expect(problemFieldErrors(error)).toEqual([{ path: "memberships.0.unitId", message: "Selecione a unidade" }]);
  });

  it("campo do catálogo só quando a API não apontou campos (errors[] vazio)", () => {
    const own = new ProblemError(problemFromCode("access.cannot_grant_permission"));
    expect(problemFieldErrors(own)).toEqual([{ path: "memberships", message: problemMessage(own) }]);
    // No PATCH /roles a API aponta `permissions`: o `memberships` do catálogo não entra (o editor de
    // papéis não tem esse campo e mostraria a mensagem de concessão de vínculo).
    const onRoles = new ProblemError(
      problemFromCode("access.cannot_grant_permission", {
        errors: [{ path: "permissions", message: "Você só pode alterar papéis cujas permissões você tem na rede" }],
      }),
    );
    expect(problemFieldErrors(onRoles)).toEqual([
      { path: "permissions", message: "Você só pode alterar papéis cujas permissões você tem na rede" },
    ]);
  });

  it("erro que não é da API vira mensagem genérica", () => {
    expect(problemMessage(new Error("boom"))).not.toContain("boom");
  });
});
