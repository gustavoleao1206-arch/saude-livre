# T-0044 — O aviso de demonstração só fora de produção e o teste instável do estoque

## Contexto

O sistema está em produção (ccasaude.com) com os dados reais da rede, mas três avisos de demonstração estão fixos na tela:

| Onde | Texto |
|---|---|
| Login (`features/auth/components/login-screen.tsx`) | "Ambiente de demonstração · dados fictícios" |
| Rodapé da barra lateral (`components/shell/app-shell.tsx`, com o ícone `FlaskConical`) | "Ambiente de demonstração" |
| Rodapé da página (`components/shell/app-shell.tsx`) | "SAÚDE LIVRE CRM · Dados fictícios para demonstração" |

Além disso, há um teste instável no estoque.

Escopo: `.ai/scope/T-0044.json`. Sem commits, sem rede e sem dependências novas. Sem mudança na API, nos contratos ou nas permissões.

## 1. Os avisos só fora de produção

- **O sinal é o que o web já usa:** `process.env.NODE_ENV === "production"`. Ele já esconde a biblioteca de componentes (`app/dev/design-system/page.tsx`) e os perfis do mock (`mocks/session.ts`).
  - Não crie variável de ambiente nova nem leia a sessão para isso.
  - **Leia o valor na renderização**, e não numa constante de módulo, para o teste poder trocar com `vi.stubEnv`.
- **Em produção, os três avisos somem**, inclusive o ícone do rodapé da barra lateral.
  - O rodapé da página fica só com "SAÚDE LIVRE CRM", sem a frase de demonstração.
  - Não deixe espaço vazio nem borda sobrando no rodapé da barra lateral. Se ele ficar vazio, não renderize o `SidebarFooter`.
- **Fora de produção** (desenvolvimento e testes), tudo continua como hoje.
- O servidor e o navegador leem o mesmo valor do build, então não há diferença de hidratação. Não use `useEffect` para isso.

## 2. O teste instável do estoque

Em `tests/stock/screens.test.tsx`, no teste "hash abre pedido próprio, desliga minha decisão e rola após montagem", a rolagem acontece depois da montagem, mas o teste confere logo depois do `findByText`:

```ts
expect(scroll).toHaveBeenCalled();
```

Ele falhou na CI e passou ao repetir.
- Envolva a conferência num `waitFor`: `await waitFor(() => expect(scroll).toHaveBeenCalled())`.
- Confira no mesmo arquivo se outra conferência de rolagem tem a mesma corrida, e corrija do mesmo jeito.
- Não mude a tela do estoque.

## 3. Testes

- **Login** (`features/auth/components/screens.test.tsx`) e **shell** (`components/shell/app-shell.test.tsx`):
  - com `vi.stubEnv("NODE_ENV", "production")`, nenhum dos três textos aparece e o rodapé da barra lateral não fica vazio;
  - sem isso (o ambiente de teste), eles aparecem;
  - `vi.unstubAllEnvs()` depois de cada caso.
- **O teste do estoque:** rode o arquivo algumas vezes para conferir.

Os E2E (`e2e/**`) são do Claude.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
```

**Relatório:** `.ai/handoffs/T-0044-codex.md`, com:
- os arquivos;
- as decisões;
- "Solicitações ao Claude", se houver.
