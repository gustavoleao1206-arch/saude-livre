# T-0104 — Parecer de revisão

**Tarefa:** Empresas e contratos, com importação do contrato em PDF, preço por vigência, aditivo e convênio na venda (ADR-0067, contratos 0.89.0)
**Branch:** `feature/claude-empresas-contratos` · **Data:** 23/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** aprovada tecnicamente, **desligada por padrão**. Integrar, publicar (tem duas migrações: pede backup) e ligar dependem do OK do proprietário.

## 1. O que muda

**Telas.** `/empresas` e `/empresas/contratos` com um cabeçalho só, quatro quadros que filtram a lista, busca e filtros numa linha e cartões no celular. A situação do
contrato (Ativo) fica separada de valer hoje ("Começa em 01/01/2027").
**Importação.** Anexar, conferir com o PDF ao lado e confirmar. Cada campo mostra a página e o trecho de onde saiu. Empresa, contrato, preços e documentos entram numa
gravação só, e o contrato nasce como rascunho.
**Ativação.** Quem lançou ou alterou o rascunho não ativa: precisa de outra pessoa (decisão do proprietário, 23/12/2026; ADR-0067, item 27).
**Contrato.** Várias unidades, tabela de preços por vigência, dose avulsa separada de pacote, aditivo parcial com a aprovação de outra pessoa, documentos e histórico.
**Venda à pessoa.** O campo "Convênio" mostra só o que está aprovado e vale hoje naquela unidade.
**Avisos.** Fim do contrato, reajuste e prazo do aditivo na central, com o responsável e o link da ficha.

Caixa, estoque, contas a receber, notas, agenda, aplicações e RNDS não mudam. Importar não lança nada neles.

**O que vale mesmo com a chave desligada:** ativar um contrato exige outra pessoa, também na tela anterior; o menu passa a dizer "Empresas e contratos"; a central de avisos lembra o fim dos contratos ativos que já existem; e o limite do corpo no
site sobe de 10 MB para 16 MB. Os preços e as vendas ficam iguais.

## 2. Matriz de preservação

| Função que já existia | Com a entrega | Prova | Situação |
|---|---|---|---|
| Cadastrar e editar empresa à mão, com a consulta do CNPJ | as mesmas rotas e o mesmo formulário | `companies.e2e`, `screens.test` | preservada |
| CNPJ que não muda depois do cadastro | igual; a importação vincula, nunca troca | `companies.e2e`, `company-imports.e2e` (2) | preservada |
| Contato de gestão só para quem cuida da rede | igual, também na conferência e no histórico | `companies.e2e`, `test/isolation` | preservada |
| Contrato à mão, com a lista de preços substituída inteira | igual no rascunho; vira a tabela inicial | `companies.e2e`, `empresas-real.spec` | preservada |
| Ativar | as mesmas travas e, por decisão do proprietário, outra pessoa. O contrato já ativo não muda | `companies.e2e`, `screens.test`, `empresas-real.spec` | **mudou de propósito** |
| Encerrar e cancelar | as mesmas travas | `companies.e2e`, `empresas-real.spec` | preservada |
| Venda faturada à empresa, com o preço do contrato | igual, sem pacote | `companies.e2e`, `finance-real.spec` | preservada |
| Retenções do contrato | iguais | `withholdings.e2e`, `apuracao.spec` | preservada |
| Multa e juros da conta já lançada | os do dia do lançamento | `contract-values.test` | preservada |
| Vendas já feitas | nenhuma linha é alterada | `company-agreements.e2e`, `empresas-real.spec` | preservada |
| Leitura do documento em Contas a pagar | a mesma fila, uma página por vez | `document-parser.contract.test`, suíte do Financeiro | preservada |
| Exportação e eliminação da rede | levam as sete tabelas novas | `tenant-export`, `tenant-purge` | preservada |
| Telas anteriores | continuam com a chave desligada | `commerce-4b.spec`, `finance-real.spec` | preservada |

## 3. Os seis cenários do pedido

"API" são `company-imports.e2e` e `company-agreements.e2e`, em `apps/api/test/commerce`, com o PostgreSQL de teste. "API real" é o navegador com a API e o banco locais
(`empresas-real.spec.ts`). "Navegador" é o Playwright com a API fictícia (`empresas.spec.ts`). PDFs gerados pelos próprios testes, com CNPJ inventado.

| Cenário | Resultado | O que foi provado | O que ficou de fora |
|---|---|---|---|
| 1. Empresa nova, contrato digital, tabela em duas folhas | ✅ passou | API e API real: um fluxo cria empresa, contrato e preços; cada campo leva à página e ao trecho; reabrir a ficha mostra o mesmo | Contrato de verdade |
| 2. Empresa que já existe, PDF escaneado, CNPJ da clínica antes, endereço incompleto | ✅ passou | API: vincula à empresa certa, o endereço completo fica e a diferença aparece ao lado | Na suíte, o texto da página escaneada vem de um leitor de teste. O Tesseract de verdade foi conferido à parte (seção 4) |
| 3. 01/01 a 31/12/2027 nas duas unidades, recebimento na matriz, aditivo 30 dias antes | ✅ passou | API: aviso em 01/12/2027, com o responsável, e nenhuma renovação sozinha | — |
| 4. Avulsa a R$ 250,00 e pacote de três doses a R$ 690,00; aditivo só do pacote | ✅ passou | API e API real: o caixa separa as duas; o aditivo muda o pacote, preserva a avulsa e a venda feita | A venda do pacote foi até o rascunho: confirmar pede o termo publicado |
| 5. Reenvio, anexo ausente, item ambíguo, arquivo ilegível, sem permissão | ✅ passou | API e navegador: nada se repete, cada falha diz o motivo, a pessoa retoma de onde parou, e quem não pode não vê nem baixa | — |
| 6. Cadastro à mão, filtros, celular e computador, ativação e preço antes, durante e depois | ✅ passou | API, navegador e API real: em 1440, 768 e 390 px, claro e escuro, teclado e axe (WCAG 2.2 AA) | Aparelhos de verdade |

## 4. Verificações executadas

Tudo em 23/12/2026, com a `develop` a52a3bfe dentro e dados fictícios. `pnpm check --e2e` foi executado por partes, porque a máquina estava dividida com outras sessões. Depois das
suítes inteiras entraram só ajustes de texto e de largura dos filtros: o que eles tocam foi repetido aqui, e a CI roda tudo no código final.

| Verificação | Resultado |
|---|---|
| Formatação, lint e tipos do repositório inteiro | sem erro, com 2 avisos já conhecidos do React Compiler |
| Contratos | 56 arquivos, 731 testes, sem falha |
| Telas (Vitest), suíte inteira | 273 arquivos, 4.632 testes, sem falha |
| API, suíte inteira, com PostgreSQL de teste, na CI | 219 arquivos passaram e 7 pulados; 2.660 testes passaram e 44 pulados; **nenhuma falha** |
| API, suíte inteira nesta máquina, em quatro partes ao mesmo tempo | 2.646 passaram e 15 falharam por excesso de carga (seção 7). Os cinco arquivos, um de cada vez: 73 passaram, nenhuma falha |
| Navegador, API fictícia: `empresas.spec` no Chrome e no Firefox | 16 passaram: 1440, 768 e 390 px, tema escuro, só teclado e axe |
| Navegador, API e banco reais, build de produção: `empresas-real.spec` | 24 passaram |
| PDF escaneado com o Tesseract de verdade (contrato fictício de 3 folhas, em imagem e um pouco torto) | 22 de 23 campos e os 40 preços iguais aos do PDF digital, em 6,5 segundos. A diferença: "Anexo I" lido como "Anexo \|" |
| Telas anteriores, com a chave desligada (job "E2E" da CI) | 528 passaram com a API fictícia e 100 com a API e o banco reais; nenhuma falha |
| `gitleaks` e `pnpm audit` de produção, nível alto | nenhum vazamento; nenhum alerta alto |
| CI do GitHub na branch, antes da mudança da ativação | rodada 51255876102, em `e2548232`: os cinco jobs verdes |

**Depois da decisão de exigir outra pessoa para ativar (mesmo dia):**

| Verificação | Resultado |
|---|---|
| API: empresas, importação e convênio | 35 passaram. Provas novas: quem lançou, quem editou e quem editou antes da migração recebem a recusa; outra pessoa ativa; o banco recusa sozinho; contrato já ativo continua igual |
| API: isolamento, eliminação da rede e os outros testes que usam contrato, em quatro partes | 1.187 passaram. Seis falhas, já resolvidas: quatro por tempo esgotado, com a máquina carregada, uma do apoio de teste e uma do teste novo contra o código anterior. Repetidos: isolamento 10, eliminação 22 e empresas 35, sem falha |
| Telas (Vitest), suíte inteira | 273 arquivos, 4.634 testes, sem falha |
| Navegador, API fictícia: `empresas.spec` (Chrome e Firefox) e `commerce-4b.spec` | 16 e 13 passaram |
| Navegador, API e banco reais, build de produção: `empresas-real.spec` e as telas anteriores até o Financeiro | 24 e 60 passaram; a segunda pessoa ativa com o próprio login |

## 5. Revisões independentes

Três agentes só de leitura releram o diff sem as conclusões de quem construiu: regras e dinheiro, leitura do PDF e telas. Cada achado foi conferido no código antes de corrigir.
**Todos foram corrigidos nesta branch.** Os que mudavam valor ou acesso:

| Achado | Gravidade | Destino e prova |
|---|---|---|
| Um aditivo com data anterior à do último aprovado apagava, sem aviso, o que o mais novo mudou | alta | Recusado, com a explicação, já na conferência. `company-imports.e2e`, `contract-values.test` |
| A unidade retirada por um aditivo continuava vendo e usando o contrato | alta | Sai na data do aditivo. `company-imports.e2e` |
| Reler o PDF podia pôr a correção de um preço em outra linha | alta | A correção acompanha o que a linha diz, não a posição. `contract-import-review.test`, `company-imports.e2e` |
| Trocar a pessoa numa venda com convênio mantinha a conferência feita para outra | alta | Pede nova conferência, na tela e na API. `company-agreements.e2e`, `sale-agreement.test` |
| "250.50" digitado virava R$ 25.050,00; o valor pela metade ficava como o anterior | alta | Aceita os dois formatos; o inválido deixa o preço vazio. `import-review.test` |
| Trocar o item da linha perdia a quantidade lida, e uma dose virava pacote | alta | A quantidade fica, e a tela pergunta se o preço é de uma dose ou do pacote. `import-review.test` |
| Quem lê uma unidade via o preço combinado para a outra | média | Escondido. `company-agreements.e2e` |
| O aditivo aprovado depois mudava a multa de uma conta já lançada | média | Vale o do dia do lançamento. `contract-values.test` |
| Uma releitura que falhava apagava a leitura boa | média | Fica a melhor das duas, com o motivo. `company-imports.e2e` |
| O arquivo descartado continuava ocupando a fila | média | A leitura para na página em que está. `company-imports.e2e` |
| CPF e RG apareciam nos trechos guardados | média | Mascarados antes de gravar. `contract-reading.test` |
| Marcar avisos como vistos falhava quando havia um de contrato no meio | média | O banco aceita a chave nova. `company-agreements.e2e` |
| O teste de isolamento usava números inventados, que davam 404 em qualquer caso | média | Usa registros reais da outra rede. `test/isolation` |
| Leitura: coluna por unidade, dois preços na linha, "de X para Y", prazo que não bate com as datas | média | Cada caso com o seu teste. `contract-reading.test` (35 casos) |

**Ficou como está, por decisão:** o reconhecimento de imagem divide a fila com Contas a pagar, uma página por vez; e quem só anexou o PDF pode aprovar o aditivo que outra pessoa
conferiu e confirmou, porque são sempre duas pessoas.

## 6. Segurança e LGPD

- **Rede e unidade:** vêm da sessão. As sete tabelas têm `tenant_id`, RLS e entram na matriz de isolamento, na exportação e na eliminação. O documento fica fora do papel
  de leitura do banco (`sl_readonly`).
- **Documento original:** só `companies.manage` abre, com registro na auditoria. O nome do arquivo vai em cabeçalho, nunca no endereço. O roteiro com API real confere que nome, CNPJ e número
  do contrato nunca aparecem num endereço.
- **Log e auditoria:** só metadados. O erro da leitura é gravado sem o conteúdo do arquivo. CPF não é extraído, e aparece mascarado nos trechos.
- **Texto do PDF é dado:** não há IA nem serviço externo. O arquivo é aberto numa linha de execução à parte, com limite de tamanho, páginas, memória e tempo.
- **`next.config.ts` (arquivo sensível):** `proxyClientMaxBodySize` passou de 10 MB para 16 MB. Antes, o Next cortava o arquivo sem avisar. Continua quem recusa a API, em 15 MB, e só depois da
  sessão. O custo é até 6 MB a mais de memória por envio simultâneo. O CSP não mudou. Teste em `tests/infra/upload-limit.test.ts`.
- **Dependência nova:** `pdfjs-dist` 6.5.438 (Mozilla, Apache-2.0, de 01/11/2026), só no navegador e servida pelo próprio site. Nenhum programa nativo entra.

## 7. Falhas no caminho, e a causa

- **15 falhas na suíte da API em quatro partes.** 14 foram tempo esgotado, com a carga da máquina acima de 80 (três sessões testando ao mesmo tempo); a outra, no isolamento, veio logo depois delas. Sozinhos, os
  cinco arquivos passaram inteiros.
- **"Endereço de rede indisponível" no isolamento.** Cinco partes ao mesmo tempo esgotaram as portas da máquina. Uma parte por vez passa.
- **Prova do isolamento que criava o aditivo no meio.** O teste confere que nada mudou na rede vítima, e a própria prova mudava. O aditivo agora nasce no preparo.
- **Dois testes de tela com seletor ambíguo.** "Aditivo aprovado" aparecia no aviso e no histórico; e, no campo de data, o Tab passa por dia, mês e ano. Corrigidos.
- **OpenAPI fora de dia na primeira CI.** Depois da junção, foi regenerado antes de recompilar os contratos, e um campo novo da `develop` (`approvalNeedsOther`) ficou de fora. A CI pegou;
  refeito na ordem certa: primeiro `pnpm --filter @sl/contracts build`, depois `pnpm contracts:openapi`.
- **Rascunho alterado antes da migração.** Na releitura do diff: quem tinha alterado sairia da conta quando outra pessoa alterasse depois. Agora o autor da alteração anterior também entra na
  lista, com teste.
- **Apoio de teste que escolhia a pessoa da outra rede.** O isolamento usa duas redes; o banco recusou, como deve. Corrigido no apoio.
- **Filtros de Contratos em duas linhas a 1440 px.** Visto na captura. Agora cabem numa linha, com teste.

## 8. Limitações reais

- A leitura é por regras. Contrato com redação muito diferente traz menos campos, e o que faltar aparece como "Não localizado".
- PDF escaneado só é lido com o Tesseract ligado na produção. Sem ele, a pessoa completa à mão. Assinatura, carimbo e letra de mão não são lidos.
- Nenhum contrato de verdade foi usado. A primeira importação real pede conferência campo a campo.
- Rede com só duas pessoas que cuidam das empresas: quem confere pede a correção a quem lançou, porque quem altera também não ativa. A central de avisos não lembra que há
  contrato esperando a outra pessoa.
- A venda faturada à empresa continua sem pacote. O PDF de importação descartada fica guardado, fora das telas.
- **Voltar a versão inteira do sistema:** a versão antiga não lê a tabela por vigência. Contrato importado ficaria sem preço nela (veja `docs/empresas-contratos/ATIVACAO.md`).

## 9. Decisões que são do proprietário

**Já decidida em 23/12/2026:** ativar o contrato exige outra pessoa ("Exigir aprovação"). Feita nesta branch. Antes de publicar, conferir se há duas pessoas ativas com o papel
Administrador da rede ou Financeiro.

| Pergunta | Hoje | Recomendação |
|---|---|---|
| Quando o contrato manda receber na matriz, a conta e a nota da venda feita na filial saem por qual CNPJ? | Pelo CNPJ da unidade que vendeu; o contrato só guarda a informação | Perguntar ao contador antes de mudar |
| Vender pacote faturado à empresa? | Não vende | Só se algum contrato pedir |
| Ligar a leitura de PDF escaneado na produção? | Desligada | Sim: não tem custo por documento e nada sai do servidor |
| Usar IA paga para ler contratos? | Não usa | Não por enquanto. Ver primeiro quanto a leitura por regras acerta |
| Renovação automática escrita no contrato | Vira aviso; uma pessoa decide | Manter |
| Apagar o PDF de importação descartada? | Fica guardado | Definir um prazo, por exemplo 90 dias |
