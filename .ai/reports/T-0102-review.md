# T-0102 — Parecer de revisão

**Tarefa:** cadastro de pacientes, responsáveis e o Termo do Pacote preenchido pela contratação (ADR-0065, contratos 0.87.0)
**Branch:** `feature/claude-cadastro-e-termo` · **Data:** 22/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** aprovada tecnicamente, **desligada por padrão**. Integrar, publicar (tem migração: pede backup) e ligar dependem do OK do proprietário.

## 1. O que muda

**Ficha.** Uma tela só, com o resumo ao lado. "Vincular responsável" fica logo depois da identificação e começa pela busca. Nenhum papel vem marcado e
nenhum é desmarcado sozinho. "Salvar e voltar" leva ao orçamento, à venda ou ao termo de onde a pessoa veio.
**Contratação.** Cada pacote vendido guarda quem contrata, quem representa e quem assume a dívida. O cadastro só sugere; pagar não vira dívida.
**Termo.** Sai preenchido por uma montagem só, no servidor, com as pendências exatas. O CPF completo só sai em papel.

Preços, descontos, recebimento, estoque, agenda, aplicações, notas, RNDS e a consulta do CPF e do CEP não mudam.
**Única mudança visível com a chave desligada:** no celular, a barra do total da venda volta 0,3 segundo depois de sair do campo (seção 4).

## 2. Matriz de preservação

| Função que já existia | Com a tela nova | Prova | Situação |
|---|---|---|---|
| Cadastrar e editar paciente, responsável e pagador | a mesma rota abre a ficha nova; `POST`/`PATCH /patients` sem mudança | `redesign.test`, `cadastro-termo*.spec` | preservada |
| Consulta do CPF (ADR-0046 a 0048), com o simulador | o mesmo componente, ao lado do CPF | `cpf-lookup.test`, `cpf-lookup.spec`, `redesign.test` (consulta fora do ar) | preservada |
| Busca do CEP e o botão "Buscar endereço" | o mesmo componente, no paciente e no responsável | `cep-lookup.spec`, com a ficha ligada e desligada | preservada |
| Verificação de duplicidade | a mesma, também no responsável novo | `redesign.test`, `screens.test` | preservada |
| Vínculos gravados, papéis e encerramento com motivo | as mesmas rotas; uma linha por pessoa | `redesign.test` | preservada |
| Elegibilidade do responsável legal (`legalFor`) | a mesma regra, com a causa explicada | contratos e `redesign.test` | preservada |
| Mãe já cadastrada como responsável (ADR-0040) | "Procurar a mãe da ficha" no painel | `redesign.test`, `mother-suggestion.test` | preservada |
| O cadastro autoriza a comunicação (ADR-0043) | igual; nenhum consentimento novo | `patients-consents.spec` | preservada |
| Cadastro pela agenda (T-0080) | continua com o formulário anterior embutido | `appointments.spec`, com a chave ligada e desligada | preservada |
| Orçamento, Venda rápida, PDV e formulário anterior | iguais, com a contratação dentro do pacote | `quick-sale.spec`, `pdv.spec`, `vendas-balcao.spec`, `commerce.spec` | preservada |
| Telas antigas que não enviam as escolhas | o servidor mantém as gravadas | `package-terms.e2e`, `contracting.test` | preservada |
| Pacotes e o texto do termo em `/pacotes` e `/pacotes/termo` | iguais, com o modelo oficial e os dados da unidade | `packages*.spec` | preservada |
| Impressão do termo atual | a mesma página; o texto com `{{…}}` abre a tela nova | `contracting-screens.test` | preservada |
| Adiantamento de clientes e nota do pacote (ADR-0055) | não foram tocados | suíte da API | preservada |

## 3. Os oito testes da especificação

"API" é `apps/api/test/packages/package-terms.e2e.test.ts` com o PostgreSQL de teste. "API real" é o navegador com a API e o banco locais
(`cadastro-termo-real.spec.ts`). "Navegador" é o Playwright com a API fictícia (`cadastro-termo.spec.ts`), no Chrome e no Firefox. "Telas" é o Vitest
(`redesign.test.tsx`, `contracting.test.ts` e `contracting-screens.test.tsx`). Tudo com dados fictícios. **Nenhum convite saiu:** o envio é o
simulador, que não fala com ninguém.

| Teste | Resultado | O que foi provado | O que ficou de fora |
|---|---|---|---|
| 1. Adulto beneficiário, contratante e pagador | ✅ passou | API: uma identificação, um CPF e um convite; o termo não repete a pessoa. Telas: "o próprio paciente" num clique | — |
| 2. Criança, a mesma pessoa nos dois papéis | ✅ passou | API, telas, navegador e API real: um clique preenche contratante e representante; um cadastro só, mesmo com clique duplo, e uma assinatura | — |
| 3. O avô só paga, ou assume a dívida | ✅ passou | API, telas e navegador: pagando, não aparece como devedor nem é convidado; assumindo, entra o nome, o CPF e a marca dele, e sai um convite para ele | — |
| 4. Dois representantes, um vínculo encerrado e dois homônimos | ✅ passou | API e telas: a tela pergunta e nada vem marcado; o encerrado não é oferecido e é recusado; os homônimos se distinguem por nascimento e CPF mascarado | — |
| 5. Irmãos com responsáveis diferentes, Serraria e Ponta Verde | ✅ passou | API: dados, totais, CNPJ e convites separados; a sessão de uma unidade não lê a venda da outra. Mais a matriz de isolamento entre redes, com as oito rotas novas | Os CNPJs e cadastros reais das duas clínicas |
| 6. Ficha antiga, sem CPF, consulta fora do ar, sem contato, clique duplo | ✅ passou | API: cada falta vira uma pendência exata e não impede a venda. Telas: a ficha antiga abre e aceita só o que foi corrigido; a consulta fora do ar não apaga nada; a repetição leva a mesma chave. Navegador e API real: clique duplo em "Salvar" cria um cadastro | A Assertiva de verdade: só o simulador |
| 7. Corrigir pela venda, mudar contato depois do envio, reimprimir | ✅ passou | API, telas, navegador e API real: a volta traz a prévia nova com a mesma venda; a mudança posterior aparece; o assinado reimprime igual, com o mesmo SHA-256 | A assinatura por um provedor: não há contrato. O "assinado" é do simulador |
| 8. Computador, tablet e celular | ✅ passou | Navegador em 1440 × 906, 1366 × 768, 768 × 1024 e 390 × 844: "Vincular responsável" e "Salvar" à vista, sem rolagem lateral, claro e escuro, axe (WCAG 2.2 AA); uma ficha completa chega à prévia sem redigitar | Aparelhos de verdade: o teclado do celular foi simulado pela área visível da tela |

## 4. Verificações executadas

Tudo em 22/12/2026, na worktree, com dados fictícios. `pnpm check` foi executado por partes.

| Verificação | Resultado |
|---|---|
| Contratos | 53 arquivos, 699 testes, sem falha. OpenAPI regenerado sem diferença |
| API, suíte inteira, com PostgreSQL de teste | 206 arquivos passaram e 7 pulados; 2.493 testes passaram e 43 pulados; nenhuma falha |
| API, pacientes e pacotes, de novo no código final | 16 arquivos, 103 testes, sem falha |
| Telas (Vitest), código final | 264 arquivos, 4.498 testes, sem falha |
| Tipos e lint do repositório inteiro | sem erro, com 2 avisos já conhecidos do React Compiler |
| Navegador, build de produção, API fictícia, **ligada**: ficha e termo, e PDV (Chrome e Firefox) | 44 passaram |
| Navegador, **ligada**: a lista do balcão da CI (Chrome) | 71 passaram |
| Navegador, **desligada**: a lista do balcão da CI (Chrome) | 71 passaram |
| Navegador, **desligada**: PDV (Chrome e Firefox) | 22 passaram |
| Navegador, **desligada**: a lista inteira (Chrome e Firefox), antes da correção da barra | 522 passaram, 84 pulados |
| API e banco reais, **ligada**: ficha, contratação e termo | 20 passaram |
| API e banco reais, **ligada**: balcão e pacotes; PDV | 21 e 20 passaram |
| API e banco reais, **desligada**: balcão, pacotes, catálogo, estoque e preços; PDV; pacientes e comercial | 24, 20 e 50 passaram |
| `gitleaks` no histórico da branch | nenhum vazamento |
| `pnpm audit` de produção, nível alto | **1 alerta alto novo**, que apareceu hoje entre duas execuções (veja abaixo). Barra a CI de qualquer branch |

**Falhas que apareceram no caminho, e a causa de cada uma**

- *Barra do total no celular (defeito de verdade, anterior a esta branch).* Ao tocar perto do fim da tela da venda com o cursor num campo, a barra
  reaparecia embaixo do dedo e o toque se perdia: 11 de 120 repetições. Corrigido em `quick-sale-summary.tsx`: a barra volta 0,3 segundo depois.
  **Vale com a chave ligada ou desligada.** O teste novo em `quick-sale.spec.ts` falha sem a correção e passa com ela.
- *T05 do PDV, "sem caixa cadastrado".* Falhava de vez em quando também com a chave desligada (1 em 20). Era o teste, e a `develop` já trouxe a
  correção (`7e8d5fcb`), incorporada aqui.
- *Contraste em `quick-sale.spec.ts` a 390 px.* Falha de vez em quando, com a barra nova e com a antiga (3 em 55 com a antiga; 3 em 58 com a nova). O
  provável é o teste medir a cor no meio da transição dos botões; a causa não foi confirmada. **Não foi corrigido.**
- *`fluxo-real.spec.ts`, troca de unidade e troca de senha.* Falhou duas vezes com a máquina ocupada e passou sozinho. A sessão troca de token, e um
  pedido ainda em andamento com o token antigo leva ao login. É anterior a esta branch e pode acontecer com quem usa. **Não foi corrigido**: fica
  como tarefa separada.
- *Auditoria de dependências: `es-toolkit` 1.52.0 (GHSA-mc5p-3gj7-h877, alta).* Chega pelo `@nestjs/swagger` e pelo `recharts`, já na `develop`. Esta
  branch não mudou dependência nenhuma. A falha é na função `template`, e uma busca no código dos dois pacotes não achou uso dela. A correção (1.53.1
  ou mais nova; a 1.53.2 é de 06/11 e já passa da idade mínima) é um `override` no `pnpm-workspace.yaml`: fica como tarefa separada, **antes da
  integração**, porque a CI para nesse passo.
- *Combinações erradas de quem testou:* tudo ligado ao mesmo tempo, todos os projetos numa execução só e a leitura por IA simulada num teste que a
  espera desligada. Refeitas como a CI faz.
- *Regra quebrada uma vez:* às 14h13, um arquivo de teste da API rodou por 21 segundos junto com a suíte da sessão do Financeiro. Os bancos são
  separados. Depois disso, um script passou a esperar a vez.

## 5. Revisões independentes

Dois agentes só de leitura, um para a API e outro para as telas, releram o diff sem as conclusões de quem construiu. Cada achado foi conferido no
código antes de corrigir. Todos foram corrigidos nesta branch.

**API e contratos**

| Achado | Gravidade | Destino e prova |
|---|---|---|
| 1. O termo impresso dava o CPF completo sem limite e sem auditoria por pessoa | alta | Mesma cota do "Mostrar completo" e uma linha de auditoria por pessoa. `package-terms.e2e` (papel Caixa) |
| 2. As oito rotas novas estavam fora da matriz de isolamento entre redes | alta | Uma entrada por rota. `test/isolation` |
| 3. Cancelar parte das doses fazia o termo não fechar com o que foi vendido | média | O termo mostra o contratado e avisa do cancelamento. `package-terms.e2e`, contratos |
| 4. Um orçamento aberto em outra aba apagava as escolhas novas | média | A escolha sobe a versão do rascunho, e a aba antiga recebe conflito. API e `contracting.test` |
| 5. Escolhas feitas pelo rascunho não iam para a auditoria | média | Vão, só com identificadores. `package-terms.e2e` |
| 6. Cancelar a venda deixava vivo o convite de assinatura | média | Cancela junto; o assinado fica. API e `contracting.test` |
| 7. O SHA-256 do documento permitia testar CPFs | média | O resumo leva um valor aleatório guardado no selo. `package-terms.e2e` |
| 8. As parcelas não somavam o valor pago | baixa | O centavo que sobra vai na primeira. Contratos |
| 9. Dois cadastros unificados viravam duas assinaturas | baixa | Valem como uma pessoa. API e contratos |
| 10. O adulto com curador podia contratar por si | baixa | Pendência: contrata quem representa. API e contratos |
| 11. Quem saiu da unidade continuava assinando por ela | baixa | O vínculo com a unidade é conferido. `package-terms.e2e` |
| 12. O banco aceitava assinante depois do envio e "assinado" sem assinaturas | baixa | Gatilhos no banco. `package-terms.e2e` |
| 13. Dois testes não provavam o que o nome dizia, e faltavam casos | baixa | Reescritos e completados, com concorrência de verdade |

**Telas**

| Achado | Gravidade | Destino e prova |
|---|---|---|
| A1. Com um representante só, a tela mostrava o nome sem gravar a escolha | alta | Vira opção que se marca e grava. `contracting-screens.test` |
| A2. O contato digitado se perdia ao clicar em "Salvar vínculo" | alta | Um botão salva os dois. `redesign.test` |
| A3. "Salvar e voltar" não voltava quando só o vínculo tinha mudado | alta | Volta. `redesign.test` |
| M1 a M3. A prévia e as escolhas podiam ficar de momentos diferentes | média | Relidas juntas, mais o achado 4 da API. `contracting-screens.test` |
| M4 e M5. O painel dizia faltar um dado que existia, e escondia a falha de leitura | média | Usa o que já sabe, diz que não leu e deixa tentar de novo. `redesign.test` |
| M6. "Cadastrar aqui" apagava o que já estava digitado | média | Não apaga; outra pessoa, só com confirmação. `redesign.test` |
| M7. Sem nascimento, a pessoa era oferecida como adulta | média | Leva a completar a data. Contratos e `contracting-screens.test` |
| M8. "Novo cadastro" na venda não tinha volta | média | Volta com a pessoa escolhida. `contracting-screens.test` |
| M9 e M10. Recarregar e o Voltar do navegador descartavam sem perguntar | média | Perguntam antes. `redesign.test`, `cadastro-termo.spec` |
| B1 a B12. Aviso a dependentes, cadastro a partir da contratação, CPF incompleto, "Estrangeiro sem CPF", conferência final, ordem de leitura no celular, foco, troca de pessoa e de contratante, modelo oficial, duplicidade e as pontas com a tela anterior | baixa | Corrigidos. `redesign.test`, `contracting.test` e `contracting-screens.test` |

**Achados de quem construiu, na releitura final**

- A barra do total engolia o toque no fim da tela, no celular (seção 4). Corrigido, com teste.
- Depois de "O próprio paciente contrata", o foco ia para o começo da página. Agora fica no quadro.
- No celular, "R$" se separava do valor na tabela do termo. Corrigido.
- O aviso no Voltar do navegador valeria também para o balcão e o PDV com a chave desligada. Agora depende dela.
- Corrigir só o telefone de uma ficha sem endereço enviava um endereço vazio junto. Corrigido, com teste.

**Conferido e certo:** o texto do modelo é igual ao oficial; a rede vem sempre da sessão; RLS nas quatro tabelas; `voltar=` por lista fechada, sem
redirecionamento aberto; nenhum CPF inteiro na tela; toda página nova com `requireSession` e `SessionSync`; todo formulário com `method="post"`.

**Segurança e LGPD.** Nenhum dado pessoal em URL, log ou armazenamento do navegador: os endereços levam só identificadores. O HawkScan não foi
executado: não há chave configurada.

## 6. Migração e ensaio de volta

`20261222190000_m09_contratacao_e_termo` cria quatro tabelas, com RLS forçada, privilégios por coluna e gatilhos. Não altera coluna, linha nem regra
existente, e não lê vínculo nenhum: **nenhum vínculo financeiro antigo virou dívida**.

Ensaio num banco isolado (`sl_cadastro_mig_test`), com os dados fictícios deixados pelo teste de ponta a ponta. Cada tabela foi contada e comparada
pelo conteúdo (md5).

| Momento | Dados das 191 tabelas anteriores (638 linhas) | Esquema |
|---|---|---|
| Depois de aplicar | nenhuma diferença | nada sumiu nem mudou; quatro tabelas novas, vazias |
| Depois de desfazer, com o SQL do roteiro | nenhuma diferença | igual ao de antes |
| Aplicada de novo | — | igual ao da primeira vez |

## 7. Arquivos

- **Contratos:** `package-{parties,contract,term-fields,term-model,term-build}.ts`; acréscimos em `sales`, `packages` e auditoria. OpenAPI regenerado.
- **API:** módulo `package-terms`, `sales/sale-parties.service.ts`, `core/crypto/package-term.ts` e `core/usage/identifier-reveal.service.ts` (o limite
  do "Mostrar completo", que saiu de `patients.service.ts` sem mudar de regra).
- **Web:** `features/patients/redesign/`, `features/packages/contract/`, `features/packages/term-data.ts` e a página `/pacientes/:id/pacotes`.
- **Configuração:** `PATIENTS_REDESIGN_UNITS` em `supervise.sh`, `.env.example`, README da produção e dois passos no job do balcão da CI.
- Nenhum arquivo sensível do web foi alterado (`proxy.ts`, `app/api/**`, `lib/security/**`, `lib/api/**`, `lib/session/server.ts`, `next.config.ts`,
  `package.json`, `tsconfig.json`). Nenhuma dependência nova. Nenhuma tela de `/financeiro/**` foi tocada.

## 8. O que não foi validado

- **Dados reais** das clínicas. Nada foi aberto nem gravado em produção, e o termo hoje publicado lá não foi conferido.
- **Assinatura eletrônica:** não há provedor. Envio, assinatura e convite são do simulador, que não sobe em produção.
- **Assertiva e CEP de verdade:** só os simuladores.
- **Celular e tablet físicos**, e o uso por uma recepcionista.
- **A CI do GitHub:** não roda no envio desta branch, só em pull request ou na `develop`. O job do balcão tem limite de 25 minutos e ganhou dois
  passos: conferir a folga na integração.
- **O texto do termo:** o arquivo diz "Minuta, versão 6". A aprovação é do jurídico.

## 9. Diferenças entre o texto oficial e o sistema

Estão no ADR-0065, seção 5, com o nome real de cada campo. No texto, a única troca foi a razão social da cláusula 1, que virou `{{razao_social}}`.

**Decisões do proprietário** (ADR-0065, seção 8), todas com a opção conservadora já adotada: qual unidade liga primeiro; pacote sem data final;
devolução pela cláusula 6 ou pelo preço avulso; provedor de assinatura; quem representa a clínica em cada unidade; termo definitivo só depois da
quitação; impressão pelo papel Caixa; aprovação do texto pelo jurídico.
