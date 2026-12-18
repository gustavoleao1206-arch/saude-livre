---
id: T-0092
titulo: Notas emitidas e recebidas no Ambiente Nacional
branch: feature/claude-nfse-distribuicao-adn
worktree: ../saude-livre-worktrees/nfse-adn
base: develop@988d6004
contrato: 0.62.0 (`fiscal-distribution.ts`)
depende_de: []
criada_em: 2026-12-18
---

# T-0092 — Notas emitidas e recebidas no Ambiente Nacional

## Objetivo

Pedido do proprietário em 18/12/2026: "Faça a integração com o NFSe da saude livre serraria buscando as notas emitidas e
recebidas". A API busca as notas no Ambiente Nacional (ADR-0050); a tela liga a busca por CNPJ, mostra a situação dela, os
totais do mês, a lista e o detalhe com o XML. **É só leitura:** nada aqui emite, cancela, confirma ou rejeita nota.

## Arquivos reservados (trava)

- `apps/web/src/app/(app)/fiscal/emitidas-e-recebidas/**`
- `apps/web/src/features/fiscal/distribution*` e `apps/web/src/features/fiscal/shared.tsx`
- `apps/web/src/mocks/fiscal/distribution.ts`
- `apps/web/tests/fiscal/distribution*`

## Permissões

A nota é do CNPJ, não da unidade. Use **`session.networkPermissions`**, nunca `session.permissions`:
- ver a página, buscar agora e baixar: `fiscal.read`;
- ligar e desligar: `fiscal.settings.manage`. Sem ela, mostre a situação sem o interruptor.

## Tela

### 1. Página e navegação

- Rota nova `src/app/(app)/fiscal/emitidas-e-recebidas/page.tsx`, igual às outras do Fiscal (`requireSession` e
  `SessionSync`), com `metadata` "Notas emitidas e recebidas". Componente em `src/features/fiscal/distribution.tsx`
  (divida em mais arquivos se passar de umas 350 linhas).
- Na navegação do `FiscalPage`, o atalho "Emitidas e recebidas" para quem tem `fiscal.read` de rede. O `FiscalPage`
  precisa aceitar esta página: sem a permissão de rede, o mesmo "Você não tem acesso a esta área". A descrição do
  cabeçalho desta página: "Notas de cada CNPJ no Ambiente Nacional da NFS-e".
- As outras páginas do Fiscal não mudam.

### 2. O CNPJ e a busca (topo)

- Com mais de um CNPJ, uma escolha (select) com o nome fantasia ou a razão social e as unidades: "Saúde Livre — Unidade
  Centro". Comece pelo primeiro que tenha a busca ligada; sem nenhum, o primeiro. O CNPJ formatado aparece abaixo.
- **Situação**, num bloco só, sem cartões dentro de cartões:
  - o texto de `FISCAL_DISTRIBUTION_SYNC_STATUS_LABELS` (nunca só a cor), num `Badge`;
  - "Atualizado em {upToDateAt}" e, se ligada, "Próxima busca: {nextRunAt}". Datas em `America/Maceio`;
  - `problem.message` num `Alert`, quando houver (o texto já orienta; não mostre o código a não ser entre parênteses);
  - `counts.unreadable > 0`: "{n} documento(s) não puderam ser lidos e estão guardados. Avise o suporte do sistema.";
  - ambiente `homologation`: "Ambiente de teste (Produção Restrita), sem valor fiscal.".
- **Interruptor "Buscar as notas deste CNPJ"** (`fiscal.settings.manage`):
  - ao ligar, um diálogo: "Ligar a busca das notas?" — "O sistema consulta o Ambiente Nacional com o certificado A1 deste
    CNPJ, uma vez por hora, e guarda as notas emitidas e recebidas. Nada é emitido nem cancelado.";
  - ao desligar: "Desligar a busca?" — "As notas já recebidas continuam aqui. Ao religar, a busca continua do ponto em que
    parou.";
  - sem certificado (`certificateExpiresAt` nulo) ou vencido: o interruptor desabilitado, com o motivo e o atalho para
    `/fiscal/configuracao` ("Enviar o certificado A1");
  - conflito de versão: recarregue a situação e mostre a mensagem.
- **"Buscar agora"**, com a busca ligada. Depois do pedido: "Busca pedida.".
- Com `status` `waiting` ou `running`, recarregue a situação a cada 15 segundos, só com a aba do navegador visível, e pare
  nos outros estados. Quando ela sair de `running` ou `waiting`, recarregue também a lista e os totais. Limpe o
  temporizador ao sair da página ou trocar de CNPJ.

### 3. Período e totais

- Campo de mês (`input type="month"`, rótulo "Mês da emissão"), começando no mês corrente de Maceió, e a opção "Todo o
  período". O mês vira `from` e `to` (primeiro e último dia).
- Dois totais lado a lado (empilhados no celular), de `distributionSummary`:
  - **Emitidas:** valor, "{n} notas", "ISS {valor}" e, se houver, "{n} canceladas, fora da soma";
  - **Recebidas:** o mesmo.

### 4. Lista

- Filtros: "Tipo" (Todas, Emitidas, Recebidas, Como intermediário, Outras), "Situação" (Todas, Válida, Cancelada,
  Substituída) e "Número da nota" (só números; busca ao confirmar ou depois de uma pausa na digitação). **Não há busca por
  nome**: não crie campo para isso.
- Colunas: Número, Tipo, Emissão, "Cliente ou fornecedor", Valor, ISS, Situação.
  - O número abre o detalhe (botão com nome acessível "Abrir nota {número}, {tipo}").
  - Abaixo do nome, o documento: o CNPJ formatado ou o CPF **já mascarado**, como veio. Sem nome: "Não identificado".
  - ISS retido: "{valor} (retido)". ISS nulo: "—".
  - A cancelada e a substituída com o texto da situação e o valor riscado (com `<s>`), nunca só a cor.
- `ListState` para carregar mais, erro e vazio. O vazio diz por quê:
  - busca desligada: "Ligue a busca para trazer as notas deste CNPJ.";
  - primeira busca em andamento: "A primeira busca está em andamento. O histórico pode levar alguns minutos.";
  - filtros sem resultado: "Nenhuma nota neste período com estes filtros.".
- No celular (375 px), sem rolagem lateral da página: a tabela vira lista de blocos ou rola dentro do próprio quadro, como
  nas outras telas do Fiscal.

### 5. Detalhe (diálogo)

- Título "Nota {número}", com o tipo e a situação.
- Dados: emissão (data e hora), competência (`dd/mm/aaaa`, sem passar por fuso), a outra parte com o documento, código do
  serviço, valor, ISS (retido ou não), valor líquido e a chave de acesso em fonte fixa, com quebra e um botão "Copiar
  chave".
- "Serviço": a descrição. Com `serviceDescriptionHidden`: "A descrição não aparece aqui porque a nota é de uma pessoa e
  pode trazer dado de saúde. Ela está no XML.".
- "Eventos": data e rótulo de cada um. Sem nenhum, não mostre a seção.
- `fiscalDocumentId`: o link "Abrir a nota da venda" para `/fiscal/{fiscalDocumentId}`.
- "Baixar XML", com a trava de clique duplo e o erro no diálogo, como em `downloads.tsx`.
- Não ofereça PDF: a API oficial do PDF foi desativada.

## Critérios de aceite

- Página "Notas emitidas e recebidas", com o atalho na navegação do Fiscal, só para vínculo de rede com `fiscal.read`.
- Situação da busca em texto, ligar e desligar com confirmação (só `fiscal.settings.manage`), "Buscar agora".
- Totais do mês de emitidas e recebidas; lista com filtros; detalhe com eventos e o XML.
- CPF só mascarado; nome, documento e chave de acesso fora de URL, `console` e storage; responsivo a 375 px; acessível.

## Testes (`tests/fiscal/distribution.test.tsx`)

Use `getFiscalStore`, `resetFiscalStore` e `runFiscalDistributionMock` (`@/mocks/fiscal/distribution`). Cubra:
1. sem `fiscal.read` de rede, a página recusa e o atalho não aparece; sem `fiscal.settings.manage`, não há interruptor;
2. sem certificado, o interruptor fica desabilitado com o motivo; com ele, ligar pede confirmação e muda a situação;
3. "Buscar agora" e o recarregamento a cada 15 segundos até ficar em dia (com relógio falso), e a parada depois;
4. totais, filtros (tipo, situação, número e mês) e os textos de lista vazia;
5. o detalhe: descrição omitida da pessoa, eventos da cancelada, link da nota da venda e o XML com clique duplo;
6. o problema da busca e o conflito de versão;
7. `axe` na página e no diálogo.

## Histórico

- 2026-12-18 — criada; a primeira execução parou sem código, pela cota do Codex.
- 2026-12-18 — o proprietário decidiu seguir só com o Claude Code (ADR-0051). A especificação veio para esta ficha, e a
  tela fica com o Claude, na mesma branch da API.
- 2026-12-18 — concluída. Revisão e testes em `.ai/reports/T-0092-review.md`.
