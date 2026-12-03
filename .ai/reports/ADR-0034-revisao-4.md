# ADR-0034 — Quarta revisão independente (03/12/2026): achados para corrigir

Três revisores, só leitura, sem ver o relatório das correções. Nenhum achou caminho que apague dado de outra rede
nem que deixe o `sl_app` ligar o modo de eliminação. Os achados abaixo são médios e baixos.

## Revisor A — regressão nas redes ativas e na produção

- **A1 (média) — a migração `20261202110000_m15_encerramento_e_eliminacao` trava o sistema enquanto roda.**
  - O Prisma aplica o arquivo numa transação só, segurando:
    - `tenants`, desde o primeiro comando;
    - cerca de 112 tabelas, nas políticas;
    - cerca de 60, nos gatilhos;
    - as tabelas dos 58 índices.
  - Qualquer transação longa (a exportação comum, a importação, o `pg_dump` noturno) faz cair pelo `lock_timeout` de 15 s → P3009, e os deploys seguintes ficam bloqueados até um `migrate resolve` manual.
  - **Corrigir:**
    - tirar os índices da migração principal e criá-los em migrações próprias, uma por arquivo, com `CREATE INDEX CONCURRENTLY IF NOT EXISTS` (o Prisma exige que cada uma fique sozinha, sem transação);
    - deixar a migração principal o mais curta possível;
    - documentar em `infra/production/README.md` o horário e a conferência do `pg_stat_activity`.
- **A2 (média) — o `applyHeld` dentro do `claim()` da fila de mensagens.**
  - Um evento guardado que falha (por exemplo, o índice único global `outbound_message_events_provider_key (kind, provider_message_id)`, ou o prazo de 15 s com 500 eventos) derruba a rodada inteira (`runOnce`). A rede reativada e as redes depois dela nunca mais enviam.
  - **Corrigir:**
    - isolar o erro por rede no `runOnce`;
    - aplicar o guardado fora do `claim`, em lotes pequenos, um evento por transação, registrando e pulando o que falhar;
    - conferir o repetido por rede.
  - O problema antigo do `develop` (o SAIR que bate em duas redes ativas viola o mesmo índice global) também deve ser resolvido aqui, se for simples.
- **A3 (média/baixa) — a espera do deploy-gate (30 min) é maior que a do health check do Coolify (~165 s).**
  - **Corrigir:**
    - espera padrão de 0 a 1 min (`DEPLOY_GATE_WAIT_MINUTES`);
    - `connectionTimeoutMillis` no `pg.Client`;
    - o erro num módulo pequeno, sem carregar o `platform-ops` inteiro;
    - o README de produção com o gate, a saída 75 e a variável.
- **A4 (baixa)** — o webhook trava a linha da rede com `FOR SHARE` em todo evento. É necessário; só registrar o custo no ADR.
- **A5 (baixa)** — os índices não estão no `schema.prisma`: um `prisma migrate dev` futuro proporia apagá-los. Registrar no ADR e, se der, anotar no schema.
- **A6 (baixa)** — o SELECT por coluna em `tenant_exports`: acrescentar um teste que confira a lista das colunas liberadas ao `sl_app`.
- **A7 (baixa)** — o gatilho de DELETE com `IS DISTINCT FROM` ignora linha com `tenant_id` nulo. Acrescentar `OLD.tenant_id IS NULL OR` (proteção para tabelas futuras).
- **A8 (informativo)** — a exportação comum ganha `held_message_events.csv` e 5 colunas em `tenants`. Registrar no ADR e no CHANGELOG, se a exportação tiver formato documentado.

## Revisor B — a eliminação pode apagar dado que não devia?

- **B1 (média) — o SAIR e as respostas guardados depois do retrato final são apagados sem chegar à rede.**
  - Isso fere a regra "nada que não está no arquivo entregue some" e a oposição da LGPD.
  - **Corrigir:**
    - a eliminação recusa enquanto houver evento guardado de oposição (`opt_out`) sem entrega;
    - a plataforma gera um adendo curto, só com as oposições, que a rede recebe e confirma, e a eliminação passa a exigir essa confirmação;
    - os outros eventos guardados ficam listados por tipo na conferência.
- **B2 (baixa) — depois do lacre, a eliminação só confere contagens e ações. Um UPDATE sem auditoria passaria.**
  - **Corrigir:** no começo da eliminação, com a linha da rede travada, refazer a conferência da impressão digital (`compareFingerprint`) contra `tenant_exports.fingerprint`. Coluna nova não recusa; coluna sumida ou com tipo trocado recusa.
- **B3 (baixa) — a prova da entrega some com a eliminação.** Guardar em `tenant.closed` e `tenant.purge_started`:
  - `deliveredBy`, com rótulo mascarado;
  - o número de downloads;
  - os ids das auditorias de download e de entrega.
- **B4 (baixa) — a NFS-e ou a RNDS presas em `processing` há mais de 10 min ficam congeladas no arquivo e são apagadas.**
  - **Corrigir:** a exportação final e o lacre recusam com qualquer `processing`, de qualquer idade, e orientam cancelar o encerramento para a fila resolver.
- **B5 (baixa) — a eliminação pode ficar bloqueada para sempre.** Ações aceitas no encerramento, gravadas durante o lacre com hora maior ou igual a `closedAt` (o logout, o download, o acesso negado, o login no limite), são contadas como `activity_after_close`.
  - **Corrigir:** aceitar as ações de `ALLOWED_AFTER_EXPORT` até a hora do evento `tenant.closed`, ou derrubar as sessões numa transação confirmada antes da comparação.
- **B6 (baixa) — `tenant_purge_target()` confia só em `purge_started_at`.**
  - **Corrigir:**
    - gravar `purge_eligible_at` no lacre;
    - CHECK `purge_started_at >= purge_eligible_at`;
    - o `startPurge` recusa quando o UPDATE mudar 0 linhas.
- **B7 (baixa, teste)** — provar que, com `app.purge_tenant_id` da rede que está DE FATO em eliminação, o `sl_app`, uma função SECURITY DEFINER chamada pelo `sl_app` e o `sl_owner` com `SET ROLE sl_app` não conseguem apagar.
- **B8 (nota)** — na transação final da eliminação, `SELECT … FROM tenants WHERE id=$1 FOR UPDATE` no começo, para os logins errados não fazerem sobrar linhas de auditoria.

## Revisor C — corridas e máquina de estados

- **C1 (ALTA) — o login em outra rede grava `auth.password_verified` na rede lacrada, e a eliminação nunca chega.**
  - Onde:
    - `auth.service.ts:109-128` e `:285-300` (`choiceOptions` grava sem olhar a fase);
    - `auth_find_users_by_email` (não filtra a situação da rede);
    - `tenant-purge.ts` (`ALLOWED_AFTER_CLOSE`).
  - Mesmo e-mail e senha em duas redes (M15b): cada login na rede ativa grava na lacrada.
  - Corrigir:
    - ignorar as contas de rede lacrada, em eliminação ou eliminada na busca e na escolha;
    - não gravar nada em rede congelada;
    - teste: o mesmo e-mail e senha em duas redes depois do lacre, e a eliminação sem bloqueio.
- **C2 (média) — o lacre segura a linha da rede (`FOR NO KEY UPDATE NOWAIT` no começo do REPEATABLE READ) durante toda a comparação.**
  - O `lockedPhase` do webhook espera com `FOR SHARE`, e o `sl_app` não tem `lock_timeout`. Com 10 webhooks presos, o pool da API acaba, e todas as redes caem até o fim do lacre. O começo da eliminação e o pedido de exportação fazem o mesmo.
  - Corrigir:
    - `FOR SHARE NOWAIT` ou `lock_timeout` curto no `lockedPhase`; sem a trava, guardar o evento ou responder 503;
    - `lock_timeout` para o `sl_app`;
    - no lacre, comparar sem a trava e travar só no fim (em REPEATABLE READ, travar no fim dá 40001 se a linha mudou).
- **C3 (média) — um acesso permitido durante o lacre, ou logo depois, trava a eliminação para sempre.**
  - Por quê:
    - `closed_at` vem do relógio do processo, no começo do comando;
    - só as sessões do retrato são revogadas, e só no commit;
    - os caminhos que gravam não releem a fase na transação que grava: o `enter` do login, o logout, o pedido de exportação, a redefinição de senha (`password-reset.service.ts:159-170`) e o `admin:recover`.
  - Corrigir:
    - antes da comparação, numa transação curta READ COMMITTED, gravar a marca de "lacrando", que o login, o guard, a exportação, a redefinição e o `admin:recover` recusam, e revogar ali as sessões;
    - `closed_at` pelo relógio do banco, no fim do lacre;
    - reler a fase na transação que grava;
    - limitar o login da rede em encerramento a quem tem `admin.data.export`.
- **C4 (média) — o lacre falha com 40001 sempre que alguma sessão é tocada.**
  - O guard atualiza `last_seen_at` antes de recusar, e o `updateMany` das sessões roda dentro do REPEATABLE READ.
  - Corrigir:
    - revogar as sessões fora do REPEATABLE READ (no passo do C3);
    - no guard, recusar a rede em encerramento antes de gravar.
- **C5 (baixa) — as cargas pela linha de comando** (`patients-import.ts`, `catalog-import-vaccines.ts`) conferem a fase só antes da confirmação.
  - Corrigir: conferir de novo depois e, em cada linha, com `FOR SHARE` na transação que grava.
- **C6 (baixa) = B4** — `processing` com mais de 10 min passa pelo lacre: recusar qualquer `processing` na rede em encerramento.
- **C7 (baixa) — comandos simultâneos.**
  - Problemas:
    - a reativação calcula `unsealed` pela leitura de antes;
    - duas eliminações juntas não conferem as linhas do UPDATE (`check.export!` quebra se `tenant_exports` já foi apagada);
    - eventos gravados depois do commit;
    - o erro do `lock_timeout` sai cru.
  - Corrigir:
    - UPDATE condicionado ao estado lido;
    - conferir as linhas;
    - trava consultiva POR REDE em `tenant-close` e `tenant-purge`;
    - eventos dentro da transação;
    - mensagem clara para o `lock_timeout`.
- **C8 (baixa)** — cancelar o encerramento de uma rede suspensa a deixa ativa: guardar a suspensão anterior e voltar a ela.
- **C9 (baixa)** — o seed e a reativação podem deixar um código de permissão fora da rede: a reativação pega a trava do seed e concede com folga.
- **C10 (baixa)** — uma etapa sem lotes pode passar do prazo depois do ponto sem volta.
  - Corrigir:
    - apagar em lotes fora dos ciclos de chaves estrangeiras;
    - no começo, recusar se a maior tabela passar do que o ensaio mede para 60 min.
- **C11 (testes)** — faltam testes de concorrência:
  - duas eliminações juntas;
  - eliminação contra reativação;
  - lacre contra reativação, webhook, sessão ativa e exportação.

  Faltam também:
  - o estouro de prazo (P2028) e a conexão caída;
  - o `closeFlow` com `closed_at` realista;
  - um teste que liste as rotas `@AllowWhileClosing` com método de escrita;
  - a redefinição de senha por e-mail na rede em encerramento ou lacrada.

## Decisão do Claude sobre B1 (o SAIR guardado depois do retrato)
A oposição (LGPD) não pode sumir.
- A eliminação recusa enquanto houver `opt_out` guardado sem entrega.
- O comando da plataforma gera um adendo (CSV, com a mesma cifra/entrega da exportação ou pelo mesmo caminho do arquivo) só com as oposições: o paciente, o número mascarado, a data e a mensagem/código.
- A plataforma registra a entrega do adendo (quem confirmou, quando, o SHA-256), e a eliminação exige essa confirmação.
- Os outros tipos guardados aparecem por tipo na conferência e podem sumir, como o ADR já diz.
