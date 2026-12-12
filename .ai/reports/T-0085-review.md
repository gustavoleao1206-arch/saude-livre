# T-0085 — Revisão do Claude

**Parecer: aprovada, com um ajuste do revisor.** Gráficos gerenciais (`/estoque/graficos`) e assistente sem IA
(`/estoque/assistente`), ADR-0045, etapa 5 (seções 44 e 45, aprovadas em 12/12/2026 com condições).

## O que foi conferido

- **Escopo:** `node scripts/scope-guard.mjs --base 8ca49dbe --branch feature/codex-T-0085-graficos-e-assistente` → 11
  arquivos, todos no escopo da T-0085. O único arquivo existente alterado é `features/stock/shared.tsx` (os dois links em
  "Resultados").
- **Condições da sessão principal, uma a uma:**
  - **Só dados do sistema:** as telas leem `stock.insights`, `stock.assistantAnswer`, `stock.center`,
    `stock.lossSummary` e `stock.profitability`, todas já existentes. Nenhum número é montado no navegador além de
    formatação e ordenação.
  - **Nenhum pacote novo:** `recharts`, `ChartCard` e `ChartContainer`, os mesmos dos gráficos da etapa 4.
  - **Tabela, imagem e clique:** cada gráfico (`insights/chart.tsx`) tem a tabela ao lado (com `caption` e cabeçalhos
    com `scope`), o papel `img` com o rótulo (título, período, séries e "Valores na tabela"), o clique na barra e na
    linha da tabela, e o link por teclado na primeira coluna.
  - **Custo e margem só com permissão:** valor do estoque, custo médio e preço de aquisição só aparecem quando a API
    devolve `financial` (todas as unidades da consulta com `stock.costs.read`); perdas, pelo `financial` da rota de
    perdas; margens só são consultadas quando alguma unidade da seleção tem `stock.costs.read`, e a tela mostra as
    unidades que a API considerou. Sem permissão, aparece o aviso, nunca zero no lugar do custo.
  - **Unidades:** o seletor mostra só as unidades com `stock.read`; a API continua sendo a autoridade.
  - **Previsão como estimativa:** o título diz "estimativa", a descrição traz o período (de hoje até o horizonte) e o
    método inteiro vindo da API; os valores previstos levam "≈". Nenhum número aparece como certo.
  - **Assistente, lista fechada:** só botões com as perguntas do catálogo (`aria-pressed`), nenhum campo de texto; as
    perguntas de custo somem sem `stock.costs.read`, e o endereço direto mostra a falta de permissão sem resposta.
  - **Fonte, período e unidade:** cada resposta mostra a fonte, o período, as unidades, o método e a hora em que foi
    gerada, a tabela formatada pelo tipo (dinheiro com 2 ou 4 casas, como vem), as notas e o aviso de corte em 20
    linhas.
  - **Só informa:** o único link de cada resposta leva à tela de origem. Não há botão de comprar, transferir, ajustar ou
    qualquer escrita.
  - **Decisão 4:** o texto combinado aparece fixo no alto da tela, sem botão e sem promessa; outra linha diz que nada vai
    a um provedor de IA.
  - **Pacientes:** nenhum nome de paciente; as respostas vêm prontas da API, que não os traz.
- **LGPD:** os filtros na URL são só IDs, números de meses e códigos de pergunta; nada vai para storage nem para o
  console.
- **Acessibilidade:** seletores rotulados com os erros ligados; estados de carregando (com redução de movimento), erro
  ("Tentar de novo") e falta de permissão; animações dos gráficos desligadas; cores pelos tokens dos dois temas.

## Ajuste do revisor

Os cliques foram conferidos contra as telas de destino. O histórico e a central leem os filtros da URL (mês, vacina,
faixa, unidade); recebimentos, perdas, rentabilidade, sugestão de compra e vendas abrem a tela de origem sem filtro,
porque não leem a URL. No preço médio de aquisição, o clique ia para recebimentos sem o mês. Agora vai para o histórico
com as entradas por nota daquele mês (`kind=entry`, o período e a vacina), que é o detalhe exato da barra
(`insights/dashboard.tsx`, função `monthly` com filtros extras).

## Verificação (saídas desta revisão)

- `eslint` nos arquivos da tarefa: exit 0.
- `tsc --noEmit`: exit 0.
- `vitest run tests/stock/insights-screens.test.tsx tests/stock/assistant-screens.test.tsx`: **20/20**.
- `prettier --check`: OK.
- O Codex rodou a suíte web inteira (210 arquivos, 3.610 testes). O E2E dele não abriu a porta (`listen EPERM` no
  sandbox). A conferência visual (375/768/1440, claro/escuro, axe, sem rolagem lateral) fica no E2E da etapa
  (`e2e/stock.spec.ts`), rodado pelo Claude fora do sandbox depois da integração.

## Observações (não bloqueiam)

- Recebimentos, perdas, rentabilidade, sugestão de compra e vendas ainda não leem filtros da URL. Os cliques desses
  gráficos levam à tela certa, mas sem o mês ou a vacina já escolhidos. Ensinar essas telas a ler a URL fica para uma
  próxima tarefa de interface.
- O rodapé dos gráficos mostra a hora em que a consulta terminou no navegador, porque o contrato dos gráficos não traz
  `generatedAt`. O assistente usa o `generatedAt` da API.
