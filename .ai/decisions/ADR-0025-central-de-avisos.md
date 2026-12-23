# ADR-0025 — Central de avisos (M14a)

- **Status:** aceito (29/11/2026, pela sessão principal; Fase B do M14; decisões M14-1 e M14-4 do proprietário). O número pode mudar na junção.
- **Contexto:**
  - cada módulo já calcula os seus alertas na hora, pelas permissões de quem pergunta: estoque (com a transferência), financeiro, vendas, pacotes e agenda;
  - não há um lugar único, e cada tela mostra só os seus;
  - o proprietário aprovou a central de avisos só dentro do sistema (o sino), sem e-mail, e as rotinas prontas com liga e desliga.

## Decisão

1. **Calcular na hora, sem tabela de avisos.** `GET /notifications?unitId` junta, numa leitura, os alertas que os módulos já calculam para a pessoa e a unidade, pelas mesmas funções das rotas de alertas e com o mesmo `auth`:
   - estoque, com `stock.read`;
   - financeiro, com `finance.read`;
   - vendas e caixa, com `sales.read`, o que inclui os pacotes.

   O módulo sem a leitura na unidade fica de fora.
   - O que a pessoa não pode ver não entra, porque cada módulo já filtra pelas permissões.
   - O aviso some sozinho quando a causa acaba, porque é recalculado a cada leitura.
   - A proposta da Fase A, uma rotina a cada 15 minutos gravando os avisos, é descartada aqui. Ela duplicaria as regras de cada módulo numa versão "de sistema", sem a permissão de quem lê, e o aviso gravado poderia ficar velho.
2. **Identidade do aviso:** `chave = módulo:tipo:entidade` (por exemplo, `stock:transfer_to_receive:<id>`). É estável enquanto a causa existir.
3. **"Visto" por pessoa:** a tabela `notification_seen` tem `tenant_id`, `user_id`, `notification_key` e `seen_at`, com RLS forçado. A API lê só as linhas da própria pessoa.
   - **Por pessoa também no banco** (revisão de 29/11): uma política restritiva só do `sl_app` (`own_user_only`) exige `user_id = app.user_id`. A pessoa B não lê nem grava as marcas da pessoa A, mesmo na mesma rede (migração `20261129141000`).
   - O sino conta os não vistos.
   - **Quem grava e quem apaga:**
     - o `sl_app` só inclui (SELECT e INSERT, sem UPDATE nem DELETE);
     - as marcas com mais de 90 dias são apagadas pela limpeza operacional, que chama `cleanup_seen_notifications()`. A função é SECURITY DEFINER, dona `sl_owner`, como a `cleanup_expired_operational_rows()`, e só alcança as marcas vencidas;
     - um aviso que dure mais de 90 dias volta a aparecer como não visto.
4. **Rotinas prontas (M14c):** `notification_settings`, por rede, com liga e desliga e, quando houver, um prazo em dias. As rotinas viram filtros dessa mesma leitura:
   - temperatura sem registro no horário;
   - lote perto do vencimento (dias, padrão 30);
   - transferência a receber;
   - dose de pacote atrasada;
   - título vencido;
   - caixa aberto de um dia anterior.

   O alerta que não pertence a nenhuma rotina aparece sempre. Mudar a configuração pede `admin.settings.manage`, que é só de rede (Administrador), com auditoria.

   **Duas rotinas de 23/12/2026** (contratos 0.92.0, migração `20261224110000`):
   - **título vencendo nos próximos dias** (dias, de 1 a 30, padrão 7; ligada): o título em aberto que vence de hoje até o prazo, para quem tem `finance.read`. O vencido continua em "Título vencido";
   - **sugestão de compra da semana** (desligada até a rede ligar): para quem tem `purchases.write`, um aviso por semana com a contagem de vacinas com compra sugerida. A chave leva a semana ISO, então o aviso já visto volta na semana seguinte. Nenhum pedido é criado: o rascunho continua sendo feito por uma pessoa, na tela Sugestão de compra.

   **Outras duas de 23/12/2026** (ADR-0072, contratos 0.95.0, migração `20261227100000`), ligadas, para quem tem `applications.read`, só com o envio ao DATASUS ligado na unidade:
   - **envio ao DATASUS fora do prazo** e **envio ao DATASUS perto do prazo**: um aviso por unidade, com a contagem e o link da lista já filtrada. A chave leva o dia e o registro mais novo da contagem, então o aviso visto volta no dia seguinte ou quando outro registro entra.
5. **Sem dado pessoal:** o aviso traz a mensagem pronta do módulo (contagens, vacina, lote, número), a unidade, a gravidade, a data e o link da entidade. Nunca o nome de paciente.
6. **Desempenho:** a leitura roda os alertas dos módulos para uma unidade por vez.
   - O web pede ao abrir o sino e a cada 5 minutos com a aba visível.
   - Um teste de desempenho mede o p95 com a massa dos testes de estoque.

## Alternativas descartadas

- **Rotina gravando avisos:** ver o item 1.
- **Avisos por e-mail ou WhatsApp:** fora, pela decisão M14-4.

## Consequências

- **Um alerta novo num módulo** aparece no sino sem mudança na central.
- **Rotas:**
  - `GET /notifications`;
  - `POST /notifications/seen` (as chaves vistas, `Idempotency-Key`);
  - `GET` e `PUT /notification-settings`.
- **Matrizes:** as duas tabelas novas entram nas listas de limpeza e na matriz de RLS, e as rotas na matriz de isolamento.
- **Telas** numa tarefa do Codex: o sino na barra de cima, a lista dos avisos e a configuração das rotinas.
