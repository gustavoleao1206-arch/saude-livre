# T-0067 — Revisão do Claude (rodada 1, 04/12/2026)

**Parecer:** aprovada na rodada 1, com dois ajustes pequenos do Claude no `cep-lookup.tsx`. A base é a
`feature/claude-cep-endereco` (contratos 0.42.0, ADR-0039).

## O pedido

> "referente ao cadastro de enderecos inicie com o cep onde ao digitar aparece o endereco do cep"

O proprietário escolheu "BrasilAPI agora" e "os dois" (paciente e unidade). A API, os contratos, a fachada e a API
fictícia vieram antes. A T-0067 fez as telas.

## Escopo

`scope-guard --base feature/claude-cep-endereco`: 7 arquivos, todos no escopo de `.ai/scope/T-0067.json`.
- **Novos:** `features/addresses/cep-lookup.tsx` (o hook `useCepLookup` e o `CepLookupField`) e
  `tests/addresses/cep-lookup.test.tsx`.
- **Alterados:** `features/patients/form.tsx`, `features/admin/organization.tsx` e os testes de tela do paciente e da
  organização.

## O que foi aprovado

- **Um só comportamento nos dois cadastros.** O CEP é o primeiro campo do endereço; com 8 dígitos digitados (ou
  colados) pela pessoa, a tela consulta e preenche logradouro, bairro, cidade e UF.
- **Só a digitação consulta.** Abrir um cadastro com CEP salvo, o `setValue` e "Copiar o endereço do CNPJ" não
  consultam; a cópia também cancela a busca pendente.
- **Nada do que a pessoa digitou é apagado.** O campo recebe o valor do CEP se está vazio, se não foi mexido (o valor
  salvo ou o padrão, como a UF inicial da unidade) ou se ainda tem o que a consulta anterior pôs. Número e complemento
  nunca mudam. No CEP geral, o que a consulta anterior preencheu é limpo.
- **Resposta atrasada** é ignorada (contador de geração), inclusive quando o CEP volta ao original.
- **Foco:** vai para o Número (ou o Logradouro, no CEP geral) só se ainda estiver no CEP.
- **Acessibilidade:** a mensagem fica logo abaixo do CEP, com `role="status"`, `aria-live="polite"` e ligada ao campo
  por `aria-describedby` (junto com o erro de validação). Os erros usam `problemMessage` e o estilo de aviso; nada
  trava o envio.
- **LGPD:** o CEP só vai no corpo do POST, pela fachada; nada em console, storage ou URL (conferido no E2E).

## Ajustes do Claude (commit b5b8241)

1. "Fora do ar" e "limite" ficavam guardados na memória do formulário: digitar o mesmo CEP de novo mostrava o erro
   antigo sem consultar. Agora só o endereço e o "não existe" ficam guardados. Teste novo em
   `tests/addresses/cep-lookup.test.tsx`.
2. A resposta de um CEP que mudou por outro caminho (`setValue`, `reset`) deixava a busca marcada como pendente, e o
   mesmo CEP não seria mais consultado naquele formulário. Agora a busca termina antes de descartar a resposta.

## Verificação (executada)

- Testes de tela e da camada de dados do CEP: 4 arquivos, 89 testes, verdes.
- Relatório do Codex: lint, typecheck e a suíte do web (174 arquivos, 3.079 testes) verdes; Prettier ok.
- E2E com a API fictícia (Chromium): `cep-lookup.spec.ts`, `organization-receita.spec.ts` e `patients.spec.ts`, 21
  de 21, com axe e sem rolagem lateral a 375 px.
- API: unidade do provedor e do serviço (18), rota (7) e a matriz de isolamento (18) no `sl_integ_test`.
- O E2E de ponta a ponta do cadastro do paciente pelo CEP (`patients-real.spec.ts`) roda na verificação final.
