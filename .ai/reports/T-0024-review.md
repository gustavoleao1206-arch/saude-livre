# Revisão da T-0024 (Claude): telas do fiscal

**Parecer: aprovada (22/11/2026, rodada 1).** Mesclada no `develop`.

O proprietário disse "pode começar" para o M13 com o emissor simulado. A base é do Claude (`b4c7ff2`, ADR-0015, contratos 0.11.0):
- a configuração por CNPJ;
- a fila de NFS-e na venda paga, por gatilho;
- o processamento a cada 30 s;
- o emissor simulado;
- as rotas e as permissões.

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard`) | ✅ 23 arquivos, todos no escopo da T-0024 |
| `pnpm check --e2e` | ✅ contratos 177, web 1.845, API 1.007, E2E 215 de 215 |
| Páginas protegidas | ✅ as três páginas novas usam `requireSession` e `SessionSync` |
| Permissões | ✅ `/fiscal` com `fiscal.read`; ações com `fiscal.write`; configuração só com `fiscal.settings.manage` de rede |
| Pedido do Codex | ✅ `/fiscal` entrou em `SESSION_ROUTE_SEGMENTS` (arquivo do Claude, `e9e6c80`) |
| E2E com mocks | ✅ o fiscal entrou na API fictícia; `/fiscal` e `/fiscal/configuracao` entraram no teste de acessibilidade e de largura (claro e escuro, 375, 768 e 1440 px) |

## Entregue

- **`/fiscal`:** as notas da unidade, com filtros por situação, cursor, selo "Simulação — sem valor fiscal" e o botão Atualizar.
- **`/fiscal/[id]`:**
  - ISS, CBS e IBS com as alíquotas, a chave, as tentativas, a rejeição e o cancelamento;
  - reenviar a rejeitada e cancelar a autorizada, com motivo de 15 a 255 caracteres.
- **`/fiscal/configuracao`:**
  - um cartão por CNPJ;
  - emissão automática, inscrição, município, regime, serviço e alíquotas;
  - o certificado aparece como "em definição", sem envio de arquivo.
- **Venda:** a seção "Nota fiscal", com a nota válida, o link e o botão "Emitir nota".

## Fica para depois

- **F3:** o certificado A1 e o emissor nacional, primeiro em homologação. Na CI, a API sobe como produção e o emissor fica desligado: a nota fica "Na fila". A autorização é coberta pelos testes da API.
- **E2E de ponta a ponta do fiscal:** pela tela, com a API real. Os testes da API já cobrem o gatilho, a fila e o emissor simulado no banco real.
- **Cancelamento automático:** a nota se cancela sozinha na devolução da venda.
- **Nota da fatura da empresa cliente.**
- **F6:** a exportação contábil.
