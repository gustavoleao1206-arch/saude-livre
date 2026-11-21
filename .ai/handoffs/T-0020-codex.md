# T-0020 — Logotipo oficial nas telas

## 1. Resumo

Marca oficial aplicada com `next/image` na barra lateral, no login e na demonstração. A marca completa usa 176 px de largura e altura automática, com dimensões intrínsecas 1200 × 441 e largura mínima de 120 px. O modo compacto usa o símbolo com 32 px de altura e largura automática, com dimensões intrínsecas 512 × 486. Ambos são decorativos (`alt=""`) dentro do link com nome acessível “Saúde Livre CRM — início” e destino `/dashboard`.

O ícone oficial foi copiado para a convenção `src/app/icon.png`, sem alteração dos bytes; o favicon antigo foi removido. Nenhum arquivo em `public/brand/` foi alterado. Sem filtros, máscaras, recoloração ou redesenho.

## 2. Arquivos criados/alterados

- `apps/web/src/components/shell/brand-logo.tsx`
- `apps/web/src/components/shell/brand-logo.test.tsx`
- `apps/web/src/app/(auth)/layout.tsx`
- `apps/web/src/app/globals.css`
- `apps/web/src/features/demo/design-system.tsx`
- `apps/web/src/app/icon.png` — criado por cópia do arquivo oficial.
- `apps/web/src/app/favicon.ico` — removido.
- `.ai/handoffs/T-0020-codex.md` — este relatório.

## 3. Componentes

| Componente | Caminho | Variantes | Testes |
| --- | --- | --- | --- |
| BrandLogo | `apps/web/src/components/shell/brand-logo.tsx` | Marca completa e símbolo compacto | 2 testes: origem das imagens, dimensões intrínsecas, imagem decorativa, link, nome acessível, foco por teclado e troca compacto → expandido |
| AuthLayout | `apps/web/src/app/(auth)/layout.tsx` | Temas claro e escuro | Lint, tipos e suíte completa; inspeção visual/E2E com Claude |
| DesignSystem | `apps/web/src/features/demo/design-system.tsx` | Marca completa e símbolo em painéis azul-marinho | Lint, tipos e suíte completa; inspeção visual/E2E com Claude |

## 4. Decisões de design

- Retirada a legenda “CRM · Gestão integrada” do BrandLogo: a arte já contém o nome e “CLÍNICA DE VACINAÇÃO”. O rodapé do login mantém a identificação do CRM.
- Login: painel azul-marinho apenas em torno da marca, no cabeçalho existente. Cartão do formulário, faixa de degradê, rodapé e controle de tema preservados.
- Demonstração: tanto a marca do cabeçalho quanto os dois exemplos receberam painéis `bg-brand-900` (`#15335e`, constante nos dois temas). Incluída a nota solicitada: “logotipo oficial; não recolorir, não distorcer, mínimo 120 px”.
- Barra lateral: mantidos os fundos existentes, azul-marinho claro `#15335e` e escuro `#0e213d`. Nenhum uso de `bg-primary` para a marca, pois esse token muda para turquesa no tema escuro.
- CSS: removidas regras da legenda textual e aplicado `--sidebar-ring` ao foco de BrandLogo também fora da barra lateral, garantindo foco contrastante nos painéis escuros.
- Consultados os guias locais do Next.js em `01-app/01-getting-started/12-images.md`, `01-app/03-api-reference/02-components/image.md` e `01-app/03-api-reference/03-file-conventions/01-metadata/app-icons.md` antes da implementação.

## 5. Validação

| Comando | Resultado | Nº de testes |
| --- | --- | --- |
| `pnpm --filter @sl/web lint` | Código 0 | — |
| `pnpm --filter @sl/web typecheck` | Código 0 | — |
| `pnpm --filter @sl/web test` | Código 0 | 1760 em 85 arquivos |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"` | Código 0 após correção de formatação | — |

Resumo das saídas:

```text
$ eslint .

$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully

$ vitest run
Test Files  85 passed (85)
     Tests  1760 passed (1760)
  Duration  18.25s

Checking formatting...
All matched files use Prettier code style!
```

O primeiro Prettier encerrou com código 1 por formatação da nota em `design-system.tsx`; aplicado `pnpm exec prettier --write apps/web/src/features/demo/design-system.tsx` e repetido o comando completo, com código 0. O Vitest emitiu apenas o aviso informativo existente sobre `vite-tsconfig-paths` e a sugestão de reutilização de workers. Nenhuma configuração ou dependência alterada.

`cmp apps/web/public/brand/saude-livre-icone-512.png apps/web/src/app/icon.png`: código 0, arquivos idênticos.

`git diff --check`: código 0, sem saída. Scope guard executado com código 0, incluindo este relatório:

```text
node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0020
scope-guard: usando escopo específico de T-0020 (.ai/scope/T-0020.json).
scope-guard: 8 arquivo(s) verificados na branch feature/codex-T-0020 — todos no escopo de T-0020.
```

## 6. Capturas de tela

Não produzidas. A validação executada cobre código, DOM, tipos e formatação; não houve inspeção visual em navegador nesta entrega.

## 7. Desvios de escopo

Nenhum. Alterações limitadas à política T-0020. Sem rede, dependências novas ou operações de commit/branch.

## 8. Limitações e pendências

E2E não executados, conforme a instrução específica da tarefa de que rodam com o Claude. Não há declaração de aprovação visual ou E2E.

## 9. Solicitações ao Claude

- Executar os E2E e conferir login, barra lateral expandida/compacta/mobile e demonstração nos dois temas, além do ícone na aba.
- Nenhuma solicitação de dependências, contratos, endpoints ou configuração.

## 10. Riscos percebidos

Nenhuma alteração de autenticação, autorização, CSP ou dados pessoais. Arquivos de imagem locais e oficiais; dimensões intrínsecas e uma dimensão CSS automática preservam as proporções. A confirmação visual nos tamanhos de viewport fica pendente para a revisão do Claude.
