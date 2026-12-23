# T-0109 — Parecer de revisão

**Tarefa:** DATASUS: a correção de dose como retificação oficial e o prazo no sino (ADR-0072, contratos 0.95.0)
**Branch:** `feature/claude-datasus-correcao` · **Data:** 23/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** aprovada tecnicamente. Integrar, publicar (tem duas migrações: pede backup) e ligar o envio dependem do OK do proprietário.

**Nada foi transmitido à RNDS, nem à homologação.** Todo teste usa dados fictícios e uma RNDS de mentira, que roda no próprio computador. Isso não vale como
homologação.

## 1. O que muda

**Correção.** Corrigir na Central uma dose que a RNDS já aceitou gera uma única retificação oficial (`replaces`), com o identificador local original e o
identificador anterior da RNDS. Antes, abria um pedido de exclusão e parava o registro certo. A janela diz o que vai acontecer na RNDS antes de gravar.
**Prazo.** O sino avisa, por unidade e só com a contagem, os registros perto do prazo e fora do prazo, também com a fila parada. O aviso abre a lista filtrada.

**Com o envio desligado, como está a produção,** nada sai, o sino não ganha aviso e a janela de correção diz que, quando o envio acontecer, vai só o registro certo.

Estoque, pacote, venda, caixa, nota e receita não mudam: a correção mexe neles como antes.

## 2. O que era e o que ficou

| Função que já existia | Agora | Prova |
|---|---|---|
| Correção na Central: estorno, novo registro, estoque e custo | igual | `test/vaccination-center`, sem alteração |
| Retificar o cadastro pela tela do envio | igual; divide com a correção a única retificação da dose | `rnds-scenarios` 08, `rnds-correction` 09 |
| Estorno de dose confirmada | igual: a exclusão espera uma pessoa | `rnds-scenarios` 08, `rnds-correction` 10 |
| Estornada e aplicada de novo | igual: espera o registro anterior | `rnds-scenarios` 08h |
| Avisos e rotinas do sino | as 11 continuam; entram duas | `test/notifications`, `tests/notifications` |
| Painel anterior do envio | igual, com o prazo da correção contado de quando ela foi feita | `official-records-panel` |

**Um teste antigo mudou de resultado, de propósito.** O cenário 08i provava que a dose corrigida depois de uma retificação recusada e abandonada levava o contexto
que a RNDS tinha aceitado. O caminho dele era excluir e enviar de novo. Agora a mesma correção sai como retificação do registro original, sem exclusão. O que o
teste protege (o contexto certo) continua conferido.

## 3. Os casos pedidos

"API" é `apps/api/test/applications/rnds-correction.e2e.test.ts`, com o PostgreSQL de teste e a RNDS de mentira. No fim de cada teste, confere-se que nenhuma dose
tem dois registros valendo.

| Caso | Resultado provado | Teste |
|---|---|---|
| Confirmada e corrigida | Uma retificação, com o identificador original e o anterior; as versões ficam guardadas; nenhum `DELETE` | 01 |
| Ainda não enviada, ou recusada | Sai uma vez só, já corrigida, com o próprio identificador | 02 |
| Em envio | Espera a resposta: aceita, retifica; recusada, vira registro novo | 03 |
| Resultado incerto | Só a consulta responde. Chegou: retifica. Não chegou, em duas consultas: registra uma vez | 04 |
| Por outra via, ou antes do início do envio | Nada sai sem a decisão de uma pessoa | 05 |
| Antes do início, corrigida, na marcação em lote | Entra no lote e é marcada uma vez, também com dois pedidos juntos; nada sai | 05b |
| Já retificada uma vez | A segunda correção espera a decisão sobre a versão que está na RNDS | 06 |
| Retificação recusada | Tentar de novo ou manter; manter não impede a próxima correção | 07 |
| Corrigida duas vezes seguidas | Só a última vale; com a primeira em dúvida, ela espera | 08 |
| Retificada na tela do envio e corrigida ao mesmo tempo | Uma só é gasta | 09 |
| Estorno depois da correção | Nenhuma exclusão sozinha; o pedido aponta a versão que está na RNDS | 10 |
| Correção só da hora, no mesmo dia | Nada é enviado, e a retificação da dose não é gasta | 11 |
| Duas correções, duas filas e queda no meio | Nunca duas retificações nem outra dose | 12 |
| Prazo da correção e envio pausado | Conta da correção; a pausa não esconde o prazo | 13 |
| Código errado | O banco recusa a retificação fora da regra | 14 |

O prazo no sino está em `rnds-deadline-alerts.e2e.test.ts` (6 testes): antes do vencimento, atraso, mesmos números da lista, volta do aviso visto, fila bloqueada,
envio desligado, permissão, rotina desligada e nenhum dado de pessoa.

## 4. Verificações executadas

| Verificação | Resultado |
|---|---|
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check` | Verdes (2 avisos antigos no lint do web, sem erro) |
| Contratos | 58 arquivos, 747 testes, verdes |
| API, módulos afetados, na versão final | 18 arquivos, 142 testes. Um estourou o tempo de 20 s com três suítes juntas na máquina e passou sozinho |
| API, suíte inteira, antes da marcação em lote | 231 arquivos e 2.815 testes, verdes (44 ignorados). A CI repete com a versão final. A única falha foi a contagem das migrações, corrigida e repetida |
| Componentes do web | 276 arquivos, 4.746 testes, verdes |
| E2E das duas telas e dos avisos, com a API de mentira, Chrome e Firefox | 76 cenários, verdes. Dois falharam numa execução sem as chaves do catálogo que a CI liga e passaram com elas |
| E2E com a API de verdade | `fullstack-datasus` 20, verde com a versão final. `fullstack-center` 20, verde antes da marcação em lote. Um banco para cada, como na CI: juntos no mesmo banco, um atrapalha o outro |
| Ensaio das migrações | Banco na versão da `develop`, com 680 linhas fictícias em 51 tabelas: as duas entraram em cerca de 1,3 s, e nenhuma linha mudou |
| Volume, com 22.601 registros fictícios | Ver abaixo |
| Memória da montagem do site, do zero e sem os testes, como na imagem | Passa com 1.750 MB e falha com 1.700, igual à `develop` (o servidor usa 2.048) |
| HawkScan | Não executado |

**Volume.** Medido uma vez, neste computador, com outras suítes rodando junto: servem para comparar, não como tempo de produção.

| Medida | Antes do ajuste | Depois |
|---|---|---|
| Sino | 1.168 ms | 345 ms |
| Resumo da tela | 1.611 ms | 741 ms |
| Lista de atrasados | 8.764 ms | 489 ms |

A consulta da `develop` levou 645 ms nos mesmos dados, e a nova, 952 ms: a diferença é o estado da correção, que não existia.

## 5. Segurança e LGPD

- **Rede e unidade** vêm da sessão. A contagem do sino pede `applications.read` na unidade e roda sob a RLS, pela mesma consulta da lista.
- **O aviso** leva só a contagem, a unidade e a data. Nem a mensagem, nem a chave, nem o link têm pessoa, vacina ou número de aplicação.
- **A autorização da retificação** fica em `rnds_events` (só inclusão), com o autor e o motivo cifrado. A auditoria leva só códigos.
- **O banco** garante as regras mesmo se o código errar: a correção só continua o registro de que nasceu, uma substituição por registro aceito, e a exclusão
  remota só com a decisão de uma pessoa.
- Nenhum token, documento ou dado clínico em log. Nenhuma dependência nova. Nenhum arquivo sensível do web mudou.
- **HawkScan não foi executado:** a chave do serviço não está configurada nesta máquina.

## 6. Achados da revisão, já corrigidos

1. A consulta do estado da correção usava um apelido que a tela anterior também usa, e marcava como atrasada uma correção recém-feita. Achado pelo teste 13.
2. A dose corrigida enquanto o envio estava no ar, e recusada pela RNDS, ficava presa em "Espera o registro anterior". Era uma pendência conhecida da Central.
   A dose anterior ao início do envio, quando corrigida, tinha o mesmo rótulo, e a marcação em lote a pulava. As duas pendências saíram do `DEVELOPMENT_STATUS.md`.
3. O link do aviso abria a lista com a busca da visita anterior, que escondia linhas. Agora a busca lembrada é esquecida.
4. O identificador que a correção substitui muda a cada tentativa e entrava na conferência da exportação final de uma rede encerrada. Saiu dela, como as outras
   colunas da fila.
5. Com muito histórico, a lista e o sino ficavam lentos: cada correção fazia o banco reler a fila inteira. A busca agora vai direto pela aplicação, com o mesmo
   resultado. A medição está na seção 4.

## 7. O que não foi verificado

- A substituição na RNDS de verdade: depende da homologação (casos 14 e 15 do `ROTEIRO-INTEGRADOR.md`).
- Se a RNDS aceita uma segunda substituição do mesmo registro: pergunta aberta ao DATASUS. Até a resposta, uma pessoa decide.
- As telas no login do proprietário: a branch não foi publicada.

## 8. Para quem integrar

- As migrações `20261227…` vêm depois das do recebimento (`20261225…`) e dos boletos (`20261226…`). A `20261227100000` recria duas listas da central de avisos: se
  outra entrega ampliar as mesmas listas antes, juntar os valores. Em 23/12, nenhuma das duas mexe nelas.
- `rnds_outbox_guard` foi recriada inteira. Quem mudar essa função depois parte da versão da `20261227090000`.
- `tenant-purge.e2e.test.ts` conta as migrações (114 nesta branch). Cada entrega juntada soma as suas: some as duas daqui ao número da `develop`.
- A `develop` de 23/12 (`4053c94e`) já foi trazida para a branch. Os conflitos foram só em `DEVELOPMENT_STATUS.md` e `PENDENCIAS.md`.
- Conflitos esperados com as outras duas entregas, simples: `CHANGELOG.md`, versão dos contratos, `openapi.json` e tipos gerados (regenerar com `pnpm contracts:openapi`),
  `DEVELOPMENT_STATUS.md` e `ROADMAP.md`.
