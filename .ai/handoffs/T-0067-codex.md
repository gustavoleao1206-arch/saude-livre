# T-0067 — Consulta do CEP nos cadastros de paciente e unidade

## O que mudou

- `apps/web/src/features/addresses/cep-lookup.tsx`: hook e campo compartilhados para consulta, máscara, mensagens acessíveis, preservação de edição manual e foco condicional.
- `apps/web/src/features/patients/form.tsx`: integração no primeiro campo do endereço opcional.
- `apps/web/src/features/admin/organization.tsx`: integração na criação e edição da unidade; preservados o rótulo “CEP (opcional)” e os campos cidade/UF exigidos pelo contrato. A cópia do CNPJ invalida consultas pendentes, inclusive para o mesmo CEP.
- Testes em `tests/addresses/cep-lookup.test.tsx`, `tests/patients/screens.test.tsx` e `tests/admin/organization.test.tsx`: digitação/colagem, limite de oito dígitos, preenchimento e salvamento, edição manual, valores salvos/padrão, CEP geral, erros, retry no blur, cache, respostas atrasadas, sessão, foco, cópia do CNPJ e associação acessível do status.

## Decisões

- Apenas o `onChange` da pessoa inicia uma consulta. Não há efeito observando o CEP para disparar buscas: abrir edição e preencher por `setValue` não consultam.
- Resultados ficam em memória somente durante a vida do formulário e da sessão; repetir um CEP usa o resultado já recebido. Somente indisponibilidade habilita nova tentativa no blur. Copiar o CNPJ encerra essa elegibilidade.
- Contador de geração descarta respostas após mudança do CEP, cópia do CNPJ, troca de sessão ou desmontagem. A fachada é recriada com `useMemo([session])`.
- Valores recebidos são aplicados com `shouldDirty` e `shouldValidate` nos quatro campos permitidos. Valores nulos limpam somente o que a consulta ainda controla. Número e complemento não são alterados.
- O foco só muda quando o CEP ainda está ativo; CEP geral leva a Logradouro, os demais a Número.
- O status fica imediatamente abaixo do CEP, com `role="status"`, `aria-live="polite"` e `aria-describedby` composto com eventual erro de validação. Erros usam `problemMessage` e os tokens de aviso existentes, sem impedir envio manual.
- Os campos da unidade são compostos pelo `children` existente do `ContractForm`, sem alterar `components/shared.tsx`, fora do escopo. Nenhuma dependência, fachada, mock, contrato ou E2E foi alterado.
- Usados `min-w-0` e quebra de texto no status, sem largura fixa; a confirmação visual em 375 px depende do navegador (ver pendência).
- Lidos os guias locais do Next.js 16 sobre `use client` e Server/Client Components antes da implementação. Nenhuma alteração de layout raiz, CSP, autenticação ou autorização.

## Validação

| Comando/verificação | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0, sem erros e sem avisos. |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0. |
| `pnpm --filter @sl/web test` | Aprovado: 174 arquivos, 3.079 testes, saída 0 (108,06 s). |
| `pnpm --filter @sl/web test tests/addresses/cep-lookup.test.tsx tests/admin/organization.test.tsx tests/patients/screens.test.tsx` | Aprovado: 3 arquivos, 84 testes. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado pelo sandbox antes de iniciar os testes: `listen EPERM` na porta 3200. |
| `git diff --check` | Aprovado. |
| Conferência dos arquivos modificados/novos contra `.ai/scope/T-0067.json` | Sete arquivos permitidos; nenhuma violação. |

O JSDOM emite aviso de `HTMLCanvasElement.getContext()` nos testes de acessibilidade existentes; não calcula layout nem contraste. O teste axe estrutural da organização está entre os testes executados. Não se declara revisão visual em 375 px concluída.

## Para o Claude

- Executar os E2E e revisar visualmente os dois cadastros, especialmente em 375 px (ausência de corte/rolagem lateral), teclado, foco, estados de busca/erro e tema.
- A tentativa local `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` foi bloqueada pelo sandbox: `listen EPERM: operation not permitted 0.0.0.0:3200`. O servidor não iniciou; nenhum resultado E2E ou visual é declarado aprovado.
- Nenhuma solicitação de mudança no backend, fachada, mocks, contratos ou dependências.

Alterações deixadas na worktree, sem commit e sem acesso a serviços externos.
