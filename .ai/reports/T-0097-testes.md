# T-0097 — Testes do catálogo de vacinas (T01 a T11)

Data: 20/12/2026 · Branch `feature/claude-catalogo-vacinas` · Só dados sintéticos. Nada foi executado em produção, e nenhuma transmissão oficial
saiu daqui. Banco próprio desta worktree (`sl_catalogo_test`), criado para isso.

## 1. Comandos e resultados

Números da última execução, **depois de juntar a `develop` em `9251b828`** (conciliação, contratos 0.78.0), no commit `79c741b4`.

| O que | Resultado |
|---|---|
| `packages/contracts`: `vitest run` | 49 arquivos, 665 testes aprovados |
| `apps/api`: `vitest run`, com PostgreSQL | 200 arquivos, 2.413 testes aprovados. 43 pulados por condição do próprio teste, como os de desempenho |
| `apps/web`: `vitest run` | 251 arquivos, 4.234 testes aprovados (59 do catálogo novo) |
| E2E com API fictícia, build de produção, catálogo **ligado**, Chromium e Firefox | 513 aprovados, 42 pulados, nenhuma falha e nenhum instável |
| A mesma suíte, catálogo **desligado** | 453 aprovados, 72 pulados, nenhuma falha |
| Ponta a ponta com **API e banco de verdade**, catálogo novo (`catalogo-real.spec.ts`) | 20 de 20 |
| Ponta a ponta com API e banco de verdade, todos os outros módulos (antes da junção) | 97 aprovados, nenhuma falha. 6 pulados: três pedem a unidade aberta (hoje é domingo) e três, o e-mail simulado, desligado no modo de produção |
| `format:check`, `lint`, `typecheck`, OpenAPI em dia | sem erro |
| `gitleaks`, `pnpm audit --prod --audit-level high` | nenhum segredo; nenhum aviso novo |
| Desempenho (`SL_PERF=1`, 600 vacinas e 1.200 apresentações) | 4 de 4 |
| **HawkScan** | **Não rodou:** o programa `hawk` e a chave `HAWK_API_KEY` não existem nesta máquina |

Para repetir o catálogo na tela:

```bash
CI=1 WEB_PORT=3247 STOCK_CENTRAL_UNITS='*' CATALOG_WORKSPACE_UNITS='*' pnpm --filter @sl/web test:e2e catalog-workspace.spec.ts
```

## 2. Cenários pedidos

"Spec" é `apps/web/e2e/catalog-workspace.spec.ts`; "API" são os `catalog-*.e2e.test.ts` de `apps/api/test/supplies`.

| # | O que foi conferido | Onde | Resultado |
|---|---|---|---|
| T01 Paridade | Cadastrar, editar, desativar e reativar vacina e apresentação; insumos inteiros; links antigos; restrições | Spec, `consumables.spec`, `supplies.spec`, testes de tela e a matriz | ✅ |
| T02 Integridade | Mudar só o nome manda só o nome: vínculos, códigos, linhas do cartão e histórico ficam. Duas pessoas na mesma vacina | Spec e API | ✅ |
| T03 Pesquisa | Item da última página pela primeira busca; com e sem acento; "gripe", siglas, códigos; filtros juntos; ordem; troca rápida; vazio; volta da ficha ao mesmo ponto | Spec, API, `catalog-search.test` | ✅ |
| T04 Indicadores | Os seis valem o total da lista que abrem. Sem cadastro, zero, fora do ar e restrito são quatro textos diferentes | Spec, API, ensaio real | ✅ |
| T05 Unidades | Mesmo produto, preço e saldo diferentes. Reserva, bloqueio, vencido e esgotado dão o mesmo número da Central do estoque. Sem preço; atalho de outra unidade não preenche nada, inclusive "Atualizar preço" | Spec e API | ✅ |
| T06 Perfis | Recepção, Aplicador, Gerente, quem só cadastra, Administrador e responsável técnico; unidade que a pessoa não tem. Custo, margem, contrato, auditoria e rascunho conferidos **no JSON** | Spec, API, ensaio real | ✅ |
| T07 Integrações | Sem código, com código e sem envio, envio com erro e envio aceito. Consultar, comparar e buscar não grava nem transmite | Spec e API | ✅ com envio **simulado**; a RNDS oficial não foi usada |
| T08 Atalhos | Os oito, com a apresentação escolhida, preenchimento, cancelamento e volta ao mesmo ponto. Nenhum grava; clique duplo no cadastro não duplica | Spec | ✅ |
| T09 Usabilidade | 360, 768, 1366 e 1920 px, claro e escuro, sem rolagem lateral e sem violação do axe (WCAG 2.2 AA); teclado; toque; nome de 120 letras; foco nunca atrás das barras; 6 ou mais vacinas sem rolar em 1366 × 768 | Spec | ✅ toque **emulado**; sem aparelho físico nem leitor de tela |
| T10 Desempenho | Ver a seção 4. Preço, estoque ou envios fora do ar: o resto continua | Spec, API, desempenho | ✅ |
| T11 Reversão | Edita no novo, volta ao anterior com a gravação, grava no anterior, retorna e tudo continua: cadastro, foto, bula, ficha | Spec e ensaio real | ✅ |

## 3. O que falhou no caminho

- **Teste do preço de outra unidade:** procurava o botão "Novo preço" e achava também os 30 "Novo preço de…". A tela estava certa. Corrigido e
  repetido seis vezes.
- **Ensaio real:** parou duas vezes em nomes de campo parecidos ("Nome 1", "Indicações") e uma em regra de verdade: **ninguém cadastra o próprio
  registro profissional**. O ensaio passou a criar o responsável técnico, com papel próprio, segundo fator e registro, e ele publica no login
  dele. A regra entrou no roteiro de implantação.
- **Uma execução dos fluxos reais** caiu porque rodei outra ao mesmo tempo, na mesma pasta de saída. Repetida sozinha, passou inteira.
- **`tenant-purge.e2e.test.ts`** já falhava na `develop` em `a15b91c8`: contava 98 migrações e havia 99. A conciliação corrigiu; com esta são 101.

## 4. Antes e depois

Mesmos dados, build de produção, Chromium, com a API fictícia:

| Medida | Catálogo anterior | Catálogo novo |
|---|---|---|
| Chamadas para abrir | 2 | 2 |
| Volume para abrir | 19,0 kB | 32,4 kB |
| Tempo até a lista | 179 ms | 213 ms |
| Buscar um termo | | 1 chamada, 1,3 kB, 378 ms (300 ms são a espera da digitação) |

O novo traz mais volume porque a mesma resposta já vem com preço, saldo, pendências e os seis indicadores. Na API real, com 600 vacinas e 1.200
apresentações, metade das consultas fica abaixo de 50 ms e a pior levou 78 ms. O número de consultas ao banco não cresce com a lista.

**Integridade:** a migração só acrescenta. Nenhuma linha de `vaccines`, `vaccine_products`, estoque, preço ou venda é alterada. Os testes de
edição comparam o cadastro inteiro antes e depois.

## 5. Capturas

Em `docs/catalogo-vacinas/evidencias/`, com dados sintéticos: Gestão, Atendimento, cartões, ficha, estoque, comparação, filtros, novo cadastro,
falha parcial, nome longo e o catálogo anterior.

## 6. Não verificado

- O catálogo com os dados de produção. Depende da publicação.
- Envio oficial à RNDS, que continua desligado.
- Conteúdo clínico, bulas e fotos: não há nenhum cadastrado, e isso cabe ao responsável técnico.
- Aparelho físico, leitor de tela e Safari.
- HawkScan.
