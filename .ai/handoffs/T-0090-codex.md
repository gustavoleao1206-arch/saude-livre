# T-0090 — Configuração fiscal, prévia e retrato

## Entrega

Implementação frontend dos contratos 0.60.0 e ADR-0049, seções 4.1–4.8. Alterações deixadas na worktree, sem commit, sem novas dependências e sem acesso à rede externa. Fachadas, mocks, contratos, componentes compartilhados e E2E não foram editados.

## Arquivo por arquivo

| Arquivo | Alteração |
| --- | --- |
| `apps/web/src/features/fiscal/settings.tsx` | Painel de diagnóstico por CNPJ; seleção do estabelecimento; 11 abas na ordem solicitada; URL com `aba` e identificador `cnpj`; formulário compartilhado com versão, validação dos contratos, contagem de erros por aba, abertura e foco no primeiro campo inválido; confirmação de descarte ao trocar CNPJ; confirmação e autoria após salvar. Campos de estabelecimento, ISS, IBPT, DPS e integrações. |
| `apps/web/src/features/fiscal/national-settings.tsx` | Campos exclusivos da aba NFS-e, dicas acessíveis, aviso permanente sobre produção e valores iniciais com percentuais em pt-BR. Removido o preenchimento sugerido de cIndOp: o código é informado pelo administrador. |
| `apps/web/src/features/fiscal/config-controls.tsx` | Controles de interruptor e dígitos, máscara do CNAE, ajuda via tooltip em botão, autoria/data/hora e auxiliares de entrada decimal. |
| `apps/web/src/features/fiscal/config-panels.tsx` | Definição das 11 abas, indicadores e links do diagnóstico, sequências e histórico de DPS; histórico fiscal com permissão de auditoria, quatro consultas por entidade, cursores independentes e ordenação conjunta. Resumos identificam os campos conhecidos alterados. |
| `apps/web/src/features/fiscal/description-settings.tsx` | Editor dos modelos por CNPJ; confirmação de dados pessoais; botões para inserir variáveis no cursor; validação em tempo real; avisos de campos desligados; agrupamento; restauração sem persistir; gravação versionada e recarga após conflito. Prévia ao vivo usa exclusivamente o motor dos contratos e exemplos fictícios fixos, com CPF mascarado. |
| `apps/web/src/features/fiscal/tax-rules.tsx` | Tabelas de regras da rede, cadastro de alíquota e classificação com esquemas dos contratos, preenchimentos de 2026 sem gravação automática, revogação com motivo e apresentação das recusas da API. Simulação pela regra vigente no fuso da unidade e classificação selecionada. Bloco recolhido das alíquotas fixas, com ação explícita para salvar pelo formulário compartilhado. |
| `apps/web/src/features/fiscal/note-content.tsx` | Componentes compartilhados de linhas e tributos; carregamento do retrato imutável, descrição, informações complementares, modo, data e estado nulo da fila. |
| `apps/web/src/features/fiscal/sale-preview.tsx` | Diálogo amplo da prévia, marca fixa sem valor fiscal, ambiente, prestador/tomador/unidade, linhas, totais, tributos, DPS não reservada e conferência. Revalidação anunciada, link de edição conforme permissão e confirmação antes de enfileirar. |
| `apps/web/src/features/fiscal/sale-section.tsx` | Entrada da prévia para venda confirmada com leitura fiscal. Emissão manual passa pelo fluxo de prévia e confirmação. Preservadas a consulta das notas válidas/canceladas e a atualização da seção. |
| `apps/web/src/features/fiscal/detail.tsx` | Acrescentada a seção “O que a nota descreveu”, atualizada quando a situação/tentativas da nota mudam. |
| `apps/web/tests/fiscal/configuration-screens.test.tsx` | 14 testes novos cobrindo diagnóstico, ordem/URL/teclado das abas, erros e campos compartilhados, descarte ao trocar CNPJ, descrição/LGPD/cursor/restauração/conflito, regras/simulação/sobreposição/revogação, DPS, integração municipal, auditoria, prévia/permissões/enfileiramento e retrato. |
| `apps/web/tests/fiscal/screens.test.tsx` | Adaptação dos fluxos existentes à seleção das abas e à emissão pela prévia com confirmação. |
| `apps/web/tests/fiscal/national-screens.test.tsx` | Adaptação dos testes existentes à aba de certificado/NFS-e/IBPT, aviso de produção e entrada manual do indicador de operação. |
| `.ai/handoffs/T-0090-codex.md` | Este relatório. |

## Decisões de interface

- Abas Radix com navegação por setas, seleção anunciada e rolagem horizontal limitada ao próprio cabeçalho. Os quadros de tabelas também têm rolagem própria; não foi introduzida largura mínima na página.
- A aba fica no histórico nativo do navegador, integrado ao Next.js. A URL contém somente o nome da aba e o identificador do CNPJ. Foi lida a documentação local do Next.js 16 sobre parâmetros de busca e navegação com History API.
- As seis abas de configuração compartilham o mesmo formulário/RHF. Seus campos permanecem montados, escondidos quando inativos. O botão “Salvar configuração” fica no rodapé aderente da área, somente nessas abas.
- Descrição usa rascunho próprio preservado entre abas. Salvar a configuração compartilhada não desmonta o editor de descrição. Trocar CNPJ com alterações na configuração ou descrição pede confirmação.
- A prévia fictícia da descrição fica ao lado em telas largas e abaixo em telas pequenas. Os dados de paciente ficam em grupo separado, com confirmação individual para ligar cada campo.
- Certificado, descrição, regras, diagnóstico e histórico têm seus fluxos independentes. Salvar configuração, descrição, certificado ou regras recarrega o diagnóstico.
- O diálogo da venda ocupa a altura da tela no celular; o aviso de prévia fica aderente no topo. Linhas e tributos são reutilizados no retrato para manter a leitura consistente.
- Não se define alíquota, código ou série fiscal novos automaticamente. Os dois preenchimentos de 2026 só alteram o formulário do diálogo. A produção continua sujeita à trava e às recusas do servidor.

## Validação executada

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, código 0, sem erros ou avisos na execução final. |
| `pnpm --filter @sl/web typecheck` | Aprovado, código 0; geração de tipos Next.js e TypeScript. |
| `pnpm --filter @sl/web test` | Aprovado na execução final: **214 arquivos, 3.711 testes**. |
| `pnpm exec prettier --check "apps/web/src/features/fiscal/**" "apps/web/src/app/(app)/fiscal/**" "apps/web/tests/fiscal/**"` | O padrão literal `(app)` não foi resolvido pelo glob do Prettier: código 2. Os arquivos encontrados estavam formatados. Reexecutado com os parênteses escapados, abaixo. |
| `pnpm exec prettier --check 'apps/web/src/features/fiscal/**' 'apps/web/src/app/\(app\)/fiscal/**' 'apps/web/tests/fiscal/**'` | Aprovado, código 0, incluindo as rotas fiscais. |
| `git diff --check` | Aprovado. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | **Não executou os testes:** o servidor não iniciou, com `listen EPERM: operation not permitted 0.0.0.0:3200`. A tentativa de solicitar execução fora do sandbox retornou `approval request failed`, sem executar o comando. |

A suíte Vitest emite avisos existentes sobre `HTMLCanvasElement.getContext()` no jsdom e detecção do plugin de caminhos do Vite. Não houve teste reprovado na execução final; nenhuma dependência foi adicionada para suprimir esses avisos.

A simulação de regressão foi verificada na tela: nota de R$ 580,00, ISS de 3%, base de R$ 562,60, CBS de R$ 2,03, IBS estadual de R$ 0,23 e total IBS/CBS de R$ 2,26.

## Para o Claude

1. Executar os E2E fora do sandbox. Os testes E2E existentes não foram alterados; os fluxos fiscais que procuravam campos diretamente ou clicavam no antigo “Emitir nota” podem precisar de adaptação às abas e à prévia.
2. Fazer a revisão visual no navegador, especialmente em 375 px: rolagem das abas/tabelas, rodapé aderente, diálogo de prévia, foco visível e contraste. A estrutura responsiva foi implementada, mas não houve medição visual real por causa do impedimento de iniciar o servidor local.
3. O mock fiscal não registra suas mutações no histórico do mock de administração. Por isso, a cobertura da lista de auditoria fornece uma resposta tipada à fachada `listAuditEvents` no teste; a interface usa a fachada de administração normalmente. Se for necessário validar a auditoria fiscal de ponta a ponta no modo fictício, conectar esses eventos é trabalho do Claude.
4. Nenhuma lacuna de contrato/fachada impediu as telas. Nenhuma solicitação de dependência ou alteração de backend.
