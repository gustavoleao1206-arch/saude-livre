# ADR-0062 — Preços e serviços: tela nova de consulta e alteração de preços

- **Situação:** aceita e construída na branch `feature/claude-precos-servicos`. Pedido do proprietário de 21/12/2026 (arquivo
  `Prompt_Claude_Precos_e_Servicos_CCA_Saude.txt`). No ar desde 21/12/2026 às 22h36 (publicação 144, producao `16265e40`). Ligada só na
  Serraria desde as 23h09, com o OK dele (`PRICES_REDESIGN_UNITS`, reinício 145).
- **Apoia-se em:** a regra do preço vigente das vendas (Etapa 4a: `currentPrices`, preço da unidade acima do da rede), ADR-0060 (a busca do
  catálogo e a liberação por unidade), ADR-0061 (o mesmo padrão de liberação no estoque) e a visão de balcão (`SALES_DESK_UNITS`).
- **Não muda:** as rotas que gravam (`POST /sale-prices`, `POST /sale-prices/:id/cancel`, serviços e alçadas), as permissões, a regra do preço
  vigente, o histórico, as vendas concluídas e os preços acordados. Sem migração.

## 1. O problema

A tela de `/vendas/precos` ficava difícil de ler a 1300 px com o menu aberto (Serraria). A causa:

1. **A coluna das ações crescia com o texto.** Cada linha tinha dois botões com o nome inteiro do item ("Histórico de Meningocócica B",
   "Novo preço de Meningocócica B"). A tabela usava a largura automática: a coluna "Histórico" ficava com mais da metade da largura, os botões
   empilhavam e cada linha tinha uma altura.
2. **O valor e as palavras curtas quebravam.** O "R$" se separava do número (espaço comum), e "Origem" e "Unidade" partiam em duas linhas.
3. **A lista começava longe.** O cabeçalho, o estado do caixa e o aviso do caixa empurravam a tabela; não havia busca, filtro nem ordem.
4. O histórico abria numa janela por cima de tudo, e o preço novo não mostrava a diferença para o atual.

## 2. Decisões

### 2.1 Uma rota de leitura com a mesma regra da venda

- `GET /sale-prices/table?unitId=` (contratos 0.83.0, `sales.read`, a mesma checagem de unidade de `/sale-prices/current`). Devolve, por item, o
  **vigente** (pela mesma função `currentPrices` que o balcão e a confirmação da venda usam), a **próxima troca agendada** e os dados de busca da
  vacina (sigla, nomes alternativos, linha do cartão, código SI-PNI e as apresentações ativas: marca, fabricante, GTIN, registro, SI-PNI).
- **A próxima troca** (`nextPriceChanges`) aplica a mesma escolha (`pickCurrentPrices`) em cada instante futuro e devolve a primeira que muda o
  valor ou a origem nesta unidade. Um preço da rede agendado não aparece numa unidade com preço próprio, porque não muda o valor dela. Um agendado
  igual ao de hoje não conta e não esconde a troca de verdade que vem depois. Preço cancelado não conta.
- **A leitura é limitada:** parte do vigente de hoje (o mesmo `currentPrices`) e lê só as linhas que começam depois de agora. Basta, porque a
  linha da unidade sempre vence a da rede: as linhas antigas que perderam hoje não voltam a ganhar.
- **Item só com preço agendado** vem com `current: null`. A tela mostra "Sem preço vigente", nunca R$ 0,00.
- **Por que não calcular na tela:** copiar a regra no navegador cria uma segunda verdade. A tela só ordena e filtra o que a API escolheu.
- `GET /sale-prices/current` não muda.

### 2.2 Busca, filtros e ordem na hora

- A busca é a do catálogo (`matchCatalog`, ADR-0060), por `salePriceSearchDocument`: sem acento, sem diferença de maiúsculas, por nome, marca,
  fabricante, sigla, nome alternativo, GTIN e código. "meningo" acha a B e a ACWY; "triplice" acha "Tríplice". Filtra enquanto se digita, sem Enter.
- Filtro "Origem" (Unidade ou Rede) e, quando houver mais de um tipo, "Tipo". "Limpar filtros" quando nada é achado; Esc ou o X limpam a busca.
- Ordem por nome (padrão, A a Z), por valor (número, não texto) e pelo começo da vigência. Sem preço vigente fica no fim.
- A contagem acompanha: "34 itens" ou "2 de 34 itens".

### 2.3 O desenho segue a largura da lista, não a da janela

- A lista mede a própria largura (com o menu aberto, 1300 px de janela dão uns 980 px). **Larga** (880 px ou mais): ações com texto. **Compacta**
  (640 a 880 px): ações só com ícone e dica no foco ou no passar do mouse; se a origem é a mesma em todas as linhas, ela sai da tabela e aparece
  uma vez no topo ("Origem de todos: Rede"). **Lista** (menos de 640 px): cartões com nome e preço em destaque, origem e vigência abaixo e as duas
  ações como alvos de toque com nome visível.
- Tabela com larguras fixas (`table-fixed`): o nome comprido quebra na própria coluna e não empurra as ações. O preço usa espaço que não quebra
  ("R$ 4.321,09"), algarismos de largura igual, alinhamento à direita e 16 px. A vigência mostra a data e, abaixo, a hora no fuso da unidade.
- O cabeçalho da tabela fica preso ao rolar, logo abaixo da barra do topo.

### 2.4 Duas ações por linha

- "Histórico" (relógio) e "Novo preço" (etiqueta com mais). O nome inteiro vai só no rótulo acessível (`aria-label="Histórico de Meningocócica
  B"`), não no texto. Sem lápis: o preço não se edita, ganha uma vigência nova. Quem não gere a tabela da rede (`sales.prices.manage`) não vê
  "Novo preço".

### 2.5 Histórico em painel lateral

- Abre à direita, sem sair da lista. No topo, o preço vigente em destaque, a origem e a próxima troca. Abaixo, as alterações da mais nova para a
  mais antiga, com a situação (Vigente, Próximo, Agendado, Anterior, Cancelado), a origem, quem cadastrou e quando. A situação sai do vigente e do
  próximo que a API escolheu para a unidade.
- Ações, só para quem gere: "Novo preço com este valor" (substitui o "Alterar" da tela anterior, que também criava um preço novo) e "Excluir" do
  agendado, com os mesmos motivos de bloqueio. Ao fechar, o foco, a busca, a ordem e a rolagem continuam onde estavam.

### 2.6 Preço novo com a diferença antes de confirmar

- Um passo só: tipo, item (já escolhido quando vem da linha), origem ("Só nesta unidade (nome)" ou "Toda a rede"), valor e vigência. Enquanto se
  digita, o resumo mostra o item, o preço de hoje nesta unidade, o novo, a diferença em reais e em percentual, onde vale e a partir de quando.
- Sem preço de hoje, ou com preço zero, o percentual fica de fora, com o motivo. Preço da rede numa unidade com preço próprio: o resumo explica
  que o valor daqui não muda. Vigência futura: "Até lá, continua valendo R$ X".
- **Nada é gravado antes de "Cadastrar preço".** O formulário é o de sempre (`CommerceForm`): a caixa "Conferi os dados e confirmo esta operação",
  a trava contra clique repetido, a `Idempotency-Key`, os campos preservados e o erro explicado quando a API recusa.
- Depois da confirmação do servidor, a tabela é relida, a linha fica marcada por alguns segundos e o anúncio diz se o preço vale agora ou foi
  agendado. Trocar o tipo do item limpa o item escolhido.

### 2.7 A tela se mantém em dia

- A tabela é relida um segundo depois da próxima troca agendada (pela hora do servidor), sem F5, e também ao voltar para a aba depois de um minuto.
- Ao trocar de unidade, a tela é montada de novo (lista, contagem, filtros e histórico juntos). Uma resposta atrasada da unidade anterior é
  descartada: a tabela só aparece se o `unitId` dela for o da unidade ativa.
- Carregando, falha (com "Tentar novamente"), nenhum preço e nenhum resultado são estados diferentes. Sem a tabela, "Novo preço" fica
  desligado: não há preço de hoje para comparar.

### 2.8 Cabeçalho de consulta

- Nesta tela, a visão de balcão (`DeskShell`) passa a um modo de consulta: o nome da unidade em destaque ao lado do título, "Frente de caixa" e
  "Nova venda" com menos peso, sem o nome da pessoa e sem o convite para abrir o caixa. Sem caixa cadastrado, fica **um** aviso compacto com
  "Cadastrar caixa" para quem pode (e o selo do caixa sai, para não repetir). As outras páginas de vendas não mudam.

### 2.9 Serviços e Alçadas

- As mesmas operações (cadastrar, alterar, desativar e reativar serviço; salvar a tabela de alçadas inteira) e as mesmas permissões. O código
  dessas partes foi para `price-parts.tsx` e serve às duas telas, para não haver cópia. Serviços ganham a mesma leitura em linhas; Alçadas, os
  campos em grade.

### 2.10 Liberação por unidade

- `PRICES_REDESIGN_UNITS`: ids separados por vírgula, ou `*`. Só o servidor do web lê; ao navegador vão apenas os ids das unidades da própria
  sessão. Vazio ou ausente, vale a tela anterior. As duas telas gravam nas mesmas rotas e mostram os mesmos dados.
- Em produção, o web sobe com `env -i` e uma lista fechada (`infra/production/supervise.sh`): a variável entrou nela e na tabela do
  `infra/production/README.md`. O teste `apps/web/tests/infra/production-web-env.test.ts` falha se o web ler uma variável que o supervisor não
  repassa.
- **Sem botão de "visão clássica" por pessoa** (diferente do estoque): a tela anterior não tem fluxo que a nova não cubra, e um segundo caminho
  por pessoa dobraria os testes sem ganho. Se o proprietário quiser, a variável volta a unidade à tela anterior na hora.
- Na CI, o job do balcão liga a tela nova (Chromium, Firefox e a API real); o job E2E continua conferindo a tela anterior.

### 2.11 O que ficou de fora de propósito

- Os valores do anexo (Hepatite A, HPV, Meningocócica B) eram só referência visual: não estão em semente, teste nem documento.
- Sem indicadores, gráficos ou faixas decorativas. Custo e margem não aparecem nesta tela.

## 3. Perguntas ao proprietário (padrão conservador já adotado)

1. **À vista e parcelado.** O sistema guarda um preço por item, sem condição de pagamento. A tela não presume que seja à vista: mostra
   "Preço vigente". Preços diferentes por condição seriam regra comercial nova. *Padrão: um preço só.*
2. **Custo e margem para gerentes nesta tela?** *Padrão: não* (continuam no estoque, para quem vê custos).
3. **Itens sem preço nenhum** (cadastrados, sem vigente nem agendado) não aparecem, como antes. Quer uma visão "sem preço" para quem gere?
   *Padrão: não.*
4. **Origem padrão do preço novo:** "Só nesta unidade", como antes. Quer "Toda a rede" como padrão para a gestão da rede? *Padrão: unidade.*
5. **Quais unidades ligam primeiro.** *Padrão: nenhuma até o OK.*

## 4. Consequências

- Uma rota de leitura a mais, sem tabela nova. A rota de isolamento (`test/isolation/routes.ts`) cobre a permissão e a unidade de outra rede.
- O que a tela mostra como vigente é, por construção, o que a venda cobra. O teste da API compara as duas rotas antes e depois de uma troca
  agendada entrar; o E2E com a API real compara a tabela inteira com `/sale-prices/current`.
- O modo de consulta do `DeskShell` só vale nesta tela e só com a variável ligada.
