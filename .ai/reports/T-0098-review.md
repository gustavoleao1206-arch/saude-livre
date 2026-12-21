# T-0098 — Parecer de revisão

**Tarefa:** estoque com tela nova, entrada por etapas e conferência guardada (ADR-0061, contratos 0.81.0)
**Branch:** `feature/claude-estoque-redesenho` · **Data:** 21/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** ✅ pronta para integrar na `develop`. Não publicada, desligada por padrão, e nada foi gravado em produção.

## 1. Como foi revisada

Dois pareceres independentes, cada um de um agente que não construiu o código e só leu o diff: um da API, dos contratos e da migração, outro das
telas. Depois, releitura do diff inteiro e um teste para cada defeito que a tela ou a resposta mostra.

## 2. Achados e destino

### API, contratos e migração (nenhum grave)

| # | Achado | Destino |
|---|---|---|
| 1 | Conferência de nota já lançada continuava ocupando vaga no limite de 100, sem aparecer para ninguém | Corrigido: a sobra é apagada antes de contar, e a entrada encerra a conferência em qualquer unidade da rede |
| 2 | A tela aceitava mais itens e lotes do que a entrada, e a busca parava em 50 | Corrigido: os limites têm nome no contrato, a tela avisa antes, e a busca vai até 100 |
| 3 | Resposta perdida ao guardar parecia alteração de outra tela, ou guardava duas vezes | Corrigido: mesma chave até ter resposta, e comparação com o que a própria tela enviou |
| 4 | Descartar não conferia a versão vista | Corrigido: `?version=` e 409 |
| 5 | Caractere de controle no texto livre virava erro interno | Corrigido no contrato: os textos são limpos |
| 6 | Conferência que não existe mais respondia como conflito | Corrigido: 404 ou 409, conforme o caso |
| 7 | Faltavam testes de concorrência entre salvar e dar entrada, de outra unidade e do limite | Escritos |

### Telas (2 graves, 11 médios e 7 baixos)

| # | Gravidade | Achado | Destino |
|---|---|---|---|
| 1 | **Grave** | Sair da conferência sem conexão perdia o digitado, sem aviso | Corrigido: fica na memória da aba, a lista avisa e retoma. Testes na tela e no navegador |
| 2 | **Grave** | "UN" virava a unidade da última entrada do fornecedor, em silêncio | Corrigido: é sugestão com botão, e o item continua "Sem unidade definida" |
| 3 | Média | Trocar a chave de acesso não voltava a guardar | Corrigido |
| 4 | Média | O motivo da recusa ao guardar não aparecia, e os campos não tinham limite | Corrigido: motivo na tela e limite nos campos |
| 5 | Média | Doses bloqueadas pela temperatura apareciam como "no estoque" no resultado | Corrigido: usa o que a API respondeu ("liberadas" e "bloqueadas") |
| 6 | Média | O painel trocava de item quando a busca movia um insumo | Corrigido: segue o número do item na nota |
| 7 | Média | O erro continuava vermelho depois da correção | Corrigido |
| 8 | Média | Abrir outra nota substituía a que não foi guardada | Corrigido: cada uma fica na lista |
| 9 | Média | Tirar um item não tinha volta | Corrigido: "Fora da entrada", com "Pôr de volta" |
| 10 | Média | Quantidade diferente da nota passava sem aviso | Corrigido: avisa no item, na lista e na revisão, sem impedir (pode ter faltado na caixa) |
| 11 | Média | Dava para confirmar com a busca das apresentações em andamento | Corrigido: é impedimento até terminar |
| 12 | Média | Os avisos da leitura ficavam recolhidos | Corrigido: o primeiro aparece inteiro no alto |
| 13 | Média | Campos de lotes diferentes tinham o mesmo nome no leitor de tela | Corrigido: cada lote é um grupo com nome |
| 14 | Baixa | O teclado do iPhone não oferecia o sinal de menos na temperatura | Corrigido no código; falta conferir num aparelho |
| 15 | Baixa | A comparação de preço que falhava não deixava tentar de novo | Corrigido |
| 16 | Baixa | "Próxima validade" incluía lote só com dose bloqueada ou pendente | Corrigido |
| 17 | Baixa | Várias notas de uma vez: a lista mostra as pendências contadas antes da busca das apresentações | **Mantido.** O número só pode ser maior que o real e se acerta ao abrir a nota |
| 18 | Baixa | O foco se perdia ao tirar um item | Corrigido: vai para "Pôr de volta" |
| 19 | Baixa | O leitor de tela anunciava "Guardada" a cada pausa | Corrigido: só a falha interrompe |
| 20 | Baixa | Com vários XML, faltava dizer que um deles já estava em conferência | Corrigido |

Na releitura achei mais dois: "Guardada" aparecia por quase um segundo com mudança ainda por enviar, e a lista da nota não dizia que o cadastro de
apresentações tinha falhado. A suíte completa da API achou o terceiro: as duas ações novas da auditoria não declaravam os campos permitidos, e o
registro ficava todo oculto. Agora guardam só o número da nota e quantos itens ela tem. Os três estão corrigidos.

## 3. Critérios de aceite

Tudo com dados fictícios. "Navegador" é o Playwright com a API fictícia (`e2e/stock-redesign.spec.ts`). "API de verdade" é o mesmo caminho com a API
e o PostgreSQL locais (`e2e/stock-redesign-real.spec.ts`).

| Critério | Prova |
|---|---|
| Unidade sem saldo mostra uma mensagem curta e a próxima ação | Navegador e componentes |
| Nota de 7 itens, 2 sem unidade: o filtro mostra exatamente os 2 | Navegador, API de verdade e componentes |
| Seletores vazios: carregando, falha, sem acesso e nenhum cadastro | Navegador e componentes |
| Vários lotes, soma dos lotes contra o item | Componentes, regras e API de verdade |
| Falha de conexão ao guardar, ao sair e ao confirmar | Navegador e componentes |
| Troca de unidade | Navegador, componentes e API |
| Perfis: administrador, aplicador, financeiro e recepção | Navegador, componentes e API |
| Voltar à lista e retomar de onde parou | Navegador e componentes |
| Confirmação repetida lança uma vez só | Navegador, componentes e API |
| Dose em conferência fora de "Disponíveis", registros anteriores intactos | Navegador (saldo e histórico antes e depois), API de verdade e API |
| 1158 × 762: ação principal e começo da lista sem rolar | Navegador, medido |
| 360 px: cartões, detalhe em tela cheia, sem rolagem lateral | Navegador, medido |
| Teclado e foco; acessibilidade WCAG 2.2 AA | Navegador, com axe em cada tela |

## 4. Verificações executadas

Em 21/12/2026, na branch já com a `develop@0b7af6bd`. As partes do `pnpm check --e2e` rodaram separadas, uma pesada por vez, e sem o
`scripts/e2e-fullstack.sh`, que apaga o banco `sl_dev`: a API de verdade usou um banco próprio desta sessão.

| Verificação | Resultado |
|---|---|
| Contratos: compilação e testes | 674 de 674 |
| Formatação (Prettier) | sem diferenças |
| Lint (API e site) e tipos (todo o repositório) | sem erros |
| Testes do site (Vitest) | 4.344 de 4.344; depois dos últimos ajustes, os do estoque de novo: 726 de 726 |
| Testes da API, em duas metades com bancos de teste próprios | 2.441 passaram e 43 ficaram de fora (dependem da CI). 1 falhou e mostrou o defeito da auditoria; corrigido, os dois arquivos de novo: 22 de 22 |
| Contrato OpenAPI em dia | sem diferença |
| Segredos (gitleaks) | nada encontrado |
| Dependências (`pnpm audit --prod --audit-level high`) | aprovado (1 baixa e 1 moderada, que já existiam) |
| Navegador, todos os testes, tela nova desligada (Chromium e Firefox) | 437 passaram e 92 ficaram de fora (pedem variável ou a API de verdade). 2 falharam com a máquina carregada e passaram sozinhos: o cadastro da empresa e a troca de unidade no Firefox, fora do estoque |
| Navegador, cenários novos, tela ligada | Chromium 10 de 10, Firefox 10 de 10 |
| O conjunto do job "balcão" da CI, tela ligada | 60 de 60 |
| API de verdade com o PostgreSQL local, banco novo | 20 de 20, com o login e a administração que vêm antes |

## 5. Segurança e LGPD

- Rede e unidade vêm da sessão, no servidor. A tabela tem `tenant_id`, RLS forçada e chaves compostas. O teste de isolamento cobre as cinco rotas.
- O valor da nota só sai para quem começou a conferência ou vê custos. Nada da nota vai para o endereço, o console ou o armazenamento do navegador.
- Conferência guardada não é livro: não cria lote, movimento, saldo nem custo. Perda, ajuste, devolução, estorno e validade continuam com o
  controle duplo.
- Nenhuma dependência nova. Nenhum arquivo sensível do web mudou.
- HawkScan: **não executado**, por falta de chave neste computador.

## 6. O que ainda precisa de conferência

1. Uma nota real pequena, depois de ligar em uma unidade, com a caixa na mão.
2. Leitor de código de barras e câmera num aparelho de verdade; teclado de temperatura no iPhone.
3. As vacinas sem apresentação cadastrada na produção: a entrada delas pede o cadastro na hora.
