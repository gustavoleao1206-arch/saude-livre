# ADR-0034: correções da revisão final da sexta versão (03/12/2026)

A revisão final da sexta versão (`325d4ed` e `3ff75fb`) deu o parecer "pode ir para a produção", sem nada alto, e pediu as correções abaixo. A branch `feature/claude-m15-eliminacao-da-rede` continua **sem junção e sem publicação**.

## Os achados

| # | Gravidade | Situação | Onde | Teste |
|---|---|---|---|---|
| 1 | média | Resolvido | `tenant-addendum.ts` (todas as oposições, `tambem_no_arquivo`), `tenant-purge.ts` (as pendentes), `build-export.ts` (o LEIA-ME) | `tenant-purge` ("o adendo leva todas as oposições…"; B1); `tenant-export` (o LEIA-ME) |
| 2 | baixa | Resolvido | migração principal (o laço com `NOWAIT`), comentário e README | conferido no `sl_integ_test` (abaixo); a verificação aplica a migração |
| 3 | baixa | Resolvido | as 60 migrações de índice, as mensagens da `…061` e da `…063`, README | a verificação aplica as 136 migrações |
| 4 | baixa | Resolvido | `tenant-purge.ts` (`startPurge` em dois tempos), `inbound-messages.service.ts` (a trava por evento) | `tenant-purge` (E3, E6); `tenant-closing` ("o evento que esbarra na trava…"; a rede lacrada com a linha travada) |
| 5a | baixa | Resolvido | `tenant-purge.ts` (a contagem pela lista gravada) | `tenant-purge` (as recusas da eliminação) |
| 5b | baixa | Resolvido | `fingerprint.ts` (`RETIRED_EXPRESSIONS`) | — (a lista está vazia; a regra está no ADR) |
| 5c | baixa | Resolvido | `test/support/migration-rules.ts` (por comando) | `migration-rules.test.ts` (a própria conferência); `tenant-purge` (as migrações) |
| 5d | baixa | Resolvido em parte, com justificativa | `tenant-purge.ts` (as travas antes de cada lote) | `tenant-purge` (a trava que cai) |

### 1. O SAIR guardado antes do retrato não entrava no adendo (média)

- **O adendo leva todas as oposições guardadas desde o começo do encerramento** que ainda não estão num adendo confirmado, no arquivo ou não. A coluna nova `tambem_no_arquivo` diz `sim` para as que estavam no retrato da exportação final (a impressão guarda a lista, `heldOptOuts`) e `nao` para as que chegaram depois. O LEIA-ME do adendo explica as colunas e pede que a rede registre cada oposição no sistema que usar depois.
- **A eliminação exige a confirmação de todas** (antes, só das que estavam fora do arquivo).
- **O LEIA-ME da exportação** ganhou a explicação de `dados/held_message_events.csv`: o que o WhatsApp mandou desde o começo do encerramento, os tipos (`delivered`, `read`, `failed`, `reply`) e as respostas, com o `opt_out` explicado como oposição (SAIR), LGPD art. 18 §2, a registrar no sistema que a rede usar depois. Numa rede fora do encerramento, a tabela fica vazia.
- **Testes.** `tenant-purge`: um SAIR no encerramento, antes do retrato, e outro depois do lacre; a eliminação espera as duas; o adendo leva as duas, com `sim` e `nao`; confirmado, a eliminação passa. `tenant-export`: o LEIA-ME explica a tabela e o `opt_out`.

### 2. As travas da migração principal (baixa)

- O `LOCK TABLE` em sequência virou um laço PL/pgSQL: `LOCK TABLE … IN ACCESS EXCLUSIVE MODE NOWAIT` dentro de `BEGIN … EXCEPTION WHEN lock_not_available`. Se alguma tabela estiver em uso, a subtransação desfeita solta as travas já pegas; o laço espera de 100 a 200 ms e tenta de novo, até 50 vezes (cerca de 8 s), e só então falha, sem ter mudado nada ("As tabelas da rede estão em uso…", com a dica do `migrate resolve --rolled-back`). Como nunca espera com travas na mão, não há impasse com a API, que trava `tenants` primeiro em vários pontos.
- **Conferido no `sl_integ_test`:** com `units` em uso por 3 s, o laço pegou as travas em 2,6 s; com `tenants` em uso por 12 s, desistiu em 7,6 s com a mensagem certa.
- O comentário da migração e o README dizem isso.

### 3. Os índices sem `IF NOT EXISTS` (baixa)

- Os 60 `CREATE INDEX CONCURRENTLY` (os 58 da eliminação e os dois da resposta do WhatsApp) ficaram sem `IF NOT EXISTS`: uma falha aparece na migração do próprio índice, onde o `migrate resolve` resolve.
- O README tem a recuperação por caso: o índice que não existe (`--rolled-back`), o inválido (`DROP INDEX CONCURRENTLY` e `--rolled-back`; sem o `DROP`, a nova tentativa falha com "already exists") e o válido (`--applied`).
- As migrações `…061` e `…063` passaram a pegar o caso que sobra (uma migração de índice marcada como aplicada sem o índice válido), e a mensagem delas diz a recuperação: recriar o índice como `sl_owner` (`DROP INDEX CONCURRENTLY IF EXISTS` e o `CREATE INDEX CONCURRENTLY` do arquivo da migração dele) e `--rolled-back` da migração de conferência.

### 4. O SAIR durante o começo da eliminação (baixa)

- **O começo em dois tempos.** A conferência pesada (as contagens e a impressão refeita, minutos numa rede grande) roda sem trava. Depois, numa transação curta, a linha da rede é travada (`FOR NO KEY UPDATE`, com no máximo 5 s de espera), o barato é conferido de novo (a fase, a exportação de referência, as ações depois do lacre, a estrutura), a recusa da execução que chegou depois vale, as oposições são recontadas e o começo é gravado. A linha fica travada por instantes, e não pela conferência inteira.
- **Entre os dois tempos**, a rede lacrada só recebe o guardado do webhook (as oposições são recontadas com a linha travada) e os comandos da plataforma, que a trava da rede e os UPDATE condicionados barram. As contagens por tabela não são refeitas com a linha travada: as ações na auditoria são, e um comando de fora da plataforma gravando na rede lacrada nesses segundos é a falha que as camadas anteriores já barram.
- **O webhook trata a trava por evento.** O evento que esbarra na trava (o `lock_timeout` de 2 s) fica para depois; os outros do lote, inclusive de outras redes, são processados; no fim, a resposta de erro (`WebhookRetryLaterError`) faz o WhatsApp reenviar o lote. Reaplicar é seguro: a situação, a resposta e o guardado já gravados ficam uma vez. O SAIR digitado que bate em várias redes segue o mesmo caminho, rede por rede. Na rede em eliminação, a contagem do ignorado pode sair duas vezes num reenvio (ela é só um número na auditoria da plataforma).
- **Testes.** `tenant-purge` (E3, E6): a oposição guardada no meio do começo faz o começo recusar; o webhook desiste em 2 s durante o tempo travado; a segunda execução recusa. `tenant-closing`: num lote com dois eventos, o primeiro esbarra na trava e o segundo entra; o reenvio aplica o que faltou, e o que entrou fica uma vez; na rede lacrada com a linha travada, o evento fica para o reenvio.

### 5. Os baixos de conferência

- **a) A contagem pela lista de hoje.** As contagens depois do lacre pulam as tabelas da lista gravada na impressão (`skippedTables`, mais `audit_events`), e não as de `ROWS_UNCHECKED` de hoje. Uma tabela que saísse da lista de exclusão num deploy não vira mais uma recusa falsa (as contagens do lacre não a têm).
- **b) As expressões aposentadas.** `KNOWN_EXPRESSIONS` passou a ser as de `NORMALIZED_COLUMNS` mais `RETIRED_EXPRESSIONS`, uma lista para as que saírem ou mudarem de texto depois de usadas numa impressão (nenhuma até agora). A regra está no ADR.
- **c) O teste fraco da regra das migrações de dados.** A conferência agora é por comando (`test/support/migration-rules.ts`): separa o script em comandos sem quebrar strings, blocos `$$` e comentários, e acusa cada INSERT, UPDATE, DELETE, MERGE, TRUNCATE e COPY numa tabela de rede sem o filtro no próprio comando, e o SQL dinâmico que grava. Antes, um comando filtrado cobria o arquivo inteiro. A conferência anterior também incluía, por engano, a própria migração do encerramento (que passava só porque cita `job_tenant_ids()`); o corte agora é estritamente depois dela, e o teste confere que são 63 migrações. A própria conferência tem um teste (`migration-rules.test.ts`): o que ela deve acusar e o que não.
- **d) A trava conferida só entre as etapas.** Agora antes de cada lote (e do comando de cada ciclo, do começo e do fim). Dentro de um lote, que dura segundos, não: perder a trava ali não apaga nada errado (o banco limita o DELETE à rede em eliminação, por `tenant_purge_target()`); a trava só evita dois comandos juntos, e o lote seguinte para.

## Verificação

`bash ferramentas/verificar.sh` na worktree, em 03/12/2026, sobre o commit `8cdcc59`, com o `sl_integ_test` recriado antes (as 136 migrações aplicadas do zero pelo `prisma migrate deploy`) e o web na porta 3191:

- contratos: 18 arquivos, 292 testes;
- web: 162 arquivos, 2.931 testes;
- API: 140 arquivos (5 pulados), 1.513 testes (30 pulados);
- contrato OpenAPI em dia (sem mudança);
- scope guard sem restrição (a branch não é do Codex);
- gitleaks sem vazamento;
- auditoria das dependências de produção: 1 vulnerabilidade baixa (e 1 ignorada pela configuração), abaixo do limite do comando;
- Playwright: 280 testes passando.

Terminou com "Tudo certo." na primeira rodada.
