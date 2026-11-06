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

  it("erro que não é da API vira mensagem genérica", () => {
    expect(problemMessage(new Error("boom"))).not.toContain("boom");
  });
});
