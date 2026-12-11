# T-0081 — Revisão do Claude

## Rodada 1 (11/12/2026)

**Parecer:** aprovada, com quatro ajustes feitos pelo Claude na integração. Não houve pedido de correção ao Codex.

A base é a `feature/claude-estoque-inteligente`, com a API da etapa 4 (ADR-0045, contratos 0.54.0, 80378a6b e
8db2ed85) e a camada de dados do web (e4c4f949: fachadas, API fictícia e mocks). A T-0082 correu ao mesmo tempo, em
outra worktree, com escopos sem interseção.

### O pedido

Etapa 4 do pedido do proprietário (§10, §37 e §38): a quarentena com o motivo, o detalhe do bloqueio com os
agendamentos afetados e a avaliação técnica, e a rede de frio (cadastro, registro manual, próximas datas,
ocorrências, lotes no equipamento, gráfico e a quarentena depois de uma leitura fora da faixa).

### Escopo

O scope guard, com a lista dos arquivos da worktree: os 18 arquivos estão no escopo de `.ai/scope/T-0081.json`.
- **Primeira passada:** apontou `estoque/bloqueios/[id]/page.tsx` fora do escopo.
- **Causa:** o erro era do escopo, não do Codex. O `matchesGlob` lê `[id]` como classe de caracteres.
- **Correção:** os dois escopos agora usam `[[]id[]]`, o padrão do projeto (30292914).

- **Rota nova:** `estoque/bloqueios/[id]`, com `requireSession` e `SessionSync`, e os `params` assíncronos.
- **Componentes novos:**
  - em `features/stock/quality/`: `quarantine.tsx`, `detail.tsx` e `states.tsx`;
  - em `features/stock/cold-chain/`: `equipment.tsx`, `events.tsx`, `lots.tsx`, `chart.tsx`, `quarantine.tsx` e
    `time.ts`.
- **Telas alteradas:**
  - `operations.tsx`: a lista de bloqueios e o link "Relatório" nos recolhimentos;
  - `cold-chain.tsx`;
  - `center/alert-href.ts`: o alerta `stock_block` leva ao detalhe.
- **Testes:** `quality-screens` (12 casos) e `cold-chain-screens` (10), e os ajustes de `screens` e de
  `final-review-screens`.

### O que foi conferido no diff

**O sistema não avalia a dose (§38)**
- A decisão começa em "Selecione". Nada sugere liberar nem pré-marca a escolha.
- Liberar pede o aceite próprio, com o texto do prompt: "A liberação é uma decisão técnica sua, registrada com a sua
  justificativa. O sistema não avalia a dose." Trocar a decisão limpa o aceite.
- O aviso no formulário: "O sistema não avalia a adequação das doses."
- Nas origens de qualidade, a lista de bloqueios não monta a liberação simples nem a perda direta (`LotActions`).
  Elas levam ao detalhe ("Avaliar", só com `stock.quality.release`).
- O descarte acima do limite diz que a perda espera em Aprovações e que as doses continuam bloqueadas.

**Bloquear é fácil**
- "Pôr em quarentena" aparece para quem tem `stock.block` ou `stock.quality.release`.
- O motivo é obrigatório, e "Outro" pede a descrição.
- Depois de uma leitura fora da faixa, a tela oferece os lotes do equipamento já marcados, com as doses livres. A
  pessoa revisa e confirma; nada é bloqueado sozinho.
- Se a gravação falhar no meio, os lotes já bloqueados saem da lista e a tela pede nova confirmação.

**Sem indicador fictício (§37)**
- Cada equipamento mostra "Registro manual" e a última medição ("sem medição" quando não há).
- Não há "tempo real", indicador animado nem integração simulada.
- O gráfico vem com a tabela equivalente, e as leituras substituídas ficam fora dele.

**Dados pessoais (§39)**
- O nome da pessoa no agendamento afetado só aparece quando a API manda (`patients.read` na unidade). Sem ele, a
  célula mostra "—", e o leitor de tela lê "sem permissão para ver o nome".
- Nenhum dado pessoal em URL, storage ou console. Os links usam só ids (o pedido de perda, no `#` de Aprovações).

**Acessibilidade e responsividade**
- Os formulários usam `method="post"`, a confirmação e os erros por campo.
- Os diálogos são os do projeto (foco preso e Esc). As tabelas ficam em região rolável com rótulo.
- `min-w-0` e `break-words` nos cartões, e grades responsivas.

### Ajustes do Claude na integração

1. **Arquivos da avaliação e da ocorrência:**
   - **O que faltava:** o prompt deixou o envio de arquivos para depois, porque o componente era da T-0082.
   - **O que entrou:** no histórico das avaliações e em cada ocorrência do equipamento, um botão "Arquivos" (com
     `aria-expanded`) monta o `<StockAttachments>` da T-0082.
   - **Quem envia:** quem tem `stock.quality.release` (avaliação) ou `stock.temperature.record` (ocorrência).
   - **Desenho:** o componente `StockAttachmentsToggle` fica em `features/stock/attachments`. Ele só consulta os
     arquivos ao abrir, para a página não fazer uma consulta por item.
2. **`aria-label` num `span`:** o axe recusa o atributo num elemento sem papel. Agora o "—" fica escondido do
   leitor de tela, e o motivo vem em `sr-only`. O teste foi ajustado.
3. **Singular:** a lista de bloqueios diz "1 agendamento afetado".
4. **Erro de tipo do `alert-href.ts`:** era o esperado antes da integração. Sumiu com a camada de dados na base.

### Verificação

Executada na `feature/claude-estoque-inteligente`, com a T-0081, a T-0082 e os ajustes:

| Verificação | Resultado |
|---|---|
| Lint, typecheck e Prettier | verdes |
| Vitest | 204 arquivos, 3.492 testes |
| Repetição | `quality-screens` 3 vezes seguidas, 12 de 12 |

Uma rodada isolada desses 4 arquivos, em paralelo, falhou uma vez no caso da quarentena, por tempo. Ele passou nas
três repetições e na bateria completa.

O Codex não conseguiu abrir a porta do E2E no sandbox (`EPERM`). O E2E com a API fictícia e o de ponta a ponta
rodaram depois, na branch integrada (relatório da etapa 4).
