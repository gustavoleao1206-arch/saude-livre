# T-0088 — Consulta de CPF: mãe, contatos e endereço

## Entrega

Implementado o preenchimento dos campos adicionais de contratos 0.58.0, com comparação normalizada, confirmação única dos conflitos e preservação dos valores digitados equivalentes. Alterações deixadas na worktree, sem commits, dependências novas ou acesso a serviços externos.

## Arquivos alterados

- `apps/web/src/features/patients/cpf-lookup.tsx`
  - Ajuda e mensagens de sucesso atualizadas, com lista dos dados presentes na resposta, aviso de conferência, data ausente e contatos de menor.
  - Comparação textual sem diferença de caixa, acentos ou espaços; valores equivalentes mantêm a grafia digitada. Datas continuam comparadas em ISO.
  - Nome da mãe incluído, inclusive o conflito com “Mãe não declarada”.
  - Telefone e WhatsApp comparados separadamente, com formatação de contratos e gravação conjunta pela função compartilhada.
  - Endereço comparado como bloco: completa somente vazios quando compatível; se houver diferença, mantém ou troca os sete campos juntos. CEP formatado por `C.formatCep`, sem disparar busca de CEP.
  - Conflitos na ordem solicitada; linhas longas podem quebrar inclusive dentro de palavras. Título, descrição, status e retorno de foco preservados.
- `apps/web/src/features/patients/contact-fields.tsx`
  - Exportadas as funções puras existentes de projeção e serialização.
  - A deduplicação reconhece também o mesmo número brasileiro em E.164 e no formato nacional, mantendo um item com WhatsApp.
  - Referência de leitura dos contatos visíveis, sem persistência adicional nem mudança no contrato do formulário.
- `apps/web/src/features/patients/fields.tsx`
  - Encaminha a referência opcional dos contatos da pessoa principal.
- `apps/web/src/features/patients/form.tsx`
  - Liga a referência de leitura dos contatos à consulta do CPF e aos campos, também no cadastro embutido da agenda.
- `apps/web/tests/patients/cpf-lookup.test.tsx`
  - Fixtures compatíveis com 0.58.0 e expectativas de mensagens/grafia atualizadas.
  - Cobertura de preenchimento completo e CPF 001, mãe divergente/não declarada, contatos divergentes/equivalentes/deduplicados, endereço compatível ou conflitante, consulta de CEP não disparada, menor, escolha da data, resposta atrasada e cadastro embutido.
  - Verificação da lista final de telefones no envio, ordem das linhas, descrição acessível, escolhas pelo teclado e retorno de foco.
  - O arquivo termina com 54 cenários executáveis (incluindo parametrizados).
- `.ai/handoffs/T-0088-codex.md`: este relatório.

Não foi necessário alterar os testes de telas de pacientes ou agenda.

## Decisões de interface

- A projeção padrão de uma lista com um único WhatsApp mostra o número nos dois campos. Porém, durante a digitação, o rascunho de `ContactFields` pode manter Telefone vazio. A referência de leitura permite comparar exatamente os campos visíveis nesse caso, sem duplicar a serialização nem criar campos novos no payload.
- Telefones só são aplicados antes do diálogo quando as datas possíveis não indicam menor. Se o nascimento está em conflito e alguma opção indica menor, a aplicação fica adiada até a escolha. “Usar” avalia a data da consulta; “Manter” avalia a data digitada e completa apenas contatos vazios se for adulto. Dados de contato já digitados não são apagados para menor.
- Os conflitos de telefone correspondem à data que ficará ao usar a consulta; se essa data indica menor, não são exibidos.
- “Manter o que digitei” conserva a frase pedida; quando a data mantida indica menor e a resposta contém telefones, acrescenta o aviso dos responsáveis.
- Valores de endereço nulos viram campos vazios; a UF usa `null`, como o select existente, exibindo a opção vazia.
- Mensagens enumeram os dados trazidos mesmo quando equivalentes aos digitados. O nome social não acrescenta um item à enumeração especificada.
- Não foram alteradas regras de validação, autorização, consulta de CEP ou fluxo de salvamento.

## Validação executada

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, sem erros. |
| `pnpm --filter @sl/web typecheck` | Aprovado. As fixtures que inicialmente não tinham os três novos campos foram corrigidas. |
| `pnpm --filter @sl/web test` | Aprovado: 212 arquivos, 3.678 testes. Inclui as suítes de telas de pacientes e agenda. |
| `pnpm --filter @sl/web exec vitest run tests/patients/cpf-lookup.test.tsx tests/patients/contact-fields.test.tsx` | Aprovado após os dois últimos cenários adicionados: 2 arquivos, 73 testes (54 da consulta e 19 de contatos). |
| `pnpm exec prettier --check "apps/web/src/features/patients/**" "apps/web/tests/patients/**" "apps/web/tests/appointments/**"` | Aprovado. |
| `git diff --check` | Aprovado. |
| Scope guard com lista explícita dos seis arquivos da entrega e branch de T-0088 | Aprovado. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado antes dos testes: servidor Next não conseguiu escutar `0.0.0.0:3200` (`listen EPERM`). A tentativa de autorização para repetir fora do sandbox retornou `approval request failed`; não houve execução fora do sandbox. |

O Vitest emitiu avisos existentes sobre `vite-tsconfig-paths` e `HTMLCanvasElement.getContext` no jsdom, sem falhas. A rodada completa antecede os dois últimos testes acrescentados; a rodada focalizada valida ambos junto com todos os demais casos da consulta e de contatos.

Logs locais: `/tmp/T-0088-vitest.log`, `/tmp/T-0088-focused.log` e `/tmp/T-0088-e2e.log`.

## Solicitações ao Claude

- Atualizar as expectativas antigas de sucesso em `apps/web/e2e/cpf-lookup.spec.ts:69` e `:77`; ainda esperam “Nome e data de nascimento preenchidos pela consulta…”.
- Ampliar/rodar os E2E dos novos dados, conflitos e cadastro na agenda, incluindo axe e viewport de 375 px com endereço longo. Esses arquivos não foram modificados.
- Fazer a revisão visual em navegador: a quebra das linhas foi implementada, mas a ausência de rolagem lateral em 375 px não foi comprovada por execução de navegador nesta entrega.
- Nenhuma lacuna encontrada na fachada, nos mocks ou nos contratos. Nenhuma dependência solicitada.
