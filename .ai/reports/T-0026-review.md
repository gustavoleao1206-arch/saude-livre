# Revisão da T-0026 (Claude): telas do CRM modo A

**Parecer: aprovada (27/11/2026, rodada 1).**
- **Integração:** feita na branch `feature/claude-m09-pacotes` (merge `e2901f9`, commit `bd308e7`).
- **Do Claude:** a rota `crm` na lista de sessão, o teste do menu, as rotas da API fictícia e o E2E vêm logo depois, no mesmo envio ao `develop`.

A sessão principal mandou seguir para a T-0026 depois de conferir a T-0027. A API do modo A é do Claude (ADR-0017; contratos 0.12.0, 22/11).

**Termo:** a lista de oportunidades só pode ser usada com o termo de histórico vacinal aprovado pelo jurídico (`.ai/legal/termo-historico-vacinal-minuta.md`).
- Sem termo publicado, ninguém autoriza e a lista fica vazia. A aba Oportunidades mostra isso em aviso fixo.
- Com termo publicado, a aba mostra o lembrete de só ofertar a quem autorizou.

## O que o Codex fez

- **`/crm`:**
  - as duas listas da unidade ativa ("Doses compradas" e "Oportunidades") e o filtro pela linha do cartão;
  - "carregar mais" e a data do cálculo;
  - **quem atende:** a própria pessoa ou o responsável legal, só com os canais autorizados;
  - **as doses:** "pode tomar desde"; a venda nas doses compradas e os preços nas oportunidades;
  - o último contato.
- **Registro do contato:**
  - canal, resultado e vacinas, sem texto livre ("A conversa não fica no sistema.");
  - "Não quer mais receber" pede confirmação e explica a finalidade que sai;
  - `crm.not_in_list` recarrega a lista.
- **`/crm/historico`:** do mais novo para o mais antigo, filtrado pela pessoa só pelo id (validado), com o selo "Autorização retirada".
- **Mock, auditoria e perfis:** o mock do CRM com as regras da API, os rótulos da auditoria e os perfis do mock com `crm.*`.

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard`) | ✅ Todos os arquivos no escopo da T-0026 |
| Prettier, lint, tipos e gitleaks | ✅ |
| Testes de componente do web | ✅ 2.020 (1.976 antes; os novos do Codex e o teste do menu ajustado) |
| E2E com mocks | ✅ 240 de 240; os do CRM são 7 de 7 (`e2e/crm.spec.ts`) |
| E2E de ponta a ponta | ✅ 60 de 60, com a API real, no banco próprio `sl_m09_test` (sem tocar no `sl_dev`). Ele rodou depois que a sessão principal reabriu o Docker Desktop, que estava fechado na primeira tentativa |
| Segurança e LGPD | ✅ Nenhum CPF, `dangerouslySetInnerHTML` nem `localStorage`. Só o id da pessoa vai na URL. Não há texto livre no contato. As páginas chamam `requireSession` e `SessionSync` |
| Acessibilidade e largura | ✅ axe sem violações e sem rolagem horizontal em 375, 768 e 1440 px, claro e escuro. Telas conferidas: as duas abas da lista, o diálogo de registro e o histórico |

**E2E do CRM, os casos:**
- larguras e temas;
- o registro pela Recepção:
  - "Não atendeu" fica na lista;
  - o menor é atendido pelo responsável, só pelo WhatsApp;
  - "Vai à unidade" sai da lista;
  - "Não quer mais receber" só grava com a confirmação;
- o histórico com o selo.

## Entregue pelo Claude nesta revisão

- **Rotas protegidas:** `src/lib/security/session-gate.ts` ganhou o segmento `crm`.
- **Teste do menu:** `src/components/shell/app-shell.test.tsx` agora espera o CRM como link, e não mais "Em breve". A expectativa de item desabilitado passou a ser "Relatórios". O ajuste foi forçado pela navegação nova.
- **API fictícia:** `e2e/support/fake-commerce-api.ts` ganhou as rotas do CRM sobre o mock da T-0026.
- **E2E:** `e2e/crm.spec.ts` (7 casos).

## Observações sem bloqueio

- **Termo no mock:** o mock de pacientes nasce com o termo de "Ofertas pelo histórico vacinal" já publicado. Por isso o E2E com mocks mostra o lembrete de uso. O aviso sem termo, que é o caso real até o jurídico aprovar, está nos testes de componente.
- **Dado real:** a semente real (`seed-patients`) deixa esse termo em rascunho, como deve ser.
