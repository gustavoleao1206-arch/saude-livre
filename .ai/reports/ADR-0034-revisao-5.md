# ADR-0034 — Quinta revisão independente (03/12/2026): achados para corrigir

Dois revisores, só leitura. Nenhum achado alto. As redes ativas não mudam no uso normal. Os achados médios abaixo
precisam de correção; os baixos, de correção ou justificativa no relatório.

## Revisor D — regressão e deploy

- **D1 (média) — um índice inválido pode passar em silêncio, e a migração 061 apaga o índice antigo mesmo assim.**
  - O `lock_timeout` de 15 s do `sl_owner` vale também nas esperas do `CREATE INDEX CONCURRENTLY`, que pegam qualquer
    transação aberta no banco (a exportação contábil leva 120 s, um relatório, o `pg_dump`).
  - Um `migrate resolve --rolled-back` sem o `DROP INDEX` faz o `IF NOT EXISTS` pular o índice inválido.
  - Corrigir:
    - uma migração entre a 060 e a 061, e outra no fim, que dá erro se algum desses índices tiver `NOT indisvalid`;
    - a mesma conferência na estrutura da eliminação e no teste;
    - nas migrações dos índices, considerar `SET lock_timeout = 0` (ou um valor alto) só para o `CONCURRENTLY`, se o
      Prisma permitir sem abrir transação. Se não permitir, documentar.
- **D2 (média) — a migração principal ainda trava `tenants` e todas as tabelas de rede até o fim.**
  - Ela roda `CREATE POLICY` em cerca de 114 tabelas, `DROP TRIGGER` e a FK em `outbound_messages`, em ordem
    alfabética, e pode cair em impasse com a API, deixando P3009.
  - Corrigir:
    - `SET LOCAL lock_timeout = '3s'` no topo;
    - e/ou travar tudo com um `LOCK TABLE` só, no começo, na ordem de menor risco, ou separar as políticas e os
      gatilhos em migrações por grupo de tabelas;
    - corrigir o comentário e o README.
- **D3 (média) — o tempo do deploy não foi medido contra o health check (~165 s).**
  - Corrigir:
    - o deploy-gate com espera padrão 0 (`DEPLOY_GATE_WAIT_MINUTES=0`) para esta publicação, ou ainda mais curta;
    - tirar do README a sugestão de até 2 min;
    - documentar que, neste deploy, o dono deve subir o início do health check no Coolify (por exemplo, 600 s). A
      configuração do Coolify é do dono.
    - Medir o tempo das 62 migrações num banco local com volume sintético parecido com o da produção (a produção
      hoje tem só a rede, o administrador e o catálogo) e registrar.
- **D4 (baixa)** — o README sobre o `migrate resolve`: conferir antes se o objeto existe e é válido; se existir, usar
  `--applied`.
- **D5 (baixa)** — o `SET LOCAL lock_timeout = '2s'` do webhook vale para a transação inteira. Usar
  `SET LOCAL lock_timeout TO DEFAULT` logo depois do `FOR SHARE`.
- **D6 (baixa)** — o `platform-lock.ts` não trata a queda da conexão: `client.on('error', …)`; no gate, esperar o Prisma
  terminar.
- **D7 (baixa)** — numa corrida da escolha de rede, quando sobra uma, entrar nela (`enter`) em vez de recusar.
- **D8 (baixa)** — o login e a redefinição esperam a trava da linha da rede. Só registrar no ADR.
- **D9 (baixa)** — o README e o ADR §6 divergem do código sobre a trava compartilhada (a reativação e o adendo).
  Ajustar o texto ou o código.
- **D10 (baixa)** — `tenant-close --start` deve exigir `--confirm <rede>`, como a eliminação.
- **D11 (baixa)** — mostrar em `platform tenants` os eventos guardados que falham (o SAIR que trava a fila da rede
  reativada; os outros, depois de 5 tentativas).

## Revisor E — encerramento e eliminação

- **E1 (média) — a impressão conferida no começo da eliminação usa as listas do código de HOJE.**
  - Um deploy comum depois do lacre (uma lista de colunas ou tabelas mudada, um tipo alargado, uma coluna renomeada,
    uma migração que grava em todas as redes) faz o `--confirm` recusar para sempre (`changed_since_close`).
  - A conferência sem `--confirm` diz "Pode ser eliminada" e o `--confirm` recusa.
  - Corrigir:
    - gravar na impressão o que foi usado no dia (as colunas e os tipos, as expressões normalizadas, as listas de
      tabelas e de ações) e, no começo da eliminação, recalcular só com isso, conferindo apenas se cada coluna
      existe;
    - aceitar o alargamento de tipo, comparando pelo texto da coluna;
    - rodar a mesma comparação na conferência sem `--confirm`.
  - Decidir e documentar o que fazer com uma migração que grava em todas as redes. Ela não deve atingir a rede
    lacrada: a regra do ADR vira teste (por exemplo, `job_tenant_ids` ou a fase nas migrações de dados).
- **E2 (média) — reativar uma rede lacrada que estava suspensa a deixa operando e perde a suspensão.**
  - O lacre apaga `pre_closing_suspended_*`.
  - Corrigir:
    - manter `pre_closing_*` durante o lacre e restaurar a suspensão ao desfazê-lo;
    - de preferência, um modo de desfazer o lacre que volte direto ao encerramento numa transação só, com as
      mensagens de recusa apontando para ele.
- **E3 (média) — um SAIR que chega durante o começo da eliminação é apagado sem ir para o adendo.**
  - Corrigir:
    - recontar as oposições pendentes logo antes do `UPDATE purge_started_at`;
    - no `hold`, com a fase "lacrada", travar a linha da rede com `FOR SHARE` (`lock_timeout` de 2 s) e reler a
      fase;
    - na rede em eliminação ou eliminada, registrar ao menos a contagem em `platform_events`, sem dado pessoal.
- **E4 (baixa) — a entrega do adendo.**
  - `--delivered … --sha256 <o que a rede calculou>`, conferido;
  - iniciais em `receivedBy`;
  - escrever o arquivo antes do commit;
  - não mostrar um telefone que pode não ser o do SAIR (usar o hash do destinatário ou nenhum número).
- **E5 (baixa)** — a conferência antes da eliminação conta tudo dentro do prazo padrão de 15 s: usar
  `limitTransaction` com prazo longo e o mesmo tratamento do `startPurge`.
- **E6 (baixa)** — o `startPurge` deve recusar quando `purgeStartedAt` já estiver gravado (o TypeError do
  `check.export!`).
- **E7 (baixa)** — a trava consultiva numa conexão parada: `keepAlive: true` e conferir a trava antes de cada etapa,
  parando se ela sumiu.
- **E8 (baixa) — os lotes e o limite de 20 milhões.**
  - Apagar em ordem de `(tenant_id, id)`, retomando de onde o lote anterior parou.
  - Depois do laço de cada tabela, rodar um `DELETE … WHERE tenant_id = $1` final de segurança.
  - Rever o limite pela memória da fila de gatilhos (documentar a medida do ensaio).
- **E9 (testes)** — faltam:
  - a segunda eliminação começando depois do commit da primeira;
  - o pedido que passou antes da marca e grava depois do retrato;
  - o `statement_timeout` num DELETE;
  - a conexão da trava caindo;
  - o GET que grava (o download) na lista das rotas abertas;
  - o adendo substituído;
  - o SAIR depois da confirmação;
  - desfazer o lacre de uma rede suspensa;
  - a impressão depois de uma mudança das listas.
