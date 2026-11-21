# T-0019 — Identidade visual do manual da marca

## O que mudou

- `apps/web/src/app/globals.css`: escalas `brand`, `aqua` e `slate` de 50 a 950, com as sete cores exatas do manual. Temas claro e escuro, gráficos, informação, foco e barra lateral atualizados. `success`, `warning` e `danger` preservados. O indicador lateral ativo agora é turquesa; foco na barra lateral usa `sidebar-ring` para contrastar com o fundo escuro.
- `apps/web/src/app/layout.tsx`: Cabin via `next/font/google`, variável `--font-cabin`, latin, swap e pesos 400/500/600/700. `font-sans` e `font-heading` apontam para Cabin. `await connection()`, nonce, Providers e metadados preservados.
- `apps/web/src/components/shell/brand-logo.tsx`: identificação provisória exclusivamente textual, “Saúde Livre” em Bold e “CRM · Gestão integrada” em cinza; branco e cinza claro na barra lateral e no tema escuro. Compacto com “SL” em texto simples. Link `/dashboard` e `aria-label="Saúde Livre CRM — início"` mantidos.
- `apps/web/src/app/(auth)/layout.tsx`: faixa de 4 px com `--brand-gradient`, `linear-gradient(90deg, #6de0e4 30%, #0072a2 80%, #0b4780 100%)`. Pseudoelemento decorativo, sem texto sobre o degradê, conservando borda, padding e estrutura existentes.
- `apps/web/src/features/demo/design-system.tsx`: sete amostras com nomes e hexadecimais, degradê, tokens dos dois temas, Cabin nos quatro pesos e marca textual completa/compacta. Amostras de cor têm legenda fora do preenchimento.
- `apps/web/src/components/shell/brand-logo.test.tsx`: nome em texto, legenda, nome acessível, destino, foco por Tab, ausência de imagem/símbolo e alternância compacto/expandido.
- `apps/web/tests/contrast.test.ts`: contraste atualizado para a paleta institucional, acrescido de texto secundário no fundo, texto primário da barra lateral e borda/foco lateral.

Nenhuma alteração em componentes `ui`, fachadas, permissões, API, dependências ou favicon. Sem commits e sem acesso à rede. Documentação local do Next consultada: `01-app/01-getting-started/13-fonts.md` e `01-app/03-api-reference/02-components/font.md`.

## Derivação das escalas

Interpolação por canal sRGB, arredondada para o inteiro mais próximo: `round(base × proporção + destino × (1 − proporção))`. Branco/preto só clareiam/escurecem as cores institucionais; não foi introduzida outra matiz de marca.

- `brand` 50/100/200/300/400: azul médio com branco, proporções 4/8/25/45/70%. 500/600/700/900 são azul médio, azul, azul escuro e marinho exatos. 800 é 50% azul escuro + 50% marinho; 950 é 65% marinho + 35% preto.
- `aqua` 50/100/200/300/400: turquesa com branco, proporções 10/20/40/60/80%. 500 é turquesa exata. 600/700/800/900/950: turquesa com marinho, proporções 80/60/40/20/10%.
- `slate` 50/100/200/300/400: cinza com branco, proporções 6/12/25/45/70%. 500 é cinza exato; 600/700 misturam cinza com cinza escuro em 65/30%. 800 é cinza escuro exato; 900/950 misturam cinza escuro com preto em 65/35%.
- Superfície de cartão escura: 85% marinho + 15% preto. Escala `info` acompanha `brand`.
- Gráficos claros: marinho, azul médio, turquesa, cinza escuro e cinza. Escuros: turquesa, azul clareado, cinza, turquesa clara e azul médio clareado. As tabelas de valores acessíveis dos gráficos existentes foram preservadas.

## Contrastes — seção 4

Calculados dos hexadecimais efetivamente presentes no CSS, por luminância relativa sRGB WCAG, `(Lmais clara + 0,05) / (Lmais escura + 0,05)`. Resultados abaixo arredondados apenas para apresentação. Texto ≥ 4,5:1; controles/foco ≥ 3:1. Os testes usam os valores sem arredondamento.

| Tema | Par de tokens | Cores (frente / fundo) | Contraste |
| --- | --- | --- | --- |
| Claro | `foreground` / `background` | `#15335e` / `#f8f9f9` | 11.94:1 |
| Claro | `primary-foreground` / `primary` | `#ffffff` / `#15335e` | 12.60:1 |
| Claro | `link` / `background` | `#0072a2` / `#f8f9f9` | 5.07:1 |
| Claro | `sidebar-foreground` / `sidebar` | `#ffffff` / `#15335e` | 12.60:1 |
| Claro | `ring` / `background` | `#0072a2` / `#f8f9f9` | 5.07:1 |
| Claro | `muted-foreground` / `background` | `#464753` / `#f8f9f9` | 8.71:1 |
| Claro | `input` / `background` | `#5c5e68` / `#f8f9f9` | 6.11:1 |
| Claro | `input` / `card` | `#5c5e68` / `#ffffff` | 6.45:1 |
| Claro | Legenda da marca / sidebar | `#e3e4e5` / `#15335e` | 9.89:1 |
| Escuro | `foreground` / `background` | `#ffffff` / `#0e213d` | 16.11:1 |
| Escuro | `primary-foreground` / `primary` | `#0e213d` / `#6de0e4` | 10.30:1 |
| Escuro | `link` / `background` | `#6de0e4` / `#0e213d` | 10.30:1 |
| Escuro | `sidebar-foreground` / `sidebar` | `#ffffff` / `#0e213d` | 16.11:1 |
| Escuro | `ring` / `background` | `#6de0e4` / `#0e213d` | 10.30:1 |
| Escuro | `muted-foreground` / `background` | `#e3e4e5` / `#0e213d` | 12.65:1 |
| Escuro | `input` / `background` | `#8f9498` / `#0e213d` | 5.26:1 |
| Escuro | `input` / `card` | `#8f9498` / `#122b50` | 4.61:1 |
| Escuro | Legenda da marca / sidebar | `#e3e4e5` / `#0e213d` | 12.65:1 |

Os cinco pares obrigatórios passam nos dois temas. Também passaram as verificações de links em card/popover/muted, textos semânticos e estados, input/ring em card/background e sidebar-ring/sidebar-border em sidebar/sidebar-accent. As bordas `--border` permanecem divisórias decorativas; controles utilizam `--input`. A turquesa pura não foi aplicada como texto em superfície clara.

## Entrada futura do logotipo oficial

O link externo ao conteúdo de `BrandLogo` mantém nome acessível, destino, área mínima de interação e adaptação ao modo compacto. Substituir somente o bloco textual do ramo expandido por uma imagem oficial de `public/brand/`, com dimensões intrínsecas corretas, largura mínima de 120 px e altura automática, sem distorção. Como o link já tem nome acessível, a imagem pode usar `alt=""`. Usar apenas arquivos/variantes fornecidos pelo Departamento de Publicidade e Promoção. No compacto, manter as iniciais em texto: uma imagem oficial com menos de 120 px violaria o manual. Nenhum arquivo de imagem foi criado.

## Validação e saídas

Todos os quatro comandos obrigatórios concluíram com código 0:

### `pnpm --filter @sl/web lint`

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck`

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### `pnpm --filter @sl/web test`

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/Desktop/PROJETOS LEAO AMORIM TECNOLOGIA/saude-livre-worktrees/codex-T-0019/apps/web


 Test Files  85 passed (85)
      Tests  1739 passed (1739)
   Start at  17:16:51
   Duration  18.55s (tests 48%, environment 21%, import 17%, transform 7%, setup 7%)

    Isolate  85 workers spawned · ~529ms startup each (spawn + environment, per file)
             at least ~2.93s faster with isolate: false — reuses workers across files instead of one per file
```

### `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"`

```text
Checking formatting...
All matched files use Prettier code style!
```

O aviso do Vite sobre `vite-tsconfig-paths` e a sugestão de reutilizar workers são informativos. Não houve alteração de configuração/dependências.

Verificação focada adicional executada antes da suíte completa:

```text
pnpm --filter @sl/web test tests/contrast.test.ts src/components/shell/brand-logo.test.tsx
Test Files  2 passed (2)
Tests       51 passed (51)
Exit code   0
```

`git diff --check`: código 0, sem saída. Busca de tokens/classes antigos, nomes da antiga paleta e seus hexadecimais nos arquivos de código do escopo: nenhuma ocorrência (código 1 do `rg`, esperado para busca vazia). Tons funcionais de atenção continuam conforme solicitado.

Scope guard executado com código 0, incluindo o teste novo e este relatório:

```text
node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0019
scope-guard: usando escopo específico de T-0019 (.ai/scope/T-0019.json).
scope-guard: 8 arquivo(s) verificados na branch feature/codex-T-0019 — todos no escopo de T-0019.
```

## Solicitações ao Claude / validação externa

- Rodar build de produção e E2E (`WEB_PORT=3200 pnpm --filter @sl/web test:e2e`) fora do sandbox, conforme a seção 2 da tarefa. Não executados aqui; não são declarados aprovados. O download de Cabin ocorre no build.
- Conferir a renderização final com a fonte carregada em login, barra lateral expandida/compacta/mobile e demonstração nos dois temas. Os testes executados aqui verificam DOM, tipos e contraste dos tokens; não substituem essa inspeção visual em navegador.
- Aguardar os arquivos oficiais para uma tarefa futura de substituição da identificação textual. Nenhuma dependência nova necessária.

## Rodada 2

### Correção e teste de regressão

- Único token alterado: `.dark --destructive`, de `#ff9caf` para `#ffafbd`, igual ao `--danger` escuro. `--input`, `--card`, tema claro e demais tokens preservados. Nenhum componente `ui` alterado.
- `tests/contrast.test.ts`: composição alfa em sRGB, por canal, com arredondamento para 8 bits. `--input` a 30% sobre `--card` resulta em `rgb(56, 75, 102)`, ou `#384b66`, reproduzindo o fundo informado pelo axe. A razão de contraste é comparada sem arredondamento ao mínimo de 4,5:1.
- Adicionado o caso “texto do campo com erro sobre o fundo do campo no cartão, tema escuro”. Antes da troca do token, o teste falhou com `expected 4.490458758746151 to be greater than or equal to 4.5`; depois, o contraste passou a `5.121108842200749`.
- Cobertura adicional nos dois temas: texto destrutivo em background/card/popover; botão destrutivo normal e hover nessas superfícies; aviso de erro com fundo destrutivo a 5%; descrição de alerta com texto destrutivo a 90% sobre cartão. Os testes existentes de `danger`/`danger-soft` e dos demais pares continuam aprovados.
- Documentação local consultada antes da edição: `apps/web/node_modules/next/dist/docs/01-app/01-getting-started/11-css.md`. Sem acesso à rede, dependências novas ou commits.

### Contrastes antes e depois

Valores calculados por luminância relativa WCAG, com composição sRGB arredondada para 8 bits quando há transparência; razões arredondadas apenas nesta tabela. Nenhum dos pares conferidos piorou. O tema claro permaneceu idêntico.

| Tema | Par / superfície | Antes | Depois |
| --- | --- | --- | --- |
| Escuro | Campo inválido: destructive / input a 30% sobre card | 4,4905:1 | 5,1211:1 |
| Escuro | Texto destructive / background | 8,1516:1 | 9,2964:1 |
| Escuro | Texto destructive / card | 7,1457:1 | 8,1492:1 |
| Escuro | Texto destructive / popover | 6,3744:1 | 7,2696:1 |
| Escuro | Botão normal (20%) / background | 5,4830:1 | 6,0294:1 |
| Escuro | Botão hover (30%) / background | 4,3605:1 | 4,6439:1 |
| Escuro | Botão normal (20%) / card | 4,8651:1 | 5,3437:1 |
| Escuro | Botão hover (30%) / card | 3,9253:1 | 4,1781:1 |
| Escuro | Botão normal (20%) / popover | 4,4316:1 | 4,8128:1 |
| Escuro | Botão hover (30%) / popover | 3,6098:1 | 3,8759:1 |
| Escuro | Aviso de erro (fundo 5%) / card | 6,5365:1 | 7,3777:1 |
| Escuro | Descrição do alerta (texto 90%) / card | 6,0511:1 | 6,8649:1 |
| Escuro | danger / danger-soft | 7,3047:1 | 7,3047:1 |
| Claro | Campo inválido transparente / card | 7,4424:1 | 7,4424:1 |
| Claro | Botão normal (10%) / card | 6,2590:1 | 6,2590:1 |
| Claro | Botão hover (20%) / card | 5,2418:1 | 5,2418:1 |
| Claro | Botão normal (10%) / background | 5,9625:1 | 5,9625:1 |
| Claro | Botão hover (20%) / background | 4,9797:1 | 4,9797:1 |
| Claro | Aviso de erro (fundo 5%) / card | 6,8614:1 | 6,8614:1 |
| Claro | Descrição do alerta (texto 90%) / card | 6,2095:1 | 6,2095:1 |
| Claro | danger / danger-soft | 6,3454:1 | 6,3454:1 |

**Observação para o Claude:** o hover destrutivo sobre card/popover escuros já estava abaixo de AA e melhora, mas ainda fica em 4,1781:1 / 3,8759:1. Esta rodada verifica ausência de regressão nesses estados comparando com o token anterior; não declara esses dois pares aprovados em AA. Os estados normais do botão e todos os estados claros testados exigem ≥ 4,5:1. Avaliar o hover em tarefa própria; nenhuma alteração de componente foi feita nesta rodada.

### Validação e saídas

Os quatro comandos solicitados concluíram com código 0:

```text
pnpm --filter @sl/web lint
$ eslint .

pnpm --filter @sl/web typecheck
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully

pnpm --filter @sl/web test
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 Test Files  85 passed (85)
      Tests  1760 passed (1760)
   Start at  17:27:12
   Duration  17.86s (tests 50%, environment 22%, import 18%, setup 7%, transform 3%)

    Isolate  85 workers spawned · ~511ms startup each (spawn + environment, per file)
             at least ~2.83s faster with isolate: false — reuses workers across files instead of one per file

pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
Checking formatting...
All matched files use Prettier code style!
```

O teste focado anterior à correção (`pnpm --filter @sl/web test tests/contrast.test.ts`) encerrou com código 1: 68 passaram e 2 falharam, reproduzindo o campo inválido a 4,4905:1 e identificando o botão normal sobre popover a 4,4316:1. Ambos passam após a alteração, na suíte completa. Uma verificação exploratória anterior também identificou os hovers abaixo de AA descritos acima.

E2E não executados nesta rodada, conforme solicitado: o Claude fará a validação externa, incluindo os três casos dark de MFA em 375, 768 e 1440 px. Não há declaração de aprovação dos E2E.

`git diff --check`: código 0, sem saída. Scope guard: código 0, somente os três arquivos desta rodada:

```text
node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0019
scope-guard: usando escopo específico de T-0019 (.ai/scope/T-0019.json).
scope-guard: 3 arquivo(s) verificados na branch feature/codex-T-0019 — todos no escopo de T-0019.
```
