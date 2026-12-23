# T-0111 — Parecer de revisão

**Tarefa:** sala de vacinação por atendimento e Visão geral da gestão (ADR-0074, contratos 0.97.0)
**Branch:** `feature/claude-central-premium` · **Data:** 23/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** aprovada tecnicamente, **desligada por padrão**. Juntar, publicar (tem migração: pede backup) e ligar dependem do OK do proprietário.

## 1. O que muda

**A sala.** Uma linha por pessoa, com chegada, espera, vacinas previstas e próximo passo. Quatro números que abrem a lista que contam, busca no servidor sempre à vista,
"Ver próximo" e atualização sozinha a cada 20 segundos.
**O atendimento.** Um painel ao lado da fila: identidade, conferir a dose, registrar e concluir. Uma confirmação por dose, pela mesma transação de antes.
**A gestão.** Período, unidade, vacina e profissional; espera média, produtividade e o faturamento das doses aplicadas, com as unidades lado a lado.

**Muda também com a chave desligada** (não muda o que a pessoa vê no dia a dia):

- Ao trocar a unidade consultada, a contagem das listas da Central não fica mais na tela sob o nome da outra unidade.
- O "voltar" do navegador, depois de sair de um painel sem gravar, não reabre o painel.
- O Histórico lê só o período pedido, em vez de percorrer tudo. O resultado é o mesmo.
- `POST /applications` aceita `appointmentId`. Sem ele, que é como as telas de antes enviam, nada muda.

Estoque, preços, caixa, agenda, permissões de cada papel, a fila do DATASUS e a tela Aplicações não mudam.

## 2. Matriz de preservação

Função a função, com a origem no código, o destino e o teste: [`PARIDADE.md`](../../docs/central-vacinacao/sala/PARIDADE.md). **Nenhuma função ficou sem destino.** Três
comportamentos mudam de propósito e estão escritos lá: iniciar pela sala exige também poder aplicar; a pessoa é conferida antes de "em atendimento"; e a chegada sem horário
segue as regras da agenda. As duas voltas (Central anterior e tela Aplicações) continuam no fim da página.

## 3. Os 12 critérios de aceite

Esperado, obtido e o lugar de cada prova: [`CENARIOS.md`](../../docs/central-vacinacao/sala/CENARIOS.md). **Os 12 passaram** no Chrome e no Firefox. DATASUS e WhatsApp foram
simulados.

## 4. Verificações executadas

@@VERIFICACOES@@

## 5. Revisões independentes

Dois agentes só de leitura, um para o servidor e outro para as telas, leram o diff sem as conclusões de quem construiu. Cada achado foi conferido no código antes de corrigir.

**Servidor e contratos**

| Achado | Destino e prova |
|---|---|
| 1. Registrar uma dose e encerrar o mesmo atendimento, no mesmo instante, podiam se travar | Corrigido: as duas operações travam na mesma ordem. `room.e2e` (corrida de verdade) |
| 2. A dose que estava num atendimento podia ser registrada por outro da mesma pessoa | Corrigido: é recusada, com o motivo. `room.e2e` |
| 3. Quem já estava na sala e comprava mais uma dose não a via em lugar nenhum | Corrigido: aparece em "Compras fora da fila" e no painel da pessoa. `room.e2e`, `room.test` |
| 4. O atendimento esquecido, encerrado pela rotina da noite, aumentava o tempo médio em sala | Corrigido: só conta o encerrado no mesmo dia. `room.e2e` |
| 5. O total de faturamento somava só as unidades permitidas e parecia o de todas | Corrigido: sem acesso a uma delas, só os números por unidade. `room.test` |
| 6. O Histórico com período percorria todas as aplicações | Corrigido: lê só o período |
| 7. A lista dos atendimentos do período não tinha limite de datas | Corrigido: até um ano. `room.e2e` |

**Telas** (provas em `room.test.tsx`)

| Achado | Destino |
|---|---|
| 1. A dose registrada por outra pessoa, depois de uma resposta perdida, aparecia como sucesso de quem enviou | A tela diz quem registrou, avisa que podem ter sido duas doses e não grava nada |
| 2. A repetição do envio guardava a hora da repetição, e não a da aplicação | Vale a hora do primeiro envio; acima de 15 minutos, pede motivo e permissão |
| 3. O aviso de gravação sem resposta sumia ao abrir a conferência | Continua até a dose ter resposta, e leva à sala a partir de qualquer área |
| 4. Encerrar ou assumir um atendimento que mudou noutra tela deixava os dados antigos no painel | O painel se atualiza e o botão sai |
| 5. Atendimento cancelado ou com falta aparecia como "chegada registrada" | Compara a situação, e não a etapa |
| 6. Com uma dose marcada e ainda não vendida, a tela dizia "concluído" | Diz que falta vender e deixa encerrar |
| 7. "Ver próximo" valia pela última resposta, e não pelo que estava escrito na busca | Vale o que está escrito; fora da busca, pergunta antes |
| 8. A contagem de uma unidade ficava sob o nome da outra ao trocar a consulta | Sai na hora |
| 9. Se só as "Doses aplicadas" falhassem ao atualizar, nada avisava | Avisa que pode faltar uma dose |
| 10. "Pede atenção" sumia quando a consulta falhava | Mostra a falha |
| 11. "Todas as datas" deixava o filtro por profissional escondido | Limpa também o profissional |
| 12. O "voltar" reabria o painel que a pessoa tinha acabado de largar | Não reabre. Também no navegador |
| 13. Com a pessoa sumida da lista, o painel não se atualizava | Atualiza |

## 6. Segurança e LGPD

- **Tabela nova** `appointment_service_transfers`: `tenant_id`, RLS forçada, três políticas, só inclusão, e lugar na eliminação e na exportação da rede. As rotas novas estão na
  matriz de isolamento entre redes.
- **Permissão sempre no servidor.** O modo de visualização, a unidade consultada e o consolidado não dão poder nenhum. Faturamento só com `dashboard.management.read`.
- **Quem registra é quem está com o atendimento**, conferido com a linha travada. Assumir exige motivo e fica na auditoria, com quem fez e quando.
- **Nome, CPF e busca** vão no corpo do pedido. Nada disso chega ao endereço, ao título, ao console ou ao armazenamento do navegador; o teste confere os quatro.
- **No aparelho** ficam só ids e a hora de uma gravação sem resposta, na sessão do navegador, por rede e por pessoa.
- Nenhum arquivo sensível do site, nenhuma dependência e nenhum estilo global mudou.

## 7. O que não foi provado aqui

- O envio de verdade ao DATASUS e o WhatsApp de verdade: simulados e desligados.
- A impressora e o leitor de código da clínica; tablet e celular de verdade (foram simulados no navegador).
- As regras do calendário vacinal: esperam a aprovação do responsável técnico.
- A migração nos dados de produção. O ensaio foi no banco de teste e numa cópia restaurada.
- O leitor de tela com uma pessoa usando: foi conferido por ferramenta e pelo teclado.
- A varredura com o HawkScan: falta a chave nesta máquina.

## 8. Decisões do proprietário em aberto

1. **Quem pode assumir o atendimento de outra pessoa.** Construído: quem já atende e aplica na unidade, com motivo e auditoria. Alternativa: só a Gerência.
2. **Responsável técnico do calendário:** sem ele, todo retorno calculado continua "para revisão". Já estava pendente.
3. **Retirar "Usar a tela anterior de Aplicações":** a paridade está provada nos testes; recomendo retirar só depois da homologação nas duas unidades.

## 9. Integração

- Conflitos previstos, todos em listas: `DEVELOPMENT_STATUS.md`, `ROADMAP.md`, `app/(app)/layout.tsx`, `playwright.config.ts`, `ci.yml`, `supervise.sh`, README da produção,
  `.env.example`, `CHANGELOG.md`, `index.ts` e a versão dos contratos (com a T-0110 e a T-0112). Depois de juntar, regenerar o OpenAPI.
- Um pedido de aplicação enviado **antes** da publicação e repetido **depois** dela, com a mesma chave, é recusado com "conflito" em vez de devolver a resposta guardada. Não duplica
  a dose. Basta publicar fora do horário de aplicação.
- Publicar com `VACCINATION_ROOM_REDESIGN_UNITS` vazia, com backup. Ligar primeiro numa unidade.
