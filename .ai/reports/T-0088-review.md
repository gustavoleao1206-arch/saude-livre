# T-0088 — Revisão (Claude): a consulta de CPF preenche também a mãe, os telefones e o endereço

- **Parecer:** aprovada em 15/12/2026, com um ajuste do revisor.
- **Base:** ADR-0047, contratos 0.58.0. Branch `feature/codex-T-0088-cpf-preenche-contatos` (195ac544), integrada em
  `feature/claude-cpf-assertiva` (8c6ad432).
- **Escopo:** `node scripts/scope-guard.mjs --base a2331dfb --branch feature/codex-T-0088-cpf-preenche-contatos`:
  6 arquivos, todos no escopo de T-0088.

## O que foi revisado

- **`cpf-lookup.tsx`:**
  - comparação sem caixa, acento e espaços repetidos; o que é igual fica como foi digitado;
  - conflitos na ordem da tela (nome civil, nome social, data, mãe, telefone, WhatsApp, endereço);
  - "Mãe não declarada" vira conflito, e "Usar" desmarca a opção;
  - endereço em bloco: completa só os vazios quando o digitado bate, senão uma linha só no diálogo, e "Usar" troca os
    sete campos;
  - telefones pela mesma serialização da tela (`serializePhones`). Com a data em disputa e uma das datas de menor, os
    telefones esperam a escolha; menor não recebe telefone;
  - a mensagem monta a lista do que veio, com `Intl.ListFormat` em pt-BR.
- **`contact-fields.tsx`:**
  - `displayPhones` e `serializePhones` exportadas;
  - a comparação de número igual passa pelo `formatPhone`, para E.164 e máscara nacional baterem;
  - um `ref` (`useImperativeHandle`) devolve os dois campos visíveis, para a consulta comparar o que a pessoa vê.
- **`fields.tsx` e `form.tsx`:** só repassam o `ref` (página de cadastro e cadastro embutido na agenda).
- **Segurança e LGPD:** nada novo em `console`, storage ou URL. O E2E confere que nenhum CPF, nome, data, telefone ou
  endereço aparece em URL. A consulta continua mandando só `{ cpf }`.
- **Consulta do CEP:** não é disparada pelo preenchimento (`setValue` não a inicia). Conferido no teste de unidade e no
  E2E, que não vê nenhum `POST /addresses/cep-lookup`.

## Ajuste do revisor

- `useFound` virou `chooseFound`. O prefixo `use` é reservado a hooks, e o lint e o React Compiler tratariam a função
  como hook.

## Verificação

| Comando | Resultado |
|---|---|
| `pnpm --filter @sl/web lint` e `typecheck` (worktree do Codex, depois do ajuste) | sem erros |
| `vitest run tests/patients tests/appointments` | 14 arquivos, 405 testes, verdes |
| `cpf-lookup.test.tsx` (Codex) | 54 cenários, verdes |
| `playwright test e2e/cpf-lookup.spec.ts` (mocks, com axe; 375 e 1440 px) | 4/4 |
| Conferência visual a 375 px (diálogo com mãe, WhatsApp e endereço; mensagem; endereço preenchido) | sem rolagem lateral, linhas quebrando |

O E2E (`e2e/cpf-lookup.spec.ts`, do Claude) passou a conferir:
- a mãe, o telefone, o WhatsApp e os sete campos do endereço preenchidos;
- a mensagem nova;
- a consulta do CEP não chamada;
- o diálogo com a mãe, o WhatsApp e o endereço digitados, e o telefone vazio preenchido fora dele;
- "Manter" sem nenhuma parte do endereço da consulta, e "Usar" trocando tudo.
