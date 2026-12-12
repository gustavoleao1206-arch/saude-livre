# T-0083 — Revisão do Claude

**Parecer: aprovada.** Central de alertas, regras dos alertas, rotinas automáticas, relatórios programados e o resumo do dia (ADR-0045, etapa 5).

## O que foi conferido

- **Escopo:** `node scripts/scope-guard.mjs --base dd15228b --branch feature/codex-T-0083-alertas-rotinas-e-relatorios` → 19 arquivos, todos no escopo da T-0083.
- **Leitura do diff (todos os arquivos):**
  - nenhuma tela movimenta estoque, compra, muda preço, descarta ou envia nada;
  - **Reprocessar** chama só `runRoutine`, com confirmação e trava contra duplo clique;
  - os 409 (`stock.routine_not_due`, `stock.routine_done`, `stock.routine_running`) aparecem pelo texto da API;
  - os alertas travados não têm edição, e o desligar pede confirmação;
  - o limite é validado por `stockAlertRuleProblem`, a mesma regra da API (vazio volta ao padrão);
  - os alertas que têm rotina de aviso não mostram interruptor: ligam e desligam em Configurações → Avisos (a rota existe);
  - o texto "a cada 15 minutos" confere com `ROUTINE_TICK_MS` da API;
  - "Todas as unidades" omite `unitId`, e a API devolve só as unidades com `stock.read`.
- **Arquivos existentes alterados:**
  - `alert-href.ts` passou a receber só tipo, entidade e `vaccineId` (que é igual a `entityId` nos alertas por vacina, pelo contrato);
  - `items.tsx` (notificações) deixou de montar um `StockAlert` incompleto;
  - o painel usa `alert.key` e a prioridade;
  - a navegação ganhou 5 links e some na impressão;
  - os testes de `transfer-alerts` e `center-screens` foram atualizados para o contrato 0.55.0.
- **Permissões:**
  - custos e unidades vêm filtrados pela API (`costsHidden` e `unitsHidden` explicados na tela);
  - os filtros de rentabilidade e fornecedores só aparecem com `stock.costs.read`;
  - o CSV só aparece com `reports.export`;
  - regras e rotinas são somente leitura sem `canManage`.
- **Acessibilidade:**
  - diálogos com o Modal existente;
  - os selos de prioridade têm texto;
  - filtros rotulados; regiões de tabela rotuladas e focalizáveis;
  - resultado anunciado por `role=status`.

## Verificação (saídas desta revisão)

- `eslint src/features/stock src/features/notifications src/app/(app)/estoque tests/stock`: exit 0.
- `prettier --check` nos arquivos da tarefa: OK.
- `tsc --noEmit`: **exit 0**. O erro do contrato 0.55.0 em `items.tsx` foi resolvido.
- `vitest run tests/stock tests/notifications tests/api tests/supplies`: **1122/1122** (inclui os 7 casos de `transfer-alerts` que falhavam e os 31 novos).
- A conferência visual (375/768/1440, claro/escuro, impressão) fica no E2E da etapa, rodado pelo Claude.

## Observações (não bloqueiam)

- Na linha de totais do relatório, as colunas sem soma aparecem como "—".
- A impressão do detalhe esconde o cabeçalho com um seletor estrutural (`print:[&>div>div:first-child]:hidden`). Se a estrutura do `StockPage` mudar, ele precisa de revisão.
