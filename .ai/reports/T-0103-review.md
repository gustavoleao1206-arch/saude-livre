# T-0103 — Parecer de revisão

**Tarefa:** Envio ao DATASUS (RNDS): transmissor oficial por unidade, conferência antes de repetir e tela nova (ADR-0066, contratos 0.88.0)
**Branch:** `feature/claude-envio-datasus` · **Data:** 23/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** aprovada tecnicamente, **desligada por padrão**: a tela e o envio têm chaves separadas. Integrar, publicar (tem migração: pede backup), ligar a
tela e ligar o envio dependem do OK do proprietário.

**Nada foi transmitido à RNDS, nem à homologação.** Todo teste usa dados fictícios e uma RNDS de mentira, que roda no próprio computador. Isso não vale como
homologação.

## 1. O que muda

**Envio.** O módulo já criava a pendência junto com a aplicação. Agora ele sabe falar com a RNDS oficial (certificado A1, token, documento FHIR 1.0.0), por
unidade, com credencial e CNES próprios. O resultado incerto é consultado antes de qualquer repetição, e a correção de um cadastro devolve a dose à fila sozinha.
**Decisões de pessoa.** Retificar, excluir da RNDS, dizer que a dose já foi registrada por outra via e liberar uma dose anterior ao início pedem permissão, motivo
e confirmação. O estorno deixou de pedir a exclusão remota sozinho.
**Tela.** Quatro indicadores que filtram a lista, uma ação por linha, painel lateral com o que aconteceu e o botão que abre o campo certo, e a configuração por
unidade com "Testar conexão".

Venda, pacote, estoque, caixa, nota e agenda não mudam. **Única mudança visível com a chave da tela desligada:** o menu e a aba do navegador passam a dizer
"Envio ao DATASUS"; a tela anterior mantém o próprio título.

## 2. Matriz de preservação

| Função que já existia | Agora | Prova | Situação |
|---|---|---|---|
| Aplicação e pendência de envio na mesma transação | igual | `applications.e2e`, `rnds-scenarios` 01 e 02 | preservada |
| `GET /official-records`, `…/retry` e `…/official-record/*` | continuam, com a mesma resposta e campos novos opcionais | `applications.e2e`, OpenAPI sem rota nem esquema removido | preservada |
| Painel anterior, com "Reprocessar selecionados" | abre com a variável vazia, com os mesmos dados | `tests/applications/official-records.test` e `applications-real.spec`, com a chave desligada | preservada |
| Situação do registro na aplicação e no histórico do paciente | igual, com a explicação do que falta decidir | `applications.e2e`, `tests/applications` | preservada |
| Retorno à tela de origem depois da correção | a lista reabre com os filtros e a dose | `envio-datasus.spec` | ampliada |
| Pacote, estoque, cobrança e nota numa tentativa de envio | não são tocados pela fila | `rnds-scenarios` 01 e 06c conferem os totais antes e depois | preservada |
| Linhas antigas da fila | nenhuma alterada nem reenviada | seção 6 e `rnds-scenarios` 10 | preservada |

## 3. Os dez cenários do pedido

"API" é `apps/api/test/applications/rnds-scenarios.e2e.test.ts`, com o PostgreSQL de teste e a RNDS de mentira. "Protocolo" é `rnds-fhir.e2e.test.ts`, que passa pelo
transmissor de verdade contra um servidor local com certificado de teste. "Navegador" é o Playwright com a API fictícia (`envio-datasus.spec.ts`), no Chrome e no
Firefox. "API real" é o navegador com a API e o banco locais (`envio-datasus-real.spec.ts`).

| Cenário | Resultado | O que foi provado |
|---|---|---|
| 01. Pacote vendido sem aplicação; uma aplicação do pacote | ✅ passou | API: zero envios na venda e um registro na aplicação. API real: o mesmo, pela tela |
| 02. Duas vacinas no mesmo atendimento | ✅ passou | API: um registro para cada, com a própria vacina, o próprio lote e o próprio identificador |
| 03. Criança com responsável financeiro | ✅ passou | API: o documento leva o CPF ou o CNS da criança, nunca o de quem paga |
| 04. Vendida numa unidade, aplicada em outra | ✅ passou | API: vale o CNES e a credencial de quem aplicou |
| 05. Lote ausente ou código inválido | ✅ passou | API: a pendência aponta o cadastro certo e a fila retoma sozinha. Navegador: o campo do CNES, do código do catálogo e do CPF já vem em foco |
| 06. Queda depois do aceite, duplo clique, reinício | ✅ passou | API: a consulta vincula o registro; duas filas ao mesmo tempo não pegam a mesma dose; a consulta usa o que foi enviado, mesmo que a credencial e o cadastro mudem. Navegador: um clique duplo faz um pedido |
| 07. Token expirado, certificado vencido, recusa, indisponibilidade | ✅ passou | API e protocolo: quatro situações, quatro ações. O token renova sozinho; o certificado vencido nem chama a RNDS |
| 08. Dose já enviada por outra via; retificação | ✅ passou | API: a dose anterior ao início fica protegida; a retificação guarda todas as versões; a exclusão espera uma pessoa; estornada e aplicada de novo, a dose não vai duas vezes |
| 09. Outra unidade; homologação e produção | ✅ passou | API: 404 fora do alcance, em toda rota nova; cada ambiente só vê a própria fila. Mais a matriz de isolamento entre redes |
| 10. Migração e totais | ✅ passou | API: os totais batem com a base. Ensaio da migração (seção 6): nenhuma linha mudou |

## 4. Verificações executadas

Tudo em 23/12/2026, na worktree, com a `develop` (`a52a3bfe`) dentro. `pnpm check` foi executado por partes. As linhas marcadas com * são do código anterior à última
correção (`82ba30d8`), que só mexeu na fila, na lista e na conversa do envio; a CI repete no código final tudo o que é
automático, menos o ensaio da migração, que não mudou.

| Verificação | Resultado |
|---|---|
| Formatação, tipos e lint do repositório inteiro | sem erro, com 2 avisos já conhecidos do React Compiler |
| Contratos | 55 arquivos, 710 testes, sem falha. OpenAPI regenerado sem diferença |
| API, suíte inteira, com PostgreSQL de teste | 213 arquivos passaram e 7 pulados; 2.605 testes passaram e 43 pulados. Quatro deles falharam na bateria, com três sessões testando neste computador, e passaram ao repetir os dois arquivos sozinhos (explicação abaixo) |
| Telas (Vitest) | 269 arquivos, 4.605 testes, sem falha |
| Navegador, build de produção, tela **ligada** (Chrome e Firefox) | 34 passaram (17 em cada) |
| Navegador, build de produção, tela **desligada**: a lista inteira do Chrome * | 404 passaram; 178 pulados pelas próprias condições (a chave de cada tela); nenhuma falha |
| API e banco reais (`pnpm test:e2e:fullstack`) | tela ligada, `fullstack-datasus`: 20 passaram. Tela e envio desligados, em modo de produção, até `fullstack-applications`: 67 passaram * |
| Migração: ensaio e volta de versão * | 196 tabelas e 798 linhas iguais antes e depois; código anterior no banco migrado: 24 de 25 (seção 6) |
| `gitleaks` em cada commit | nenhum vazamento |
| `pnpm audit` de produção, nível alto | sem alerta novo; os 3 já dispensados na `develop` continuam dispensados |

Na tela nova: 1440, 1158, 1024, 768, 390 e 320 px, claro e escuro, axe (WCAG 2.2 AA), só pelo teclado, sem rolagem lateral. As capturas, com dados fictícios, estão em
`docs/envio-datasus/capturas/`.

**Falhas que apareceram no caminho, e a causa de cada uma**

- *`commerce.spec.ts`, "fechamento forçado cego".* Defeito desta branch, só nos dados fictícios: eles supunham que quem abre a sessão tem todas as unidades. Corrigido
  em `mocks/official-records/data.ts`. Só apareceu quando esse arquivo entrou na bateria; por isso a lista do Chrome foi rodada inteira.
- *Lista em 768 px, só na CI.* No Linux a letra ocupa um pouco mais, e a lista passava da tela. A medição de 320 a 1440 px, de 8 em 8, achou o mesmo em 1024 px
  em qualquer máquina: a data nunca quebrava. Agora quebra, e a largura de 1024 px entrou no teste.
- *`stock.spec.ts`, "Aplicador corrige leitura fora da faixa", no escuro a 375 px.* Falhou uma vez na primeira bateria e passou nas duas seguintes. É de uma tela que
  esta branch não tocou, e a causa não foi investigada.
- *Testes da API por tempo esgotado, com o computador ocupado.* Cinco na primeira bateria e quatro na última; todos passaram ao repetir. Um dos quatro não era de tempo:
  a contenção de `isolation.e2e` acusou três diferenças. A explicação mais provável é o teste anterior do arquivo, que estourou o limite e continuou mexendo nos mesmos dados. Sozinho, o arquivo
  passa inteiro (10 de 10), e o teste que estourou leva 51 s dos 180 s que tem.
- *Abrir a correção no catálogo.* A ficha e a janela do código, montadas juntas, escondiam uma à outra do leitor de tela. A janela agora abre depois da ficha.

## 5. Revisões independentes

Dois agentes só de leitura, um para a API e outro para as telas, releram o diff sem as conclusões de quem construiu. Cada achado foi conferido no código e nas
fontes oficiais antes de corrigir. Todos foram corrigidos nesta branch, menos o 13 das telas, que ficou documentado.

**API e fila** (provas em `rnds-scenarios` e `rnds-fhir`)

| Achado | Gravidade | Destino e prova |
|---|---|---|
| 1. Trocar o identificador do solicitante com um envio incerto podia duplicar a dose | alta | O identificador do envio fica na linha antes de sair. 06d |
| 2. Tempo esgotado tratado como "com certeza não gravou" | alta | Só o 429 dá essa certeza; o resto consulta antes. `rnds-fhir`, 06b |
| 3. A versão guardada podia ser a do cadastro já corrigido | média | O conteúdo é selado antes de sair. 06d |
| 4. Acesso recusado no serviço de registros prendia a fila na mesma dose | média | A unidade para e avisa. 07c |
| 5. Erro 500 sem código repetia sem limite | média | Entra na conta de tentativas. `rnds-fhir` |
| 6. Dose estornada encerrada com uma ausência só | média | Também pede duas. 08e |
| 7. Uma exclusão podia nunca terminar | média | 410 ou desaparecimento em duas consultas encerram. 08d |
| 8. Exclusão ou retificação recusada sem saída | média | "Manter como está". 08d e 08e |
| 9. Linhas paradas pareciam em andamento | média | Situação própria, e a correção retoma também a exclusão. 05, 08d |
| 10. A auditoria escondia ligar e desligar | baixa | Os dois valores aparecem. `rnds-fhir`, configuração |
| 11. O `Retry-After` valia só para a dose | baixa | Vale para a unidade. `rnds-fhir` |
| 12. Pausar não segurava o lote em andamento | baixa | Confere antes de cada dose. 06f |
| 13. Religar com o início antigo envia as doses da pausa | baixa | É o esperado: a fila guarda. A tela diz isso, e o roteiro explica o cuidado |
| 14. Testes que provavam menos do que o nome | baixa | Reescritos: duas filas de verdade, produção e homologação, estorno no incerto. 06e, 07c, 09, 08e |

**Telas** (provas em `tests/official-records` e `envio-datasus.spec`)

| Achado | Gravidade | Destino |
|---|---|---|
| 1. A unidade pausada não voltava com o início original | alta | Volta; o mínimo só vale para início novo |
| 2. "Salvar" podia pausar a unidade sem avisar | alta | Avisa antes, o botão diz "Salvar e pausar", e sem mudança não salva |
| 3. "Recarregar" depois de um conflito mantinha o valor antigo | média | O formulário recomeça com o que está gravado |
| 4. Prazo e situação juntos davam número diferente da lista | média | Um filtro por vez entre eles |
| 5. "Sem valor oficial" em confirmação de verdade, com o envio desligado | média | Só em homologação e simulação |
| 6. A correção não chegava ao campo | média | CNES, código do catálogo e CPF em foco, também na ficha anterior |
| 7. "Configuração" perdia os filtros | média | Guarda e devolve |
| 8. A confirmação continuava marcada ao trocar para "Excluir" | média | Desmarca a cada troca |
| 9. O reprocessamento em lote tinha sumido | média | "Tentar todas de novo", com rota própria |
| 10. Clique em outra linha era ignorado | baixa | A trava é por dose |
| 11. "Mostrar mais" durante a atualização encolhia a lista | baixa | Mantém o tamanho |
| 12. Nome acessível do botão de atualizar | baixa | Leva a hora da última leitura |
| 13. O nome do menu muda com a chave desligada | baixa | Documentado (seção 1) |

**Depois das duas revisões**, ao comparar esta branch com a da Central de Vacinação (T-0105):

| Achado | Gravidade | Destino e prova |
|---|---|---|
| Dose confirmada, estornada e aplicada de novo: o registro novo saía com o anterior ainda na RNDS, e a pessoa ficava com a dose em dobro | alta | O novo espera o anterior sair, ou a decisão de uma pessoa. Vale também quando o anterior é de antes do início do envio. O teste falhou antes da correção (dois envios) e passa depois. 08f, 08g e `tests/official-records` |

**Conferido e certo pelas duas:** rede sempre da sessão; RLS nas tabelas novas; outra unidade ou rede recebe 404; token só na memória; CPF e CNS mascarados; busca fora
da URL; volta por lista fechada, sem redirecionamento aberto; a fila só mexe nas tabelas do envio e na auditoria.

**Segurança e LGPD.** Nenhum dado pessoal em URL, log ou armazenamento do navegador. O documento enviado fica selado com a chave do servidor. O HawkScan não foi
executado: não há chave configurada.

## 6. Migração e ensaio de volta

`20261222230000_m08_envio_datasus`: colunas novas em `rnds_outbox` e três tabelas (`rnds_events`, `rnds_versions`, `rnds_unit_settings`), com RLS. Só acréscimo, com
`lock_timeout`.

- **Ensaio.** Um banco no estado da `develop`, com dados fictícios em 194 das 196 tabelas, mais as três situações antigas da fila (confirmada, com estorno pendente e
  com erro). Depois da migração, o resumo de cada linha das colunas antigas é igual nas 196 tabelas (798 linhas), e as três tabelas novas nascem vazias: nada é
  retransmitido.

- **Volta de versão.** O código da `develop`, rodando no banco já migrado, passa nos testes de aplicação e de pacote, menos um: o estorno de dose confirmada pede a
  exclusão remota sozinho, e o banco agora recusa. É a trava desejada. Por isso, voltar a versão pede `RNDS_PROVIDER=disabled` (`ATIVACAO.md`, seção 5).

## 7. Junção com a Central de Vacinação (T-0105)

O escopo dela é o resto de `modules/applications` e de `features/applications`. Esta branch mexeu ali só no que o envio exige:

- `applications.service.ts`: os trechos da fila (registro, estorno, contexto e a situação do envio na resposta) e, fora deles, o campo `ria` das opções da
  aplicação (o que a tela já pode preencher e a pergunta que só a BCG tem).
- `flow.tsx`: oito linhas, para usar os campos do contexto que agora vivem em `ria-context.tsx`.
- `contracts/applications.ts`: campos opcionais do envio e `leprosyContact`.

**A correção de registro da Central** estorna a dose e cria outra aplicação, com outro registro na fila. Com a trava da seção 5, uma dose já aceita não fica em dobro: o
registro corrigido espera a decisão sobre o anterior. O caminho oficial para lote, data ou dose errados é a **substituição** (`relatesTo`), não a exclusão, que a
NT 9/2021 só admite para pessoa errada ou duplicidade. Ligar a correção da Central à substituição (`replace`) fica para depois da junção, porque depende do
`rectifies_id`, que só existe lá.

## 8. Arquivos

- **Contratos:** `official-records-workspace.ts`, `rnds-private-doses.ts`, `rnds-terminology.ts`, `applications.ts`, `official-records.ts`, `audit.ts`, `problems.ts`.
- **API:** `src/modules/official-records/**` (montagem do documento, transmissor, canal, fila, tela e configuração), `modules/applications`,
  `core/config/env.ts`, `core/audit/masking.ts`, a migração, a exportação e a eliminação da rede (`scripts/platform`) e o leitor do pacote oficial
  (`scripts/rnds-official-package.ts`).
- **Web:** `src/features/official-records/**`, as páginas de `aplicacoes/envios`, o menu, `mocks/official-records/**` e os pontos de chegada da correção (unidade, catálogo,
  usuários e paciente). `finance/workspace/use-list.ts`, que a lista reaproveita, mantém o tamanho da lista ao atualizar.
- **Infra e CI:** `OFFICIAL_RECORDS_REDESIGN_UNITS` em `supervise.sh` e no job `telas-novas`.
- **Documentação:** `docs/envio-datasus/**`, ADR-0066, `DEVELOPMENT_STATUS.md` e `ROADMAP.md`.

## 9. O que não foi validado

- **Homologação na RNDS.** Depende da credencial de cada unidade e do certificado, que só o proprietário pode usar. O roteiro está em `ROTEIRO-INTEGRADOR.md`.
- **Validador oficial em Java.** Precisa de um programa que não está nesta máquina. O documento foi conferido por um recorte dos perfis 1.0.0.
- O tempo de indexação da RNDS, a resposta exata de uma consulta depois da exclusão e o CPF do profissional: perguntas ao DATASUS.
- Aparelhos de verdade e leitores de tela reais: só o navegador em cada largura e o axe.
- Dados reais das duas unidades: nenhum foi lido.

## 10. Decisões do proprietário e do responsável técnico

Todas em `docs/envio-datasus/PENDENCIAS.md`, com a recomendação de cada uma. As que travam o começo: quem desliga o envio do sistema anterior e quando, qual unidade
começa, e o código da dose anual de influenza.
