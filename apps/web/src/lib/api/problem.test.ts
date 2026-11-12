import { describe, expect, it } from "vitest";
import {
  ProblemError,
  problemFieldErrors,
  problemFromCode,
  problemMessage,
  problemRetryAt,
  toProblemError,
} from "./problem";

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

  it("conta bloqueada: título do catálogo + horário de liberação, sem a contagem do detail da API", () => {
    const receivedAt = new Date(2026, 10, 11, 14, 20, 0).getTime();
    const error = new ProblemError(
      problemFromCode("auth.account_locked", {
        retryAfterSeconds: 788,
        detail: "Tente novamente em cerca de 14 minutos.",
      }),
      receivedAt,
    );
    expect(problemRetryAt(error)).toEqual(new Date(receivedAt + 788_000));
    // 14:20:00 + 788 s = 14:33:08 → anunciado 14:34 (relógio local de quem usa; nunca antes da liberação).
    expect(problemMessage(error)).toBe(
      "Acesso bloqueado temporariamente por excesso de tentativas. Liberação às 14:34.",
    );
    expect(problemMessage(error)).not.toMatch(/cerca de|minutos|segundos/);
  });

  it("conta bloqueada sem retryAfterSeconds: só o título do catálogo", () => {
    const error = new ProblemError(problemFromCode("auth.account_locked", { detail: "Tente novamente às 14:35" }));
    expect(problemRetryAt(error)).toBeNull();
    expect(problemMessage(error)).toBe(problemFromCode("auth.account_locked").title);
  });

  it("outros códigos continuam preferindo o detail da API", () => {
    const error = new ProblemError(
      problemFromCode("validation_failed", { detail: "O corpo da requisição é grande demais." }),
    );
    expect(problemMessage(error)).toBe("O corpo da requisição é grande demais.");
  });

  it("erro que não é da API vira mensagem genérica", () => {
    expect(problemMessage(new Error("boom"))).not.toContain("boom");
  });
});
