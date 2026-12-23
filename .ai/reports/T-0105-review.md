# T-0105 — Parecer de revisão

**Tarefa:** Central de Vacinação no lugar da tela Aplicações (ADR-0068, contratos 0.90.0)
**Branch:** `feature/claude-central-vacinacao` · **Data:** 23/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** aprovada tecnicamente, **desligada por padrão**. Integrar (depois do T-0103), publicar (tem migração: pede backup) e ligar dependem do OK do
proprietário.

## 1. O que muda

**A fila.** Cada dose contratada aparece uma vez, com a situação e o próximo passo. Cinco números que abrem a lista que contam, busca no servidor em todas as
datas e a visão "Todas as unidades", só para consulta.
**O atendimento.** Quatro etapas num painel. Só "Confirmar aplicação" registra, pela mesma transação de antes: uma aplicação, uma baixa.
**Depois.** Comprovante, etiqueta, carteira, retorno, reação, correção e estorno, sem repetir baixa, cobrança ou envio.

**Muda também com a chave desligada:**

- Aplicar a dose ou cancelar a venda cancela o lembrete que ainda está na fila. Antes, ele só era barrado na hora do envio.
- O frasco multidose vale pela hora da aplicação, e a nota da dose só pede conferência quando muda a vacina, o lote ou o dia.
- Se a troca de unidade falhar, o sistema avisa quem pediu a troca. O seletor do topo continua igual.

Preços, recebimento, permissões, a fila do DataSUS (`rnds_outbox`), a agenda e a tela Aplicações não mudam.

## 2. Matriz de preservação

O levantamento completo está em [`MATRIZ.md`](../../docs/central-vacinacao/MATRIZ.md).

| Função que já existia | Com a Central | Prova | Situação |
|---|---|---|---|
| Endereço `/aplicacoes` e os atalhos `?entitlementId=` da venda e da agenda | os mesmos | `center.test`, `central-vacinacao*.spec` | preservada |
| Registro da aplicação, com triagem, FEFO, reserva, frasco aberto e leitor de código | a mesma transação, com campos opcionais novos | suíte da API, `dose.e2e` | preservada |
| Duplicidade e concorrência | as mesmas travas e o índice único | `dose.e2e` (três confirmações juntas) | preservada |
| Aplicar em outra unidade e o acerto entre CNPJs (ADR-0030) | a mesma regra, agora explicada antes | `dose.e2e`, `effects.e2e` | preservada |
| Carteira, doses externas, situação vacinal e impressão | os mesmos componentes | `center.test`, suíte do site | preservada |
| Estorno por outra pessoa | igual; a pergunta sobre a dose é opcional para a tela anterior | `records.e2e` | preservada |
| Receita e custo na dose aplicada (ADR-0053 e 0055) | iguais; a correção não muda o mês original | `effects.e2e` | preservada |
| Envios ao DataSUS | só leitura, com atalho para a tela de sempre | `records.e2e`, `center.test` | preservada |
| Tela Aplicações | continua, e volta na hora ao esvaziar a variável | bateria do navegador com a chave desligada | preservada |
| Totais por unidade e situação | idênticos antes e depois da migração | ensaio numa cópia do banco de teste | preservada |

## 3. Os dez cenários

Esperado, obtido e o lugar de cada prova: [`CENARIOS.md`](../../docs/central-vacinacao/CENARIOS.md). **Os dez passaram.** DataSUS e WhatsApp foram simulados.

## 4. Verificações executadas

Tudo em 23/12/2026, na worktree, com dados fictícios e bancos `_test` próprios.

| Verificação | Resultado |
|---|---|
| Contratos | 55 arquivos, 714 testes, sem falha. OpenAPI regenerado sem diferença |
| API com o PostgreSQL de teste | 218 arquivos, 2.608 testes, sem falha. Outros 8 arquivos medem velocidade e só rodam quando pedidos |
| Site (componentes) | 269 arquivos, 4.609 testes, sem falha |
| Formatação, lint e tipos | sem erro. Os 2 avisos do lint são de outra tela e já existiam |
| Montagem de produção do site | sem erro |
| Navegador, Central **ligada**, Chrome e Firefox, API fictícia, montagem de produção | 30 passaram (15 em cada um) |
| Navegador, API e banco reais, **ligada**: do pacote pago à reação | 20 passaram |
| Navegador, Central **desligada**, bateria inteira do site | 528 passaram, 138 não se aplicam, nenhum falhou |
| Totais antes e depois da migração, por unidade e situação | idênticos |
| Ida e volta da migração | esquema idêntico; recusa voltar com registro da Central gravado |
| Velocidade, com 20 mil pacientes e 5 mil doses em aberto | no pior de cada 10 pedidos, de 0,03 a 0,22 s (meta: 0,5 s) |
| `gitleaks` nos commits da branch | nenhum vazamento |
| `pnpm audit` de produção, nível alto | nenhum alerta novo |

**Falhas que apareceram no caminho, e a causa de cada uma**

- *Largura em 480 px, no Histórico.* Falhou uma vez em 1 bateria e 2 vezes em 36 repetições. A barra do alto do sistema leva um instante para se ajustar quando a
  janela muda de tamanho, e o teste media antes. Agora ele mede depois que a tela assenta: 32 repetições sem falha. Não é da Central.
- *O "voltar" do navegador (defeito de verdade).* A guarda funcionava no teste de componente e não no navegador: o Next recebe o "voltar" antes da tela.
  Refeita com um passo próprio no histórico, com teste no Chrome e no Firefox.
- *Mudança de filtro logo depois de fechar (defeito da correção acima).* Seis repetições com a máquina cheia falharam: o navegador leva alguns milésimos de segundo para
  desfazer o passo da guarda, e o que se mudasse nesse instante se perdia. A troca de endereço agora espera. Há teste, que falha sem a correção; depois dela, 16
  repetições sob carga sem falha.
- *O teste novo do "voltar" depois de gravar.* Falhou na primeira vez, nos dois navegadores, por erro do teste: procurava um registro antigo com o Histórico em
  "Últimos 7 dias". Corrigido, passou em 10 repetições e nas baterias completas.
- *Testes de isolamento e de transferência, numa rodada descartada.* Três processos rodavam os mesmos arquivos ao mesmo tempo e esgotaram as portas de rede da
  máquina (`EADDRNOTAVAIL`). Reproduzido de propósito; um processo por vez passa, e a suíte completa também.
- *`fiscal-distribution.spec.ts`, 375 px escuro.* Falhou uma vez numa bateria anterior, com a máquina cheia. Passou na bateria final. Não é desta entrega.

## 5. Revisões independentes

Primeiro, dois agentes só de leitura, um para o servidor e outro para as telas, releram o diff sem as conclusões de quem construiu. Cada achado foi conferido no código antes
de corrigir.

**Servidor e contratos**

| Achado | Destino e prova |
|---|---|
| 1. A receita da dose corrigida em outro dia travava na conferência das datas e parava os lançamentos da venda | Corrigido. `effects.e2e` (corrigir no mês seguinte) |
| 2. A correção no mesmo lote mudava o custo, e o acerto entre CNPJs recalculava a taxa | Corrigido: o mesmo custo e a mesma taxa. `effects.e2e` |
| 3. O registro atrasado usava o frasco aberto de agora, e não o daquela hora | Corrigido. `effects.e2e` (frasco multidose) |
| 4. Uma aplicação qualquer da mesma vacina encerrava a previsão de outra dose | Corrigido: só a dose prevista encerra, e o estorno a devolve "para revisão". `effects.e2e` |
| 5. Procurar pessoas em outras unidades não contava no limite de buscas | Corrigido: conta, e a tela avisa (`elsewhereLimited`). `queue.e2e` |
| 6. As páginas seguintes da busca por CPF não contavam no limite | Corrigido. `queue.e2e` |
| 7. Aplicar e marcar o retorno ao mesmo tempo dava erro interno | Corrigido, com disputa de verdade no teste. `effects.e2e` |
| 8. Dava para mudar a previsão de uma unidade sem ter permissão nela | Corrigido: `forecast.other_unit`. `effects.e2e` |
| 9. Corrigir para um lote que já venceu é recusado, mesmo que valesse no dia | **Mantido.** O vencido não sai do estoque sem o controle duplo. Confirmado pelo proprietário em 23/12/2026 |
| 10. A dose aplicada no prazo do pacote e registrada depois dele é recusada | **Mantido.** Confirmado pelo proprietário em 23/12/2026 |
| 11. A dose sem custo corrigida depois não aparecia no fechamento do mês da correção | Corrigido, sem mudar o mês fechado. `effects.e2e` |
| 12. A nota pedia conferência em toda correção, e a tela de vendas usava outra regra | Corrigido: uma regra só, nas duas telas. `fiscal-package-notes.e2e` |

**Telas** (provas em `center.test.tsx`; os testes novos falham com as telas de antes da correção)

| Achado | Destino |
|---|---|
| 1. Se a troca de unidade falhasse, a dose abria na unidade errada | Não abre, e a tela avisa |
| 2. A confirmação que perdeu a resposta era tratada como dose não registrada | A tela diz que não sabe, manda conferir e relê a fila |
| 3. "Validar data" começava na primeira sugestão, e não na data que estava esperando | Começa na data esperando, com a observação dela |
| 4. "Os dados acima estão certos" continuava marcado depois de voltar e mudar um dado | Pede nova marca |
| 5. A resposta atrasada de um filtro trocava os números do filtro atual | Ignorada |
| 6 e 7. "Atender próximo" trocava a dose aberta ou ficava parado sem o número de quem espera | Corrigidos |
| 8. O indicador abria a lista com uma busca que tinha ficado guardada | Abre a lista que ele conta |
| 9. Se outra pessoa anotasse antes, o relato da reação se perdia | Fica no formulário, ao lado da anotação nova |
| 10 e 11. Fechar, voltar no navegador e recarregar descartavam sem perguntar | Perguntam antes. Também em `central-vacinacao.spec` |
| 12. "Usar a tela anterior" abria a dose do carregamento, e não a do endereço | Usa a do endereço |
| 13. A visão geral mostrava zero no lugar do número que a pessoa não pode ver | A linha some |
| 14. O menu da linha recarregava a página inteira | Anda pelo sistema |
| 15. A próxima dose do retorno podia ser a de outra compra da mesma vacina | Só a da mesma compra (`sameItem`) |

**Última releitura do diff inteiro** (outro agente só de leitura, depois das correções acima)

| Achado | Destino e prova |
|---|---|
| 1. Corrigir a dose do esquema deixava encerrada a previsão errada e aberta a certa | Corrigido: a errada volta "para revisão" e a certa se encerra. `effects.e2e` |
| 2. Corrigir a hora de quem abriu o frasco não mudava a validade dele | Corrigido: muda a abertura e a validade. `effects.e2e` |
| 3. O lote registrado por engano deixava um frasco aberto que ninguém abriu | Corrigido: fecha como "não foi aberto", sem perda. `effects.e2e` |
| 4. A última dose boa de um frasco que venceu não podia ser registrada depois | Corrigido no servidor e na tela: o lote aparece só para a dose aplicada antes do vencimento. `effects.e2e`, `center.test` |
| 5. O "voltar" do navegador, depois de gravar, mostrava a fila antiga ou o registro substituído | Corrigido. `center.test` e `central-vacinacao.spec` |
| 6. Estornar uma nota de entrada depois da correção mudava o custo médio | Corrigido. `effects.e2e`, que falha com a função antiga |
| 7. Se outra pessoa mudasse o retorno, o que estava preenchido se perdia | Fica no formulário. `center.test` |
| 8. A auditoria do estorno com descarte não dizia qual previsão reabriu | Corrigido. `effects.e2e` |
| Pista: ao revalidar a página, o painel aberto podia recarregar e perder a conferência | Corrigido. `center.test` |

## 6. Segurança e LGPD

- Tabelas novas com `tenant_id`, RLS forçada, gravação só pelas regras do banco e lugar na eliminação e na exportação da rede. Rotas novas na matriz de isolamento.
- Busca por nome ou CPF no corpo do pedido. Nenhum nome, CPF ou busca no endereço nem no armazenamento do navegador: o texto procurado fica só na memória da página.
- Relato de reação, observações e orientações são cifrados e ficam fora da auditoria e dos logs. A leitura do relato exige aplicar ou corrigir na unidade.
- `session-provider.tsx` mudou num ponto: a troca de unidade agora diz se deu certo. Sessão, token e permissões seguem iguais.

## 7. O que não foi provado aqui

- O envio de verdade ao DataSUS e o WhatsApp de verdade: simulados e desligados.
- A impressora de etiquetas e o leitor de código da clínica.
- As regras do calendário vacinal: esperam a aprovação do responsável técnico.
- Aparelhos de verdade: tablet e celular foram simulados no navegador.

## 8. Decisões do proprietário

Mantidas pelo proprietário em 23/12/2026, como já estavam no código:

1. **Registrar com data anterior:** acima de 15 minutos, só quem pode corrigir (Gerente ou administrador), até 7 dias, com motivo.
2. **Recepção na Central:** vê a fila e os retornos, sem dado clínico e sem registrar.
3. **Lote já vencido na correção e pacote fora do prazo no registro atrasado:** são recusados (achados 9 e 10).

Em aberto:

- **Regras de intervalo do calendário:** o responsável técnico aprova na própria Central. Falta o proprietário definir quem é, e o registro profissional dessa pessoa
  precisa ser gravado por outro administrador.

## 9. Integração

- Juntar **depois** do T-0103. Os conflitos previstos são só em listas; o ajuste à mão é em `center/ria.tsx`. Detalhes na nota de entrega.
- Publicar com `VACCINATION_CENTER_UNITS` vazia, com backup. Ligar primeiro na Serraria.
