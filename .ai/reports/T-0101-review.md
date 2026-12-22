# T-0101 — Parecer de revisão

**Tarefa:** leitura do documento em Contas a pagar e as dez telas novas do Financeiro (ADR-0064, contratos 0.85.0 e 0.86.0)
**Branch:** `feature/claude-financeiro-redesenho` · **Data:** 22/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** ✅ pronta para integrar na `develop`. Não publicada. As telas novas estão desligadas (`FINANCE_REDESIGN_UNITS`). A correção da leitura
**vale nas duas versões da tela** e não depende da variável. Três migrações, só de acréscimo. Nada foi gravado em produção.

## 1. Como foi revisada

Dois pareceres independentes, de agentes que não construíram o código e só leram o diff: um da API, dos contratos e do banco; outro das telas. Depois, a
releitura do que mudou e um teste para cada defeito que a pessoa ou o dado sentiria.

## 2. Achados e destino

### API, contratos e banco

| # | Gravidade | Achado | Destino |
|---|---|---|---|
| 1 | Alta | O PDF era aberto na linha de execução da API: um arquivo montado para isso prendia ou derrubava o serviço inteiro | Corrigido: linha à parte, uma leitura de cada vez, 10 s, 192 MB e tetos de páginas, textos e imagens. Seis testes com arquivos hostis. Conferido também no código compilado |
| 2 | Alta | Dividir a conta abria um atalho no controle duplo: quem mudou o valor podia aprovar as parcelas novas | Corrigido: quem lançou ou mudou o valor de qualquer parcela do lançamento não aprova nenhuma. Teste novo |
| 3 | Média | O extrato e o fluxo de caixa mostravam o nome da pessoa ao papel Financeiro, que não lê vendas | Corrigido: "Cliente". Teste por papel |
| 4 | Média | O abatimento de crédito entre duas unidades do mesmo CNPJ mexia no saldo por unidade do fluxo | Corrigido. Teste novo |
| 5 | Média | Ao dividir, a parcela 1 ficava com o código de pagamento do valor inteiro | Corrigido: cada parcela fica com o do boleto dela, ou sem código. Teste novo |
| 6 | Média | Uma conta com vencimento num ano muito distante fazia o fluxo percorrer dia por dia até lá | Corrigido: só os dias com movimento. Teste novo |
| 7 | Baixa | A lista de transferências faz uma consulta por linha, e o extrato de créditos do cliente não tem limite | Anterior a esta entrega. Fica como melhoria |

### Telas

| # | Gravidade | Achado | Destino |
|---|---|---|---|
| 1 | Alta | Enquanto o arquivo subia, o formulário continuava na tela: um segundo clique lançava a conta outra vez | Corrigido: o formulário sai já. Teste no navegador, com o envio segurado |
| 2 | Alta | Um arquivo novo que não pôde ser lido herdava os dados do anterior | Corrigido. Teste no navegador |
| 3 | Alta | O carnê anexado a uma conta usava sempre a parcela 1 | Corrigido: a tela pergunta, ou marca quando só uma pode ser. Testes de unidade e no navegador |
| 4 | Alta | A nota de compra sem vencimento só aceitava a data pelo boleto | Corrigido: "Digitar a data". Testes de unidade e no navegador |
| 5 | Média | A seleção continuava valendo para contas que saíram da lista | Corrigido: só conta o que está à vista. Teste no navegador |
| 6 | Média | O aviso de troca do código não considerava a conta aberta no detalhe | Corrigido, com o achado 3 |
| 7 | Média | "Dinheiro em trânsito" era da unidade, e a lista que abria, de todas | Corrigido no texto: Transferências e Conciliação dizem que juntam todas as unidades |
| 8 | Média | O repasse recebido em parte e ainda não vencido aparecia em "atrasados", mas somava em "ainda vai entrar" | Corrigido: a lista usa a data, como a soma. Teste de unidade |
| 9 | Média | Vindo de uma despesa fixa, os indicadores de vencimento não filtravam | Corrigido. Os atalhos também levam a escolha de unidade |
| 10 | Média | Em Configurações, se outra pessoa salvasse antes, o valor digitado e o aviso sumiam | Corrigido. Teste no navegador |
| 11 | Baixa | A tela anterior mudava em pontos não previstos, com a variável vazia | O resumo da baixa voltou a ser só da tela nova. O resto é intencional e está no ADR-0064, seção 8 |
| 12 | Baixa | A explicação do fluxo somava só as 100 primeiras contas | Corrigido: soma até 500; acima disso, avisa e abre a lista com as mesmas datas |
| 13 | Baixa | O foco do teclado se perdia quando a linha saía da lista | Corrigido: vai para o título da página. Teste no navegador |
| 14 | Baixa | A tarifa nascia na unidade ativa mesmo com a conta de outro CNPJ | Corrigido |
| 15 | Baixa | O erro em juros, multa ou desconto podia ficar dentro da área recolhida | Corrigido: a área abre. Teste no navegador |
| 16 | Baixa | Soltar um arquivo com uma janela aberta trocava a página pelo arquivo | Corrigido. Teste no navegador |

## 3. Critérios de aceite (seção 4 do pedido)

Tudo com dados fictícios. "API de verdade" é o Playwright com a API e o PostgreSQL locais, num banco desta sessão (`e2e/financeiro-real.spec.ts`).

| Cenário | Prova |
|---|---|
| Leitura dos documentos; cancelar não cria nada | 22 arquivos enviados pela tela (tabela abaixo), testes da API e API de verdade |
| Nota de R$ 1.200,00 e o boleto: uma obrigação só; duas parcelas de R$ 600,00 distintas | API e API de verdade |
| Pagar R$ 400,00 deixa R$ 800,00; usar R$ 150,00 de R$ 500,00 deixa R$ 350,00, sem entrada no caixa | API; o pagamento em parte, também na API de verdade |
| Repetir documento, extrato, baixa ou acerto não duplica | API; documento e extrato, também na API de verdade |
| Dez telas em 1440, 1158, 768 e 390 px, com o menu aberto no computador | Navegador, Chrome e Firefox: sem rolagem lateral, nada cortado, R$ e datas inteiros, axe (WCAG 2.2 AA) no claro e no escuro |
| Totais iguais antes e depois; permissões; telas anteriores | Totais lidos pela tela anterior e pela nova no mesmo banco; papéis Administrador, Financeiro, Gerente e Auditor |

### O que a leitura faz com cada arquivo, sem IA e sem OCR (como na produção)

| Arquivo | Antes | Agora |
|---|---|---|
| Boleto em PDF | Vencimento, valor e código | Também fornecedor, número e emissão, e acha a conta que já existe |
| PDF com dois boletos | Só o primeiro | As duas parcelas |
| Conta de energia | Valor e código | Também vencimento, emissão e descrição |
| Fatura de serviço | Nada | Fornecedor, emissão, descrição, vencimento e valor |
| DANFE em PDF | Só o número | Fornecedor, valor, emissão, vencimentos e número |
| Boleto travado para edição | Nada | Igual ao boleto comum |
| Boleto escaneado, inclusive deitado | Nada | Vencimento, valor e código, pelo código de barras |
| Foto do boleto, inclusive acima de 5 MB | Nada, ou recusada | Vencimento, valor e código, pelo código de barras |
| DANFE ou fatura escaneada, foto ilegível | Nada, sem explicação | O motivo, e as opções de trocar o arquivo ou preencher à mão. Precisa do OCR, que está desligado |
| PDF que pede senha, corrompido ou planilha | Nada, sem explicação | O motivo |

## 4. Verificações executadas

Tudo no código final, em 22/12/2026, neste computador:

| Verificação | Resultado |
|---|---|
| Testes da API, em banco próprio | 2.519 passaram, 43 pulados por desenho (211 arquivos) |
| Testes de unidade do web | 4.473 passaram (265 arquivos) |
| Testes dos contratos; OpenAPI regerado | 688 passaram; sem diferença |
| Financeiro novo no navegador (Chrome e Firefox), em desenvolvimento e com o site montado | 72 passaram em cada um |
| Demais telas com a variável vazia, API fictícia | 436 passaram, 150 pulados, 3 falharam e passaram ao repetir (abaixo) |
| Ponta a ponta com API e banco reais, telas novas ligadas | 27 passaram |
| Ponta a ponta com API e banco reais, telas novas desligadas | 103 passaram, 1 pulado |
| Site montado, variável vazia (CSP, sessão, financeiro, conciliação) | 58 passaram |
| Balcão, pacotes, estoque e preços com o Financeiro novo ligado, API fictícia | 69 passaram, 1 falhou e passou ao repetir (abaixo) |
| PDV com o Financeiro novo ligado: API fictícia (Chrome e Firefox) e API real | 22 e 20 passaram |
| Balcão, pacotes, catálogo, estoque e preços com API e banco reais | 24 passaram |
| Totais por tela, antes e depois, no mesmo banco | Iguais no centavo |
| 40 capturas (dez telas, quatro larguras) | Nenhuma rolagem lateral, nada cortado |
| Montagem da API e do web, tipos, lint e formatação | Sem erro |
| Dependências (`pnpm audit`, nível alto) | Nada novo |
| Segredos (gitleaks) | Nada encontrado, em cada commit |

**Depois de trazer a `develop` (`584e5940`, botão do CEP) para a branch (`d26d2aed`)**, o que mudou foi só no web, e foi testado de novo: 4.479 testes de unidade, o
Financeiro novo e o CEP no navegador e, com as variáveis da CI, a tela de Preços com o Financeiro ligado e desligado (20 em cada). Tudo passou. A API é a mesma da tabela.

**O que falhou no caminho, e por quê:**

- As 3 falhas com a variável vazia (`organization-receita`, `stock` e `sessao`, nenhuma do Financeiro) foram duas de tempo esgotado e uma recarga interrompida,
  com a máquina sobrecarregada. Repetidas sozinhas, passaram.
- A falha do balcão (`quick-sale`, 1440 px) foi de contraste, medido no instante em que a página recarregava e os botões ainda estavam desabilitados. A tela de vendas
  não mudou nesta entrega. Repetido vinte vezes, com o Financeiro novo ligado e desligado, passou em todas. É um teste sensível ao tempo, de antes.
- A primeira bateria completa da API foi descartada: o computador dormiu no meio, e 14 testes de áreas diferentes caíram por tempo. A segunda, inteira, é a da tabela.

**Tamanho das telas no computador (1440 px), em altura:** oito ficaram menores (Contas a pagar, de 2.012 para 1.233 px; Fluxo de caixa, de 3.850 para 1.555 px).
Contas e extratos (de 1.319 para 1.731 px) e Configurações (de 1.094 para 1.284 px) ficaram mais longas, porque agora mostram na mesma tela o que antes pedia
abrir outra.

## 5. O que não foi validado

- **Com documentos reais da clínica.** Só arquivos fictícios. Cada banco e cada fornecedor imprime de um jeito: a primeira semana de uso vai mostrar os
  modelos que faltam.
- **Com os dados da produção.** Os totais foram comparados num banco fictício. O roteiro em `docs/financeiro/TELA-NOVA.md` diz o que conferir depois de publicar.
- **Num celular de verdade.** Só no Playwright a 390 px.
- **A CI do GitHub.** O `pnpm push` só a dispara em PR ou na `develop`.
- **O OCR dentro da imagem de produção** (`INSTALL_OCR=true`): foi testado neste computador, não no contêiner.
- **A leitura por IA:** desligada, e depende de chave.
- **HawkScan**, por falta de chave neste computador.

## 6. Para quem integrar

- Ordem: os commits até `e41af074` são só a leitura (migração `20261222120000`) e podem ir antes. **As correções da revisão nela estão em
  `3290d916` e `0f8cd260`**, junto com as das telas. O mais simples é publicar a branch inteira com a variável vazia.
- `src/lib/security/csp.ts` ganhou `frame-src blob:`, para mostrar o PDF ao lado dos campos. É a única mudança em arquivo sensível do web.
- `features/purchases/shared.tsx` devolve o foco ao fechar janelas. Vale para todas as janelas do sistema.
- A migração `20261222170000` troca a função que confere a linha da baixa, com uma exceção estreita para a baixa ligada.
- O job `balcao` da CI passou a 35 minutos de limite, com o Financeiro novo incluído.
- A leitura da DANFE no estoque ainda abre o PDF na linha principal, com os próprios limites. Vale levar para a linha à parte em outra tarefa.
- O atalho do catálogo falha em dois testes quando Balcão, PDV e pacotes estão ligados juntos. A CI não roda essa combinação, e não vem desta entrega.

## 7. Perguntas ao proprietário

No ADR-0064, seção 9, com a opção conservadora já adotada: reconhecimento de texto de fotos, qual unidade liga primeiro, crédito de pessoa pagando outra
venda e o nome da pessoa para o papel Financeiro.
