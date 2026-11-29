# T-0043 — Revisão (Claude)

- **Tarefa:** os relatórios dos pacotes e a Demanda para compras como abas da tela Pacotes. Correção do proprietário de 28/11/2026, com print: "estes dois botoes tem que está dentro da aba PACOTES". Ela vale mais que a leitura da T-0041, que tinha levado os relatórios para Gestão › Relatórios.
- **Branch:** `feature/codex-T-0043-abas-relatorios-e-demanda`, a partir da `feature/claude-m12-relatorios` (`fc8f53d`).
- **Parecer:** **aprovada na rodada 1.** Codex `0abaa3d`; o E2E do Claude em `7586050`; merge `0486440`.

## Revisado

| Item | Resultado |
|---|---|
| Escopo | 13 arquivos, todos em `.ai/scope/T-0043.json`, depois da correção do glob (ver os ajustes) |
| Abas | Catálogo, Termo do pacote, **Relatórios** e Demanda para compras, nesta ordem. Mantêm o padrão da T-0041: `nav` com links, `aria-current="page"`, 44 px e foco visível |
| Permissões | As mesmas de antes da T-0041: <ul><li>Relatórios: `sales.read` ou `reports.read`;</li><li>Demanda: `stock.read`, `sales.read` ou `reports.read`.</li></ul>A Recepção e o Caixa (só `sales.read`) voltam a ver os relatórios dos pacotes |
| Sem `packages.read` | `/pacotes` vai para Relatórios, senão para a Demanda |
| Aba Relatórios | O relatório de antes da T-0041 (`GET /package-reports/summary`), restaurado de `a4025b4`, dentro da moldura. O atalho "Relatórios dos pacotes em Gestão › Relatórios" saiu |
| Exportação | Só com `reports.export`, pelo catálogo do M12: <ul><li>só nas unidades de `exportUnitIds`; senão desabilitada, com o motivo;</li><li>usa os filtros aplicados;</li><li>"Agrupar o arquivo por" (Pacote ou Vacina);</li><li>na Demanda, "Todas as minhas" usa as `unitIds` do catálogo;</li><li>sem clique duplo, com o aviso da auditoria e o erro do limite;</li><li>escondida se o catálogo falhar.</li></ul>`reportQueryParams` só roda quando há exportação; as regras do período (de 1 a 366 dias) são as mesmas nas duas telas, então a consulta da aba sempre passa nas regras do M12 |
| Gestão › Relatórios | <ul><li>Os cartões `packages` e `package-demand` levam às abas, com "Abre na tela Pacotes".</li><li>`/relatorios/pacotes` e `/relatorios/demanda-para-compras` redirecionam para as abas.</li><li>A impressão `/relatorios/{slug}/imprimir` continua.</li></ul> |
| API, contratos e permissões | Sem mudança |

## Ajustes do Claude
- **`.ai/scope/T-0043.json`** (`afd6f8d`): `[codigo]` literal no glob (`[[]codigo[]]`). O `matchesGlob` lia o colchete como classe de caracteres, e o guard recusava a página que a tarefa pedia. O Codex apontou isso e não editou a política.
- **`tests/admin/organization.test.tsx`** (`bc9d101`), fora da tarefa: o teste instável da T-0042 ("mostra o problema 99 e mantém o cartão anterior").
  - O nome do CNPJ também aparece na opção do filtro de CNPJ, e a tabela carrega depois.
  - Com a suíte inteira, o auxiliar achava a opção, fora da linha, e falhava.
  - Agora ele espera a linha da tabela. Passou 3 de 3 vezes isolado.
- **`e2e/packages-complete.spec.ts`:** as duas abas com `aria-current`, as duas tabelas, a exportação e o link de impressão, axe e largura, e os dois endereços antigos levando às abas.

## Testes (executados pelo Claude)
- **Web**, na worktree do Codex, sem o ajuste do teste instável: lint e tipos limpos; **2.270 de 2.271**. A falha foi o teste instável acima.
- **E2E com mocks no build de produção** (`CI=1`): **268 de 268**.
- **Web na branch do M12**, depois do merge e do ajuste do teste instável: lint e tipos limpos; **2.271 de 2.271**.
- **Ponta a ponta no build de produção** (`pnpm test:e2e:fullstack`, no `sl_m12_test`): **62 passaram e 1 foi instável**.
  - O instável é `commerce-real.spec.ts`, "nenhum dado pessoal nem chave PIX em URL". Ele passou na segunda tentativa.
  - É um falso positivo e não tem relação com a tarefa: o `_rsc` aleatório do Next saiu `Qkh9iq16Qf6vOCpf`, que contém "Cpf", e a expressão do teste ignora maiúsculas.
  - Correção sugerida, fora desta tarefa: ignorar o `_rsc`, como já faz o E2E dos relatórios.
