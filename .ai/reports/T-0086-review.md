# T-0086 — Revisão do Claude

**Parecer: aprovada, com dois ajustes do revisor.** Consulta do CPF só pelo CPF no cadastro novo (ADR-0046, contratos
0.56.0): o botão funciona só com o CPF, o nome e a data de nascimento vêm preenchidos, e o que diverge do que a pessoa
digitou só muda com a escolha dela.

## O que foi conferido

- **Escopo:** `node scripts/scope-guard.mjs --branch feature/codex-T-0086-cpf-so-pelo-cpf --base 15bc8420` → 4 arquivos
  (`features/patients/cpf-lookup.tsx`, `features/patients/form.tsx`, `tests/patients/cpf-lookup.test.tsx` e o
  relatório), todos no escopo da T-0086. O `form.tsx` só foi tocado no ajuste do revisor.
- **Só o CPF sai da tela:** a validação do botão e o envio usam `PatientCpfLookupRequestSchema.safeParse({ cpf })`; o
  corpo é exatamente `{ cpf }` (teste de unidade e E2E conferem o corpo, e o E2E confere que nenhum endereço pedido
  leva o CPF).
- **Preenchimento e conflitos:** campos vazios ou iguais são preenchidos na hora; os que divergem (nome civil, nome
  social, data) aparecem lado a lado em "Usar os dados da consulta?", com a data em dd/mm/aaaa. "Manter o que digitei"
  (foco inicial), Escape e Fechar mantêm o digitado e avisam em `role="status"`; "Usar os dados da consulta" troca só os
  campos em conflito. A comparação ignora espaços nas pontas.
- **Data obrigatória:** a data continua editável e marcada como obrigatória onde já era. A consulta sem data avisa
  "Nome preenchido pela consulta. A data de nascimento não veio: preencha à mão."
- **Invalidação:** mudar a data não desfaz a consulta; CPF, "Ainda sem CPF", documento estrangeiro e o reset desfazem o
  resultado, o diálogo e as respostas atrasadas (o `request.id` continua protegendo contra resposta de CPF antigo).
- **Textos:** os da especificação, conferidos um a um (ajuda, sucesso, sem data, diálogo, manter, não encontrado,
  fora do ar, limite). O aviso "Consulta simulada" e o da situação cadastral continuam.
- **LGPD e segurança:** nenhum `console`, storage, `fetch` direto ou dado na URL; a resposta vive só no estado do
  componente; os testes usam CPFs fictícios (52998224725, 00000000191, 99900000188, 11111111111). Nenhum pacote novo.
- **Acessibilidade:** diálogo com título e descrição ligados, botões com nomes distintos e altura mínima de 44 px,
  quebra de texto, foco que volta ao botão da consulta ao fechar; mensagens em `role="status"` e `role="alert"`.

## Ajustes do revisor

1. **A data do paciente é conferida antes de enviar.** O Codex apontou, com razão, que o prompt dizia que o esquema do
   contrato exigia a data, mas quem exige é a regra da API (`patient-rules.ts`, "Informe a data de nascimento do
   paciente"). A tela só recebia o erro depois da busca de duplicados e do `create`. Em `form.tsx` (`check`), a mesma
   regra agora vale antes do envio, com a mesma mensagem e o mesmo alcance da API: no cadastro novo sempre, e na edição
   só quando a data ou o papel mudam (um cadastro antigo sem data continua podendo ser alterado em outros campos). Não é
   regra nova: é a da API, conferida mais cedo. O teste do Codex que esperava isso passou a passar.
2. **Foco ao fechar o diálogo:** a limpeza do efeito lia `lookupButton.current` (aviso do `react-hooks/exhaustive-deps`);
   agora guarda o botão numa variável dentro do efeito. O comportamento é o mesmo (28/28).

## Verificação (saídas desta revisão)

- `pnpm --filter @sl/web lint`: sem erros nem avisos.
- `pnpm --filter @sl/web typecheck`: exit 0.
- `vitest run tests/patients tests/appointments`: **379/379** (14 arquivos), com os testes das telas de pacientes e da
  agenda sem alteração.
- `vitest run tests/patients/cpf-lookup.test.tsx`: **28/28**.
- `prettier --check` nos arquivos da tarefa: OK.
- E2E com mocks `e2e/cpf-lookup.spec.ts` (Claude, fora do sandbox, `WEB_PORT=3460`): **4/4** — 375 e 1440 px (preenche,
  corpo só com o CPF, nenhum CPF em endereço, axe sem violações, sem rolagem lateral), conflito (manter e usar), não
  encontrado e fora do ar.
- O E2E do Codex não abriu a porta (`listen EPERM` no sandbox), como nas tarefas anteriores.

## Observações (não bloqueiam)

- A falha que o Codex viu em `tests/stock/attachments-files.test.tsx` ("limite de cinco…") é de outra área e não vem
  desta tarefa: o segundo `resetSuppliesStore()` limpava o relógio da API fictícia, e desde 13/12 o descarte de 11/12
  ficava antes do movimento gerado na data de hoje. Corrigido só no teste, numa linha (commit `21f37da5`), para a CI da
  `develop` não ficar vermelha.
