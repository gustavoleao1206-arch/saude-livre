# T-0070 — Revisão do Claude

## Rodada 1 (05/12/2026)

**Parecer:** aprovada, com dois ajustes de integração feitos pelo Claude em `print.css`. Eles estão descritos abaixo.

A base é a `feature/claude-caderneta-adulto` (develop 4d7ab61, contratos 0.45.0). O commit do Codex é o db77a9a,
integrado no 394e851.

### O pedido

O proprietário mandou o PDF "CADERNETA ADULTO - SAUDE LIVRE" com o pedido: "melhore a caderneta dos pacientes coloque
exatamente esta". O modelo impresso está em `docs/modelos/carteira-vacinas-adulto.pdf`, com a frente e o verso em PNG.

### Escopo

`git diff --stat c051caa db77a9a`: 10 arquivos, todos no escopo de `.ai/scope/T-0070.json`.
- **Novos:** `adult-vaccination-card.tsx`, `tests/applications/adult-vaccination-card.test.tsx` e o handoff.
- **Alterados:**
  - `history.tsx`, `vaccination-card.tsx`, `external-doses.tsx` e `print.css`;
  - três testes de aplicações.

O `scope-guard --branch` aponta `apps/web/e2e/applications-real.spec.ts`. É a mudança do Claude na árvore de trabalho
da branch de integração, não do Codex.

### O que mudou

- **O modelo do cartão.**
  - A aba "Cartão de vacinas" ganha "Modelo do cartão: Infantil · Adulto" (botões com `aria-pressed`).
  - O padrão é `defaultVaccinationCardModel`: o do adulto a partir de 18 anos, o infantil abaixo disso e sem a data de
    nascimento.
  - A escolha fica só no estado da tela, sem URL nem storage.
- **A carteira do adulto, como no impresso.**
  - **A frente** tem a grade de 6 colunas (dTpa/dT, Pneumo, Meningo B, Meningo ACWY, Outras e Outras) e a capa
    (`/brand/carteira-vacinas-adulto-capa.jpg`) com o nome e a data de nascimento.
  - **O verso** tem a grade de 9 colunas, de Hepatite A a HPV.
  - **Cada espaço** traz Data, Lote, Unid. e Ass. As células que sobram das 4 linhas ficam em branco.
  - **A dose de outro local** aparece com a Unid. "Outro local · <local>" e a Ass. vazia.
  - **O encaixe** é o de `placeOnAdultVaccinationCard`. O que não cabe vai para "Outras vacinas".
- **O "Adicionar" pelo espaço vazio** funciona nos dois modelos, pelo `VaccinationCardTarget`.
  - Na Pneumo, a "Linha no cartão" se limita às duas linhas da coluna.
  - Nas "Outras", a linha fica escondida e a vacina sem linha é aceita.
  - O cartão infantil continua igual: o alvo vem de `vaccinationCardSlotTarget`.
- **A impressão do adulto.**
  - A4 paisagem, com a frente numa folha e o verso na outra.
  - A faixa tem 280 × 88 mm, no centro da folha, com o degradê e as cores exatas do impresso.
  - A descrição da janela de impressão muda conforme o modelo.

### Os ajustes do Claude (`print.css`)

1. **O contraste no tema escuro.** O axe acusou `color-contrast` nos títulos das grades (`.adult-card-side-title`),
   porque a carteira herdava a cor do texto do tema escuro sobre o fundo branco do cartão.
   - `.adult-card` passa a usar `var(--foreground)`.
   - As células usam `#3d3d3d`, o cinza do impresso.
2. **O texto longo na impressão.** Uma Unid. longa ("Outro local · UBS …") empurrava a linha "Ass." para fora da célula
   de 18,25 mm.
   - O nome da vacina e as linhas Data, Lote e Unid. passam a ter uma linha só, com reticências.
   - A Ass. tem até duas linhas (nome e conselho).

### Observação para o proprietário

Na tela, a faixa azul dos títulos tem uma camada escura de 40% (`#0006`), para o texto branco passar no contraste do
axe. Na impressão, o degradê é o exato do PDF.

### Segurança e LGPD

- **Nenhum dado pessoal em console, storage ou URL.** O modelo escolhido também não vai para a URL.
- **A capa mostra só o nome e a data de nascimento**, como o impresso. O CPF não aparece, nem mascarado. O E2E confere
  isso.
- **Nenhuma rota, permissão ou contrato da API mudou.** O contrato 0.45.0 só acrescenta funções puras de apresentação.

### Os ajustes de E2E do Claude

`e2e/applications-real.spec.ts`, no teste do cartão:
- **O modelo:** confere o Adulto escolhido por padrão.
- **A capa:** o nome aparece e o CPF não, nem mascarado.
- **Os espaços:**
  - a Influenza traz o lote, a unidade, a aplicadora e o COREN;
  - a Febre Amarela traz a dose de outro local.
- **Telas:** nenhuma rolagem lateral e o axe sem violações a 375, 768 e 1440 px.
- **A impressão:**
  - o texto "duas folhas (frente e verso)" e um PDF de exatamente 2 páginas;
  - depois volta ao Infantil, com as verificações de antes.

No teste da T-0064, o Infantil começa escolhido.

### Verificação

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/contracts test` | Aprovado: 23 arquivos, 353 testes (8 novos em `vaccination-card-adult.test.ts`) |
| `pnpm --filter @sl/web lint` | Aprovado |
| `pnpm --filter @sl/web typecheck` | Aprovado |
| `pnpm --filter @sl/web test` | Aprovado: 180 arquivos, 3.165 testes |
| `prettier --check` (aplicações e o E2E) | Aprovado |
| Revisão visual com a API fictícia (Playwright, temporária) | Aprovada. Veja a linha abaixo. |
| Fila de ponta a ponta (`E2E_FULLSTACK=1`, banco `sl_integ_test`) | Resultado no histórico da tarefa |

A revisão visual teve um registro sintético com aplicações em várias colunas e uma dose de outro local. Ela cobriu:
- os temas claro e escuro, a 1440, 1200, 768 e 375 px;
- o axe sem violações;
- nenhuma rolagem lateral;
- o PDF da impressão com 2 páginas, a faixa de 279,7 × 87,7 mm no mesmo lugar nas duas.

### A validar pelo responsável técnico

A distribuição das vacinas nas colunas fica a validar, como já registrado no ADR-0014:
- quais linhas do catálogo entram nas duas "Outras";
- quantos espaços tem cada coluna;
- a dose sugerida pelo espaço.
