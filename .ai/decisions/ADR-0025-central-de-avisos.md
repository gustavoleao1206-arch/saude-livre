# ADR-0025 — Central de avisos (M14a)

- **Status:** proposto (29/11/2026, Fase B do M14; decisões M14-1 e M14-4 do proprietário). O número pode mudar na junção.
- **Contexto:**
  - cada módulo já calcula os seus alertas na hora, pelas permissões de quem pergunta: estoque (com a transferência), financeiro, vendas, pacotes e agenda;
  - não há um lugar único, e cada tela mostra só os seus;
  - o proprietário aprovou a central de avisos só dentro do sistema (o sino), sem e-mail, e as rotinas prontas com liga e desliga.

## Decisão

1. **Calcular na hora, sem tabela de avisos.** `GET /notifications?unitId` junta, numa leitura, os alertas que os módulos já calculam para a pessoa e a unidade (as mesmas funções das rotas de alertas, com o mesmo `auth`).
   - O que a pessoa não pode ver não entra, porque cada módulo já filtra pelas permissões.
   - O aviso some sozinho quando a causa acaba, porque é recalculado a cada leitura.
   - A proposta da Fase A, uma rotina a cada 15 minutos gravando os avisos, é descartada aqui. Ela duplicaria as regras de cada módulo numa versão "de sistema", sem a permissão de quem lê, e o aviso gravado poderia ficar velho.
2. **Identidade do aviso:** `chave = módulo:tipo:entidade` (por exemplo, `stock:transfer_to_receive:<id>`). É estável enquanto a causa existir.
3. **"Visto" por pessoa:** a única tabela nova é `notification_seen`, com `tenant_id`, `user_id`, `notification_key` e `seen_at`. Ela tem RLS forçado, é só de inclusão e cada pessoa lê só as próprias linhas.
   - O sino conta os não vistos.
   - As marcas de avisos que já sumiram são apagadas pela limpeza operacional que já existe, depois de 90 dias.
4. **Rotinas prontas (M14c):** `notification_settings`, por rede, com liga e desliga e o parâmetro de cada rotina do catálogo fixo da análise do M14 (seção 3.3). Elas viram filtros e prazos dessa mesma leitura (por exemplo, o lote perto do vencimento com N dias). Mudar a configuração pede permissão só de rede (Administrador), com auditoria.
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
