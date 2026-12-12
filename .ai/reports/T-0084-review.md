# T-0084 — Revisão do Claude

**Parecer: aprovada.** Histórico das movimentações (`/estoque/historico`), ADR-0045, etapa 5.

## O que foi conferido

- **Escopo:** `node scripts/scope-guard.mjs --base dd15228b --branch feature/codex-T-0084-historico-das-movimentacoes` → 8 arquivos, todos no escopo da T-0084. Nenhum arquivo existente alterado.
- **Leitura do diff (todos os arquivos):**
  - só consulta; nenhum botão registra, altera, aprova ou estorna estoque;
  - os saldos antes e depois vêm prontos da API (o cliente não recalcula o razão);
  - o limite de período bate com a API e com o mock (`(até − de) ≥ 366` dias é recusado);
  - lote só com unidade escolhida;
  - os links dos documentos apontam para rotas que existem; aplicação e venda ficam sem link.
- **Permissões:**
  - o seletor mostra só unidades com `stock.read`;
  - o CSV aparece só com `reports.export` (a API autoriza e audita);
  - a falta de `stock.read` usa a mensagem padrão do `StockPage`.
- **LGPD:**
  - os filtros na URL são só IDs, datas e códigos, sem nome nem dado pessoal;
  - nada vai para storage nem para o console.
- **Acessibilidade:**
  - campos rotulados, erros associados e foco no primeiro inválido;
  - tabela com `caption` e cabeçalhos com `scope`; região rolável rotulada e focalizável;
  - `details/summary` para o detalhe; esqueletos respeitam a redução de movimento.

## Verificação (saídas desta revisão)

- `eslint` nos arquivos da tarefa: exit 0.
- `prettier --check`: OK.
- `tsc --noEmit`: o único erro é `features/notifications/items.tsx`, já previsto e corrigido pela T-0083 (sem erro nos arquivos da T-0084).
- `vitest run tests/stock/audit-screens.test.tsx`: **22/22**.
- A conferência visual (375/768/1440, claro/escuro, impressão) fica no E2E da etapa (`e2e/stock.spec.ts`), rodado pelo Claude fora do sandbox.

## Observações (não bloqueiam)

- Quando o movimento ligado ao estorno está fora da página carregada, a tela não mostra a data dele, porque o contrato só traz o ID. É uma limitação aceita: a âncora aparece quando a outra linha é carregada.
- A suíte completa do Codex teve uma falha intermitente em `tests/supplies/card-group.test.tsx`, que passou na repetição. Ela não está no escopo desta tarefa; na revisão, `tests/supplies` passou inteiro.

## Correção depois da integração (Claude, 12/12/2026)

O E2E com mocks da etapa 5 (`e2e/stock.spec.ts`, "inteligência gerencial…") achou rolagem lateral da página em 768 e
1024 px (`scrollWidth` 807 e 1071): os textos só para leitor de tela (`sr-only`, posição absoluta) das colunas fora da
tela escapavam do contêiner com rolagem da tabela. Correção de uma linha em `features/stock/audit/print.css`
(`position: relative` em `.audit-table-region`); o E2E passou nos 6 tamanhos e temas. Fica de lição para os próximos
prompts: tabela larga com rolagem própria pede o contêiner posicionado.
