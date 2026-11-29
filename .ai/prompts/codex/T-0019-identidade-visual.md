# T-0019 — Identidade visual do manual da marca

## Contexto

O proprietário enviou o manual da marca do Saúde Livre (21/11/2026) para o visual do sistema. O Claude leu as 13 páginas. Esta seção resume o que vale para as telas.

**Cores web, exatamente como no manual:**

| Cor | Hex | Uso no manual |
|---|---|---|
| Azul-marinho | `#15335e` | cor principal do logotipo (PANTONE 540 C) |
| Azul | `#17497e` | apoio |
| Azul médio | `#0072a2` | apoio e meio do degradê |
| Turquesa | `#6de0e4` | símbolo e início do degradê (PANTONE 310 C) |
| Azul escuro | `#0b4780` | fim do degradê |
| Cinza escuro | `#464753` | texto de apoio ("CLÍNICA DE VACINAÇÃO") |
| Cinza | `#8f9498` | apoio |

**Degradê linear do símbolo:**
- `#6de0e4` em 30 %;
- `#0072a2` em 80 %;
- `#0b4780` em 100 %.

**Fonte:** Cabin, nos pesos Regular (400), Medium (500), Semibold (600) e Bold (700).

**Restrições do manual:**
- não usar cores fora da escala institucional;
- não criar versões do logotipo, não distorcer, não mudar a proporção e não tirar nem pôr elementos;
- o logotipo reduzido tem no mínimo 120 px de largura.

**O CRM hoje:**
- fonte Inter, pelo `next/font/google` em `src/app/layout.tsx`;
- paleta azul-marinho e dourado em `src/app/globals.css`;
- selo dourado "SL" em `components/shell/brand-logo.tsx`.

O dourado não está no manual.

**Regras:**
- escopo `.ai/scope/T-0019.json`;
- sem commits, sem rede e sem dependências novas;
- arquivos do Claude só para importar.

**Relatório:** `.ai/handoffs/T-0019-codex.md`, com o que mudou, os contrastes da seção 4 e os comandos com a saída.

## 1. Cores (`src/app/globals.css`)

1. **Escala da marca.** Troque as escalas `navy` e `gold` por escalas da marca a partir das cores do manual, por exemplo `--color-brand-*`, `--color-aqua-*` e `--color-slate-*`.
   - As 7 cores do manual entram exatas.
   - Os tons intermediários (50 a 950) para fundos e bordas saem só dessas cores.
2. **Tokens semânticos do tema claro:**
   - `--primary` e `--sidebar` em `#15335e`;
   - `--link` e `--ring` em `#0072a2`;
   - `--accent` e os destaques que hoje usam dourado passam a turquesa clara, derivada de `#6de0e4`;
   - os gráficos (`--chart-1` a `--chart-5`) usam as cores da marca, distinguíveis entre si.
3. **Tema escuro:** ajuste os mesmos tokens com contraste equivalente.
4. **Cores de estado** (`success`, `warning`, `danger`): continuam. Elas são funcionais, não são da marca. A `info` pode passar a `#0072a2`.
5. **Degradê:** crie um token, por exemplo `--brand-gradient`, com as paradas do manual. Use-o com moderação: a faixa ou o painel da tela de login e, se couber, um detalhe do topo ou da barra lateral. Nunca atrás de texto pequeno.
6. **Troca completa.** Procure os usos de `gold-*` e `navy-*` nos arquivos do escopo e troque todos pelos tokens novos. Nenhum arquivo do escopo deve sobrar com o dourado.

## 2. Fonte (`src/app/layout.tsx`)

- Troque a Inter pela **Cabin**, com `next/font/google`, do mesmo jeito: variável CSS (por exemplo `--font-cabin`), `subsets: ["latin"]`, `display: "swap"` e os pesos 400, 500, 600 e 700.
- Ajuste `--font-sans` e `--font-heading` no `globals.css`.
- Mantenha `await connection()` e o resto do layout como estão. O scope guard confere.
- O `next/font` baixa a fonte no build. O build de produção e os E2E rodam com o Claude, fora do sandbox.

## 3. Marca no topo e no login (`components/shell/brand-logo.tsx`, `app/(auth)/layout.tsx`)

Os arquivos oficiais do logotipo ainda não chegaram: eles vêm do Departamento de Publicidade e Promoção. **Não desenhe, não recrie e não aproxime o logotipo nem o símbolo.** O manual proíbe versões.

Até os arquivos chegarem:
- **Tire o selo dourado "SL".**
- **Mostre o nome em texto:** "Saúde Livre", em Cabin Bold, no azul-marinho (ou branco sobre fundo escuro), com "CRM · Gestão integrada" em cinza (`#464753`, ou o equivalente claro sobre fundo escuro).
  - Sem símbolo e sem imitação do desenho.
  - No modo compacto da barra lateral, mostre só as iniciais em texto, sem a cor dourada.
- **Mantenha o resto:** o `aria-label`, o link para `/dashboard` e o comportamento atual.
- **Deixe a troca fácil:** escreva o componente de forma que o logotipo oficial entre depois só como imagem, em `public/brand/`, sem refazer o layout. Explique como no relatório.

O favicon fica como está.

## 4. Acessibilidade

- **Texto:** contraste de pelo menos 4,5:1 (3:1 para texto grande). **Bordas e ícones de controles:** pelo menos 3:1.
- **Turquesa:** `#6de0e4` não serve para texto sobre fundo branco (cerca de 1,6:1). Use-a só como destaque, ou sobre o azul-marinho.
- **No relatório,** liste o contraste destes pares, nos dois temas:
  - texto principal sobre o fundo;
  - `--primary-foreground` sobre `--primary`;
  - link sobre o fundo;
  - texto da barra lateral sobre `--sidebar`;
  - `--ring` sobre o fundo.

## 5. Página de demonstração (`features/demo/design-system.tsx`)

Atualize a página para mostrar a paleta nova, o degradê, a fonte nos quatro pesos e a marca provisória.

## 6. O que não muda

- Textos, layouts, permissões e comportamento das telas.
- Os componentes de `components/ui/**`: eles seguem os tokens.
- Dependências: o `next/font/google` já está no projeto.

## 7. Testes

Rode e cole o resumo no relatório:

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
```

- Atualize os testes existentes que dependam do selo "SL" ou de classes `gold-*`.
- Um teste para a marca provisória: o nome em texto, o `aria-label`, o link e o modo compacto.

## 8. Critérios de aceite

- As cores, o degradê e a fonte seguem o manual.
- Nenhum dourado nos arquivos do escopo.
- Nenhum desenho de logotipo ou de símbolo feito à mão.
- Contrastes dentro do mínimo, com os números no relatório.
- Telas sem mudança de comportamento.
- Lint, tipos, testes e prettier verdes.
- Nenhum arquivo fora do escopo.
