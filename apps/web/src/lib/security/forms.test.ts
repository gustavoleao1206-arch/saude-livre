import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { hasCredentialQuery, isCredentialFormPath, isNativeFormPost } from "./credential-forms";

// Envio nativo de formulário (antes da hidratação ou por um gerenciador de senhas) nunca pode virar
// GET com os campos na URL: todo <form> declara method="post" como primeiro atributo.
const src = join(process.cwd(), "src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name) ? [path] : [];
  });
}

const forms = sources(src).flatMap((path) => {
  const source = readFileSync(path, "utf8");
  return [...source.matchAll(/<form\b/g)].map((match) => [relative(src, path), source.slice(match.index)] as const);
});

describe("formulários", () => {
  it("existem (a busca encontrou os formulários de credencial)", () => {
    expect(forms.map(([path]) => path)).toEqual(
      expect.arrayContaining([
        "features/auth/components/login-screen.tsx",
        "features/auth/components/required-password-screen.tsx",
        "features/auth/components/mfa-screen.tsx",
        "features/auth/components/enrollment-screen.tsx",
        "features/profile/components/change-password-form.tsx",
      ]),
    );
  });

  it.each(forms)('%s: <form method="post">', (_path, tag) => {
    expect(tag).toMatch(/^<form\s+method="post"[\s>]/);
  });
});

describe("credenciais fora da URL (proxy)", () => {
  it.each([
    "/login",
    "/login/mfa",
    "/login/mfa/cadastro",
    "/login/nova-senha",
    "/meu-perfil",
    // ADR-0035: o pedido do link e a redefinição de senha por e-mail.
    "/esqueci-a-senha",
    "/redefinir-senha",
    "/redefinir-senha/",
  ])("%s tem formulário", (path) => expect(isCredentialFormPath(path)).toBe(true));
  it.each(["/dashboard", "/loginx", "/usuarios", "/redefinir-senhax", "/esqueci-a-senha/outra"])("%s não", (path) =>
    expect(isCredentialFormPath(path)).toBe(false),
  );

  it.each([
    "/login?email=a%40b.test&password=x",
    "/login/nova-senha?newPassword=x&confirmation=x",
    "/login/mfa?code=123456",
    "/login/mfa?recoveryCode=ABCDE-12345",
    "/meu-perfil?currentPassword=x",
    "/esqueci-a-senha?email=a%40b.test",
    // O token só vale no fragmento; na query (link adulterado, extensão) ele é descartado.
    "/redefinir-senha?token=abc",
    "/redefinir-senha?newPassword=x&confirmation=x",
  ])("%s traz credencial", (url) => expect(hasCredentialQuery(new URL(url, "http://localhost"))).toBe(true));

  it.each([
    "/login",
    "/login?_rsc=abc",
    "/dashboard?password=x",
    "/usuarios?code=MCZ-01",
    "/redefinir-senha#token=abc",
    "/relatorios?token=x",
  ])("%s não traz", (url) => expect(hasCredentialQuery(new URL(url, "http://localhost"))).toBe(false));

  const post = (type: string | null, extra: Record<string, string> = {}) =>
    new NextRequest("http://localhost/login", {
      method: "POST",
      headers: { ...(type ? { "content-type": type } : {}), ...extra },
    });
  it.each(["application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "text/plain;charset=UTF-8"])(
    "POST nativo (%s) é reconhecido",
    (type) => expect(isNativeFormPost(post(type))).toBe(true),
  );
  it("Server Action, JSON e GET não são POST nativo", () => {
    expect(isNativeFormPost(post("multipart/form-data", { "next-action": "abc" }))).toBe(false);
    expect(isNativeFormPost(post("application/json"))).toBe(false);
    expect(isNativeFormPost(new NextRequest("http://localhost/login"))).toBe(false);
  });
});
