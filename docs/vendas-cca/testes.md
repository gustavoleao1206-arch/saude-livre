# Testes, resultados e limites da validação

[Visão geral e preservação](./README.md) · [Comparação visual](./telas/index.html) · [Regras operacionais](./regras-venda.md) · [Condições de integração](./integracoes.md)

## Como foi testado

O ensaio local de 17/12/2026 usou a revisão anterior separada, a árvore em desenvolvimento, PostgreSQL 18.6, servidores da aplicação em loopback e bases descartáveis. Não houve cópia do banco de clientes. O contrato, o backend, a interface e os navegadores foram testados separadamente e em conjunto. Os testes dos conectores usam respostas controladas, inclusive perda de resposta e repetição. A integração com o banco e os saldos desses ensaios foram reais dentro do ambiente local.

| Verificação | Resultado local |
| --- | --- |
| `pnpm install --offline --frozen-lockfile` e `pnpm --filter @sl/contracts build` | Dependências instaladas e contratos compilados sem alterar o arquivo de versões |
| `pnpm --filter @sl/api exec prisma validate` e `prisma migrate status` | Esquema válido e 154 migrações aplicadas na restauração final |
| `pnpm --filter @sl/api db:deploy` | Quatro novas migrações depois das 150 anteriores na restauração. Bases independentes para os testes |
| `pnpm contracts:openapi` | Dois ciclos de geração com o mesmo SHA-256 para JSON e tipos gerados |
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `git diff --check` | Aprovados |
| `pnpm --filter @sl/contracts test` | 480 de 480 em 35 arquivos |
| `pnpm --filter @sl/web test --maxWorkers=3` | 3.777 de 3.777 em 218 arquivos |
| `pnpm --filter @sl/api test --shard=N/4`, N de 1 a 4 | 1.919 aprovados em 171 arquivos. As cinco suítes optativas de desempenho foram executadas à parte |
| `SL_PERF=1 pnpm --filter @sl/api exec vitest run test/perf --silent=false --reporter=verbose` | 31 de 31 nos cinco arquivos de desempenho, incluindo vendas, relatórios, pacientes, CRM e notificações |
| `pnpm --filter @sl/api test` com seleção de 10 arquivos de recebimentos, contexto, família, pacote, unidades, fiscal e registros | 55 de 55 em reconferência. Já fazem parte da contagem da API |
| `CI=1 pnpm --filter @sl/web test:e2e --workers=3 --retries=0 --reporter=list` | 401 aprovados no Chromium e Firefox. Os 17 cenários condicionados à ativação de estoque e vendas foram executados na rodada seguinte |
| `CI=1 STOCK_CENTRAL_UNITS='*' SALES_DESK_UNITS='*' pnpm --filter @sl/web test:e2e vendas-balcao quick-sale vendas-tempo stock-workspace --workers=2 --retries=0 --reporter=list` | 25 de 25, com 17 no Chromium e oito de estoque no Firefox. Os cenários do novo balcão usam Chromium |
| `CI=1 SALES_DESK_UNITS='*' pnpm --filter @sl/web test:e2e vendas-balcao quick-sale vendas-tempo --workers=1 --retries=0 --project=chromium --reporter=list` | Nove de nove, incluindo os ensaios de tempo e acessibilidade. Já contemplados na rodada com as duas centrais |
| `bash scripts/e2e-fullstack.sh --project=fullstack-appointments --workers=2 --retries=0 --reporter=list` | Com API e banco locais, 75 passaram e um foi dispensado por condição do calendário, tanto antes quanto depois. Cobriu acesso, administração, pacientes, suprimentos, comércio, financeiro, aplicações e agenda. O caso dispensado exige que a unidade esteja fechada naquele dia |
| `SALES_DESK_UNITS='*' bash scripts/e2e-fullstack.sh --project=fullstack-desk --workers=1 --retries=0 --reporter=list` | 20 de 20 com API, web e banco locais. Inclui 19 preparações compartilhadas e um fluxo completo de serviço, recebimento e fechamento |
| Abrir `telas/index.html` pelo Chromium local | Todas as 28 imagens foram decodificadas. Os controles e larguras da galeria foram verificados em 1.280 e 390 px |

O total de testes de contratos, interface e servidor, incluindo as cinco suítes de desempenho, foi **6.207 aprovações**. Os números da API vieram de quatro partes com 952, 266, 388 e 313 aprovações, mais 31 ensaios de desempenho. Depois disso, a revisão final passou a consultar em sequência as leituras novas que usam uma única conexão durante a venda e a montagem do registro vacinal. Os dez arquivos diretamente relacionados foram executados de novo, sem somar repetições.

Os comandos da tabela omitem portas, caminhos temporários e variáveis privadas. Os ensaios integrados dependem de `CI=1` e de uma base de demonstração descartável preparada exclusivamente para eles. A rotina de preparo reinicializa a massa sintética. Nunca apontar os testes para a base operacional. O primeiro ensaio histórico usou a base correspondente à revisão de referência. Os números de navegador se sobrepõem aos de outras execuções e não devem ser somados como casos únicos.

## Doze cenários do pedido

As provas combinam testes de contrato, servidor, componentes e navegador. A coluna final delimita a cobertura. Apenas as linhas com navegador integrado passaram pelo percurso completo da interface ao PostgreSQL no mesmo ensaio.

| Caso | Resultado observado | Evidência e alcance |
| --- | --- | --- |
| 01 • Pacote de R$ 900,00 | Um pagamento, saldo zero e uma obrigação integral. A primeira aplicação deixa dois direitos futuros, uma saída e um registro. Ao final de três datas, permanecem um pagamento e um documento, com três saídas e três registros | `package-official-record.e2e.test.ts`. Conferência no servidor e no retorno do balcão, emissão e RNDS simuladas |
| 02 • Responsável e dois dependentes | R$ 450,00 para três doses. Cada criança recebeu sua dose no lote correspondente. Os estoques passaram de 1 e 20 para 0 e 19. A nota ficou com a responsável. A devolução de R$ 150,00 do reforço sinalizou diferença fiscal e preservou as duas aplicações | `sale-family.e2e.test.ts` e `quick-sale-screens.test.tsx`. [Sequência dos saldos](./regras-venda.md) |
| 03 • Serviço, empresa e alçada | Serviço sem registro clínico, preço de contrato, desconto, decisão independente, edição e retomada. Serviço de R$ 300,00 salvo, confirmado uma vez e recebido uma vez. R$ 350,00 entregues, R$ 50,00 de troco e diferença de fechamento zero | `vendas-balcao-real.spec.ts` com navegador integrado para o serviço. Empresa e alçada em testes próprios |
| 04 • Estoque impedido | Doze doses físicas pendentes e nenhuma liberada para uso imediato. Estoque incompleto, validade divergente, vencimento, bloqueio, recolhimento e revalidação do carrinho. Escolha e conferência final de lote na sala | `sale-availability.test.ts`, `sale-context.e2e.test.ts`, `applications.e2e.test.ts` e `quick-sale-screens.test.tsx`. A validação dos saldos inclui 936 combinações |
| 05 • Última dose e repetição | Uma confirmação imediata prevalece na disputa. Agenda reaproveita a reserva própria. Reserva, remarcação e cancelamento mantêm os vínculos. Repetir uma aplicação ativa é recusado | `sale-context.e2e.test.ts`, `appointments.e2e.test.ts`, `applications.e2e.test.ts`. A proteção histórica depende de vínculo identificável |
| 06 • Parcial e misto | Pix de R$ 100,00 e cartão de R$ 200,00, com repetição do Pix. Total de R$ 300,00, sem inflar a gaveta. Parcela concorrente com a mesma versão recusada. Taxas, vencimentos e recebíveis separados | `payments.e2e.test.ts`, `settlements.e2e.test.ts`, `cash-corrections.e2e.test.ts`. Sem contato com banco ou adquirente |
| 07 • Caixa | Sem sessão, sem cadastro, abertura, divergência, recontagem, sangria, suprimento, conferência independente e restrição do saldo esperado ao operador, inclusive gerente. Retorno ao recebimento após abrir sem pagamento implícito | `cash.e2e.test.ts`, `vendas-balcao.spec.ts`, `reports.e2e.test.ts` e navegador integrado no serviço |
| 08 • Unidades | Escopo no servidor, troca de unidade, consulta auditada e recebimento do mesmo CNPJ na sessão correta. CNPJ diferente e acesso sem permissão recusados | `other-unit.e2e.test.ts`, `isolation.e2e.test.ts` e testes de contexto. Unidades sintéticas com cenários de CNPJ igual e diferente. Sem inferência sobre os cadastros reais |
| 09 • NFS-e | Desativação, espera, emissão simulada, rejeição, numeração, correção, corte do passivo, resposta incerta e consulta da DPS. Parâmetros preservados no retrato da emissão | `fiscal-national*.e2e.test.ts` e `fiscal-description.e2e.test.ts`. Não houve homologação de mudança de regime real ou de um modelo de faturamento por etapa |
| 10 • RNDS | Venda futura sem registro. Validações de credenciamento e campos, alertas, complemento, resposta oficial controlada, erro e consulta segura. Simulado não aparece como confirmação oficial | `official-records-panel.e2e.test.ts`, `rnds-fhir.e2e.test.ts` e `rnds-fhir-provider.test.ts`. Ambiente local |
| 11 • Cancelar e corrigir | A reserva pertinente é liberada antes do uso. Após aplicar, a devolução comercial da parte futura preserva a dose consumida. Estorno clínico separado por outro usuário gera o evento vinculado | `sale-family.e2e.test.ts`, `adjustments.e2e.test.ts` e `package-official-record.e2e.test.ts` |
| 12 • Experiência | Primeira venda totalmente visível em computador. Sem rolagem horizontal nas larguras testadas. Foco, atalho, busca privada, retorno, falha de rede, rascunho, estado de caixa e tema escuro | `vendas-balcao.spec.ts`, `quick-sale.spec.ts`, `vendas-tempo.spec.ts`. Axe em claro e escuro. A verificação automatizada não equivale a certificação integral de acessibilidade |

## Medições

A comparação principal usou o mesmo build, perfil de caixa, venda confirmada e sessão aberta, em Chromium local com API de teste. Foram seis repetições por visão, na rodada com um trabalhador. Os tempos são medianas medidas por automação. Excluem conferência humana, autorização bancária e o ato final de confirmar o pagamento.

| Etapa | Visão clássica | Balcão |
| --- | ---: | ---: |
| Da navegação à ação disponível | 166,5 ms | 169 ms |
| Da ação disponível ao formulário com valor preenchido | 176 ms | 84,5 ms |
| Navegação até o formulário, mediana das somas por execução | 344 ms | 254,5 ms |
| Cliques até o formulário | 2 | 1 |

A primeira rodada de comparação registrou 153 ms e 89 ms para abrir o formulário. A repetição final com duas centrais ativas registrou 173,5 ms e 78 ms. Os cliques permaneceram em dois e um nas três rodadas. A melhora principal veio de dispensar a ida ao detalhe da venda.

Em outro ensaio, da navegação do administrador à primeira linha visível, a revisão original teve 126,5 ms de mediana e a nova 173 ms. **Esse carregamento ficou 46,5 ms mais lento** no ensaio entre builds distintos, com mais informações e condições de máquina diferentes. Não há evidência de ganho universal de carregamento.

O ensaio isolado da API usou 5 mil pessoas, 20 mil vendas, 60 mil aplicações e sete medições por consulta. A primeira implementação excedia o limite de 500 ms, com p95 de 1.702 ms. A consulta passou a agrupar compromissos em lote. O p95 caiu para **116 ms na primeira página e 86 ms na busca por número**. A rodada conjunta de desempenho registrou 139 ms e 107 ms, respectivamente. Os ensaios separados incluíram busca em 100 mil pessoas e relatórios sobre 300 mil aplicações. Esses resultados locais não medem o tempo da rede real nem o volume máximo simultâneo da clínica.

## Segurança e ocorrências

- No desenvolvimento, as verificações detectaram pendências de cobertura de rotas, identificação de um corpo POST como esquema de parâmetros de consulta e ordem de dependências no encerramento de uma rede. O código e a matriz foram ajustados. As execuções da tabela refletem as repetições após os ajustes. A conferência de isolamento inclui sessão, MFA, CSRF, rede, unidade, permissão e alçada.
- O teste do fluxo real foi repetido após corrigir a leitura tardia da intenção de recebimento. A intenção passa pela página do servidor e a operação ainda exige confirmação humana.
- `pnpm audit --prod --audit-level high` encerrou com código zero segundo a política existente. A leitura completa reportou um aviso de baixa gravidade em [node-forge 1.4.3](https://github.com/advisories/GHSA-w73w-hhm4-q25p) e um moderado em [semver 7.8.5](https://github.com/advisories/GHSA-rfgr-cjwv-66j6). A configuração anterior também ignora três avisos de `cross-spawn`, dois altos e um crítico, com prazo de revisão em 12/12/2026 já vencido. O histórico e as justificativas constam em `pnpm-workspace.yaml`. Revisar essas exceções e as correções de versões com a equipe de manutenção, incluindo o leitor de certificados. Nenhuma dependência ou exceção foi alterada.
- O executor de testes registrou avisos sobre uso simultâneo de consultas no cliente PostgreSQL e sobre canvas no DOM emulado. As verificações visuais usaram Chromium. Rever o aviso de compatibilidade antes de atualizar o driver de banco.
- Nenhuma evidência contém credencial, dump, URL de banco ou registro de pacientes reais. Não houve execução de integração contínua no GitHub, implantação remota ou homologação de emissores externos.
