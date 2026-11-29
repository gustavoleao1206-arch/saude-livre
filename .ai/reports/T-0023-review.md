# Revisão da T-0023 (Claude): doses de outro local e situação vacinal

**Parecer: aprovada (22/11/2026, rodada 1).** Mesclada no `develop`.

O pedido do proprietário foi o cartão como "registro das vacinas que o cliente já tomou e o que poderemos oferecer no chatbot", com o "pode seguir" para as partes 1 e 2. A base é do Claude (`dfe30bf`, ADR-0014, contratos 0.10.0):
- a tabela `external_doses`;
- o campo `vaccines.also_covers`;
- a regra `vaccinationStatus`;
- a rota `GET /patients/:id/vaccination-record`.

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard`) | ✅ 17 arquivos, todos no escopo da T-0023 |
| `pnpm check --e2e` (Prettier, lint, tipos, OpenAPI, segredos, auditoria) | ✅ |
| Vitest | ✅ contratos 177, web 1.818, API 995 |
| E2E com mocks e axe | ✅ 215 de 215 |
| Regra | ✅ a tela mostra a situação vacinal que vem da API e encaixa as doses pelos contratos; nenhuma regra de calendário na tela |
| Datas | ✅ a data da dose de outro local é civil (sem fuso); a da aplicação da rede, no fuso da unidade |
| Permissão | ✅ registrar e anular só com `applications.write` na unidade ativa |
| LGPD | ✅ nada em storage, console ou URL; o cartão carrega ao abrir a aba e depois de cada mudança |

## Entregue

- **Leitura:** a aba lê o cartão inteiro (`record`). Atualizar, registrar, anular e estornar leem de novo.
- **Doses de outro local no cartão:** selo "Outro local", fabricante e lote quando houver, e "Outro local · nome do local" na assinatura. Anuladas saem do cartão.
- **Registro em diálogo:**
  - vacina do catálogo (com busca) ou fora dele, com a linha do cartão;
  - dose e data (até hoje);
  - local e nome do local;
  - lote e fabricante;
  - origem da informação.
- **Lista "Doses de outro local":** com a anulação por motivo.
- **Situação vacinal:** "Pode tomar agora" e "Próximas doses", com notas, o aviso e a versão das regras. Fica fora da impressão.
- **Catálogo:** "Também conta para" (vacinas combinadas).

## Fica para depois

- **Responsável técnico:** a validação das regras da situação vacinal (ADR-0014), junto com a triagem e as linhas do cartão.
- **Chatbot (M11):** decisões C1–C8 (`.ai/architecture/M11-chatbot.md`).
