# T-0020 — Logotipo oficial nas telas

## Contexto

Na T-0019, a marca entrou só em texto ("Saúde Livre · CRM · Gestão integrada"), à espera dos arquivos oficiais. O proprietário enviou a arte da letra-caixa: o logotipo oficial em branco sobre azul-marinho. O Claude extraiu a marca **sem a frase da unidade e sem mexer no desenho** (o branco vira transparência; nada foi redesenhado nem recolorido) e pôs os arquivos em `apps/web/public/brand/`:

| Arquivo | Tamanho | O que é |
|---|---|---|
| `saude-livre-marca-branca.png` | 1200 × 441 | marca completa (símbolo, "Saúde Livre®" e "CLÍNICA DE VACINAÇÃO"), branca, fundo transparente |
| `saude-livre-simbolo-branco.png` | 512 × 486 | só o símbolo, branco, fundo transparente |
| `saude-livre-icone-512.png` | 512 × 512 | símbolo branco num quadrado azul-marinho `#15335e` de cantos arredondados, para o ícone da aba |

**Regras do manual da marca:**
- não distorcer, não mudar a proporção, não recolorir e não criar versões;
- largura mínima de 120 px para a marca completa.

**Por isso:**
- sem filtros CSS (`invert`, `brightness`, `hue-rotate`), sem `mask` colorida e sem SVG redesenhado;
- a marca branca só aparece sobre fundo azul-marinho escuro, como na letra-caixa.

**Regras da tarefa:**
- escopo `.ai/scope/T-0020.json`;
- sem commits, sem rede e sem dependências novas;
- os arquivos de `public/brand/` não mudam (são do Claude).

**Relatório:** `.ai/handoffs/T-0020-codex.md`.

## 1. Barra lateral (`components/shell/brand-logo.tsx`)

1. **Barra expandida:** troque o bloco de texto pela marca completa, com `next/image` (`src="/brand/saude-livre-marca-branca.png"`, `width` e `height` na proporção 1200 × 441).
   - Exiba com pelo menos 120 px de largura (por exemplo, 160 a 180 px), sem distorcer.
   - A imagem é decorativa dentro do link: o link continua com `aria-label="Saúde Livre CRM — início"`, e a imagem usa `alt=""`.
2. **Barra compacta:** troque as iniciais "SL" pelo símbolo (`saude-livre-simbolo-branco.png`, proporção 512 × 486), com cerca de 32 px de altura.
3. **Fundo:** a barra lateral é azul-marinho nos dois temas, então a marca branca funciona. Se algum lugar usar o `BrandLogo` sobre fundo claro, ajuste esse lugar (seção 2).
4. **Legenda:** a linha "CRM · Gestão integrada" pode ficar abaixo da marca, em texto pequeno e claro, ou sair. A marca já diz "Clínica de vacinação". Decida e explique.

## 2. Tela de login (`app/(auth)/layout.tsx`)

- Hoje o `BrandLogo` fica sobre o fundo claro no tema claro. A marca branca precisa de fundo azul-marinho.
- Coloque-a numa faixa ou num painel azul-marinho (`--primary` ou `--sidebar`, `#15335e`) no alto da tela de login, nos dois temas.
- Mantenha o cartão do formulário, a faixa do degradê e o rodapé como estão.
- Contraste: branco sobre `#15335e` dá 12,6:1.

## 3. Ícone da aba

- Use `saude-livre-icone-512.png` como ícone do app: copie-o para `src/app/icon.png`, a convenção do Next.
- Remova o `src/app/favicon.ico` antigo, para o navegador não mostrar os dois.
- O proxy já deixa `/brand/*` e o ícone sem login.

## 4. Página de demonstração (`features/demo/design-system.tsx`)

- Mostre a marca completa e o símbolo sobre o azul-marinho, no lugar da marca em texto.
- Escreva uma nota: "logotipo oficial; não recolorir, não distorcer, mínimo 120 px".

## 5. Testes

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
```

- Atualize `components/shell/brand-logo.test.tsx`:
  - no modo expandido, uma imagem com o `src` da marca;
  - no modo compacto, o símbolo;
  - o link para `/dashboard` com o `aria-label`.
- Os E2E rodam com o Claude.

## 6. Critérios de aceite

- A marca oficial aparece na barra lateral e no login, sempre sobre azul-marinho, sem distorção e com pelo menos 120 px.
- O símbolo aparece no modo compacto e no ícone da aba.
- Nenhum filtro, recoloração ou desenho novo da marca.
- Lint, tipos, testes e prettier verdes.
- Nenhum arquivo fora do escopo.
