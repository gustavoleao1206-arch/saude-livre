# Revisão da T-0025 (Claude): consulta de CPF no novo cadastro

**Parecer: aprovada (22/11/2026, rodada 1).** Mesclada no `develop`.

Atende ao pedido do proprietário (21/11): "na tela de novo cadastro o cpf vem primeiro". A API é a do ADR-0012, simulada até o contrato com o Serpro. A fachada `cpfLookup` é do Claude (`f399d8c`), e a rota fictícia dos E2E também (`525af60`).

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard`) | ✅ 9 arquivos, todos no escopo da T-0025 |
| `pnpm check --e2e` | ✅ contratos 177, web 1.864, API 1.007, E2E 215 de 215 |
| Sem consulta sozinha | ✅ o efeito só limpa o resultado quando CPF, data ou opção mudam; a consulta é só no clique |
| LGPD | ✅ CPF e resultado no estado do componente; nada em URL, console ou storage |

## Entregue

- **"Comece pelo CPF":** é a primeira seção do cadastro novo, com o CPF, a data de nascimento e o botão "Buscar dados do CPF".
- **Preenchimento:** nome civil e nome social. Se o nome digitado for diferente, a tela pergunta antes de substituir.
- **Avisos:** situação do CPF fora de "regular" e "consulta simulada".
- **Quando não dá:** "não conferem", indisponível e limite deixam o cadastro seguir à mão.
- **Edição:** sem mudança de ordem e sem consulta. "Ainda sem CPF" e "estrangeiro" escondem a consulta.

## Fica para depois

- **Adaptador do Serpro:** depende da contratação do Serpro pelo proprietário.
