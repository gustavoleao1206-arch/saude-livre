# Revisão da T-0011 (Claude): decisões 16 a 20 nas telas e no mock

**Parecer: aprovada na rodada 1 (13/11/2026).**

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard --branch`) | ✅ 12 arquivos, todos no escopo |
| Lint, tipos, prettier | ✅ |
| Vitest | ✅ 1.134 testes |
| E2E com mocks e axe (fora do sandbox, porta 3211) | ✅ admin, auth e stock: 98 de 98. Na primeira passada completa, 10 testes de `admin.spec` e `auth.spec` estouraram o tempo de 5 s (máquina carregada, 3 min de execução). A T-0011 não toca esses arquivos, e repetidos passaram. |

## Leitura dirigida
- **Decisão 18, cadeia de frio:**
  - selo "Aguardando confirmação de outra pessoa";
  - "Confirmar correção" só para quem tem `stock.quality.release` na unidade do equipamento e não registrou a correção; quem registrou vê a explicação;
  - a confirmação mostra quem e quando;
  - no mock, o alerta continua até a confirmação.
- **Decisão 17, saldo inicial:** o aviso aparece e o erro `stock.opening_closed` segue o caminho de erro de sempre. No mock, a segunda unidade da semente fica sem movimentos, para a tela continuar exercitável.
- **Decisão 16, bonificação:** teste do envio sem justificativa, com o erro no campo e o foco nele.
