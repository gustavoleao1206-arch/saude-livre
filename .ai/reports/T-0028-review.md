# Revisão da T-0028 (Claude): telas da agenda do M07a

**Parecer: aprovada (24/11/2026, rodada 3).** Mesclada no `develop` (merge `62b829f`, commit `74f3c37`). Os E2E e a API fictícia, que são do Claude, estão em `d2df2fc`.

O proprietário escolheu "Seguir agora" para estas telas em 24/11. A API do M07a é do Claude (ADR-0018 e ADR-0019; contratos 0.13.0, 23/11).

## Rodadas

| Rodada | O que o Codex fez | O que a revisão achou |
|---|---|---|
| 1 | As cinco telas: agenda do dia e da semana, novo agendamento, detalhe com chegada, falta, remarcação, cancelamento, contato e venda na chegada, pendências e grade com exceções. Também os cartões do painel, o selo do lote reservado na aplicação, os rótulos de auditoria e o mock | **Bloqueava o aceite:** a fila de aplicação só lia os direitos `pending`. Depois do agendamento ou da venda na chegada, a dose (`scheduled`/`reserved`) sumia da sala de vacina, e o link "Aplicar" não abria nada. Os perfis do mock de sessão também não tinham `appointments.manage`/`settings`. O erro era do prompt, que dizia que a fila já lia o `entitlementId`. |
| 2 | A fila em três grupos (reservadas, agendadas e pendentes), aberta pelo `?entitlementId=` (só o UUID, validado), que sai da URL ao fechar. O mock de aplicações consome a reserva, e os perfis passaram a espelhar `system-roles.ts` | O E2E com o navegador achou a trilha "Agenda › Agenda" na tela da Agenda, com o aviso de chave repetida do React |
| 3 | A trilha da Agenda virou "Início › Agenda", com teste | — |

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard`) | ✅ 34 arquivos, todos no escopo da T-0028. O escopo foi ampliado na rodada 2 com a fila, a página e o mock de aplicações e o mock de sessão |
| Contratos, Prettier, lint, tipos, OpenAPI em dia, gitleaks, auditoria | ✅ |
| Testes | ✅ contratos 188, API 1.077 (2 pulados) e web 1.911 (1.864 antes; 47 novos do Codex) |
| E2E com mocks | ✅ 225 casos: 215 antigos e os 10 novos da agenda. Na primeira rodada, 224 de 225 passaram: só falhou `design-system.spec.ts`, que esperava o aviso "Agendamentos (M07) … for implantado" no painel e foi atualizado. Depois da rodada 3, agenda e painel deram 36 de 36, sem o aviso de chave repetida |
| E2E de ponta a ponta | ✅ 60 de 60 no `sl_test`: os 56 de antes e os 4 do `appointments-real.spec.ts` |
| Segurança e LGPD | ✅ Só o UUID do direito vai na URL, e o E2E de ponta a ponta confere que não sai nome nem CPF. O painel mostra só contagens. O contato não tem texto livre. A mensagem simulada traz "Simulação — nada foi enviado". As permissões dos botões são só de interface; quem decide é a API |
| Acessibilidade e largura | ✅ axe sem violações e sem rolagem horizontal em 375, 768 e 1440 px, claro e escuro, na agenda, novo agendamento, pendências, grade e detalhe |

## Entregue pelo Claude nesta revisão

- `e2e/support/fake-appointments-api.ts`: as rotas da agenda sobre o mock da T-0028, uma massa por mundo, com a grade aberta das 0h às 23h30 e um agendamento de hoje.
- `e2e/appointments.spec.ts`:
  - axe e largura nas telas da agenda;
  - a Recepção registra a chegada;
  - as pendências mostram o aviso do envio simulado;
  - o Gerente muda as vagas e cria e remove uma exceção;
  - o Aplicador só vê a agenda.
- `e2e/appointments-real.spec.ts` (projeto `fullstack-appointments`, depois das aplicações):
  - pela tela, agenda a dose vendida no próximo horário de hoje, e a reserva sai na hora;
  - registra a chegada;
  - o link "Aplicar" abre a aplicação daquela dose, e a API devolve o lote reservado primeiro.

## Fica de fora

- **Sugestão da próxima dose para a Recepção** (resolvida em 27/11/2026 pela T-0031 e pelos contratos 0.13.2): a Recepção não tem `applications.read`, e a sugestão do cartão de vacinas só aparece para quem lê as aplicações. A solução foi a leitura própria `GET /appointments/next-doses`, com `appointments.manage` e sem o cartão inteiro.
- **Mocks separados:** o mock da agenda não se liga aos de pacientes, vendas e aplicações. Por isso o fluxo que cruza os módulos só é testado de ponta a ponta.
- **Aplicação concluída a partir da agenda no E2E:** o teste de ponta a ponta para no fluxo aberto. A aplicação no lote reservado já é coberta pelos testes da API e pelos de componente.
- **Fora da T-0028:** a contratação do WhatsApp oficial e o M07b (domicílio), que espera a conferência do RT.
