# CCA Saúde · Central de estoque de vacinas

**Entrega de 16 de dezembro de 2026 para revisão local.** O trabalho ficou na branch `melhoria/central-estoque-cca`, em área isolada a partir de `fa463cce`. Nenhuma publicação, conexão à base da clínica ou transmissão de documentos, mensagens e pedidos reais fez parte desta entrega.

[Abrir galeria](telas.html) · [Matriz das 41 páginas](MATRIZ.md) · [Conferência antes e depois](CONFERENCIA.md) · [Executar, homologar e reverter](IMPLANTACAO.md) · [135 arquivos de implementação, testes e configuração](evidencias/arquivos.txt)

![Visão principal do estoque com a massa sintética de 207 doses](evidencias/central.png)

## O que muda para a equipe

A primeira tela mostra o físico, o disponível, o cadastro pendente, a cobertura das validades e o capital conhecido a custo. Para quem não lê custos, a última posição mostra reservas. Cada indicador abre sua composição. A prioridade aparece com a unidade, o impacto e o atalho para a operação. Busca por nome, apresentação, fabricante, lote, código do fornecedor e código de barras, filtros combináveis, ordenação, colunas e paginação permitem chegar à linha desejada. O painel lateral mostra a posição por unidade e lote, os limites, a cobertura, as ações autorizadas, as reservas e o histórico. O foco volta à linha de origem.

As cinco abas agrupam **Estoque**, **Movimentações**, **Controle**, **Inteligência** e **Configurações**. O painel anterior continua em Inteligência → Indicadores e resumo diário. A equipe pode retornar ao modo clássico na própria unidade. No consolidado, a ação pede uma unidade de origem. O contexto é compartilhado com o seletor do CRM. A atualização de 60 segundos preserva a pesquisa e os filtros. As consultas antigas perdem efeito após a troca de contexto e edições em aberto recebem aviso.

| Imagens de teste | O que conferir |
| --- | --- |
| [Visão anterior](evidencias/antes.png) e [posição com lotes](evidencias/operacional.png) | Organização das opções e acesso ao trabalho diário. Exemplos de demonstração |
| [Central de Ponta Verde](evidencias/central.png) e [tema escuro](evidencias/escuro.png) | Pendências, capital parcial e indicação de validade desconhecida no cenário A |
| [Painel da vacina](evidencias/painel.png) | Busca de lote, unidade, situação, histórico e ações |
| [Regularização](evidencias/regularizacao.png) | Em outra massa, 6 de 9 doses distribuídas e 3 restantes antes da aprovação |
| [Celular](evidencias/celular.png) e [tablet](evidencias/tablet.png) | Larguras de 375 e 768 pixels |
| [Perfil Aplicador](evidencias/aplicador.png) | Reservas em vez de valores no perfil operacional |

## Auditoria e reaproveitamento

A inspeção da árvore de referência identificou um monorepo pnpm com Next.js e React, componentes compartilhados, NestJS, Prisma, PostgreSQL com isolamento por rede, contratos Zod e OpenAPI, Vitest e Playwright. O inventário inclui os menus secundários, rotas, parâmetros, relatórios, permissões e gatilhos. As 41 rotas diretas de estoque permanecem no projeto. A [matriz de preservação](MATRIZ.md) registra o estado anterior, o acesso atual, a autorização e os arquivos de teste. A validação de rotas e cobertura automatizada não substitui testar manualmente cada combinação de permissões personalizadas de uma rede real.

| Área | Implementação e fonte de dados |
| --- | --- |
| [Interface](../../apps/web/src/features/stock/workspace) | Nova navegação, prioridade e tabela. O detalhamento é solicitado por `GET /stock/center?detail=workspace`. A [API](../../apps/api/src/modules/stock/stock-center.service.ts) consulta os conjuntos autorizados em lote e usa uma fotografia de leitura repetível. Não há tabela paralela de saldos. |
| [Cadastro pendente](regularizacao.md) | Seleção por origem, distribuição parcial em até 20 lotes por pedido, prévia do saldo, conferência de versão, aprovação por outra pessoa e custo documentado somente quando ausente e em lote novo. |
| [Compras e NF-e](xml.md) | Leitura local, validação, conferência de embalagens, códigos, divergências e parcelas, retomada por chave e integração transacional com pedido e títulos. Uma falha da reserva posterior fica visível e é retentada pela rotina existente. |
| [Aplicações e validade](validade.md) | A venda cria direitos. Agenda e reserva respeitam a mesma obrigação. A baixa ocorre na aplicação do lote conferido. FEFO, frascos abertos, bloqueios, recolhimentos e aprovações continuam no servidor. |
| [Transferência](transferencias.md) | Aceite, expedição, chegada em parcelas com temperatura e versão, diferenças e resolução. [Migração aditiva](../../apps/api/prisma/migrations/20261216220000_m10_transferencias_parciais/migration.sql) sem regravação de históricos. |
| [Previsão](previsao.md) | Consumo líquido, obrigações, segurança, pedidos, trânsito, risco de vencer, excedentes e compra residual. A sugestão pode originar rascunho ou solicitação para aprovação humana. |
| [Gestão](inteligencia.md) | Indicadores, relatórios, validade, resumo diário, gráficos com acessos filtrados, consulta de investimento e 15 perguntas determinísticas. Respostas consultivas, sem provedor externo de IA ou autorização para lançar movimentos. |

### Como ler as quantidades

- **Físico na unidade** soma o presente nos lotes e o que ainda aguarda cadastro. A soma das pendências ao físico já informado duplicaria doses.
- **Disponível** é a parte livre para uso depois das restrições. A [regra compartilhada](../../packages/contracts/src/stock-center.ts) separa o lote vencido, protege as reservas e os bloqueios e exclui a sobra vencida de frasco aberto até perda conferida ou inventário. A soma de motivos de risco pode sobrepor situações e não é um saldo.
- **Reservado** protege uma obrigação identificada. **Bloqueado** inclui as retenções e quarentenas do saldo. **Pendente** representa a origem que aguarda a classificação no lote. **Vencido** preserva o físico até resolução autorizada. A data civil do lote e a hora de vencimento do frasco são avaliadas separadamente.
- **Em trânsito** é o expedido ainda sem recebimento confirmado, exibido à parte. A posição física da rede mais o trânsito conta cada dose uma vez. Diferença final permanece em apuração até decisão.
- **Custo conhecido** mantém os critérios da rede para lotes e pendências. A falta de custo aparece como limitação de cobertura. A comparação de faturamento potencial com custo representa uma estimativa. O faturamento realizado pertence ao financeiro.

## Aceite executado com dados fictícios

| Cenário | Resultado observado |
| --- | --- |
| A · abertura | 29 vacinas, 18 com pendência, 207 doses físicas, 207 pendentes e nenhuma disponível. Custo parcial de R$ 48.862,01 com 7 doses sem custo. Sem validades conhecidas, a tela exibe “A verificar”. Qdenga e Influenza somam 126, ou 60,9% das pendências. O agrupamento abre os 18 detalhes. |
| B · regularização | Das 80 doses de Qdenga, 50 e depois 30 foram aprovadas em lotes distintos. Pendências da unidade passaram de 207 para 157 e 127. O físico continuou em 207. Excesso de 81, conflito, repetição e um segundo bloqueio foram exercitados. |
| C · entrada | Releitura da NF-e, repetição da confirmação, item desconhecido, destinatário divergente, conversão, recebimento parcial do pedido, falha financeira e retentativa da reserva. O caso integrado de XML confirmou dois lotes de 20. As respostas ocultam custos por perfil inclusive na repetição de chave. |
| D · reserva e baixa | Pacote, agenda e reserva contam uma obrigação. Uma baixa após aplicação, cancelamento anterior liberando a reserva, correção financeira sem retorno da dose, reuso recusado após 45 dias e uma única vencedora na disputa pela última dose. |
| E · trânsito | Com 25 e 2, o envio de 8 deixa 17 e 2 com 8 em trânsito. Após receber 6 ficam 17 e 8 com 2 em trânsito. Ao fim, 17 e 10. Total 27 nas três leituras. Repetição, versão concorrente e diferença final cobertas. |
| F · validade | Hoje e limites em 7, 15, 30, 60, 90 e 180 dias com respectivos dias vizinhos. Desconhecida separada, lote bloqueado fora do FEFO, alerta resolvido com histórico. Lote válido com 19 físicas e 9 vencidas no frasco mantém 10 livres e recusa expedir 11. |
| G · previsão | Unidade nova sem histórico fica para conferência. Bloqueios, reserva fora do horizonte, pacote agendado, excesso suficiente ou parcial, mínimos e concorrência por excedente constam nos testes de planejamento. |
| H · acesso | Aplicador, gestor, perfil sem acesso, rede, unidade única, permissão revogada, troca de unidade, resposta atrasada, edição aberta, links diretos, CSV e retorno do foco. Chromium com axe, teclado, temas e tamanhos móveis. |
| I · continuidade | Backup lógico, restauração isolada e comparação das 144 tabelas. Nenhuma diferença nas 447 linhas originais, nas dez posições ou nos dois livros verificados. Após nova entrada, troca da visão e retorno preservaram as quantidades. A rotina de gestão testou as 12 execuções por período, sem repetir a rodada concluída. |

## Resultados das suítes

| Verificação | Antes de alterar | Resultado da entrega |
| --- | --- | --- |
| Contratos | 479 passaram em 35 arquivos | 480 passaram em 35 arquivos |
| Interface Vitest | 3.719 passaram em 214 arquivos | 3.753 passaram em 215 arquivos |
| API Vitest e PostgreSQL | Recorte de 21 arquivos com 135 aprovados e 3 falhas de calendário | 1.883 passaram em 165 arquivos e 30 testes opcionais de carga foram pulados em 5 arquivos. Três bases PostgreSQL isoladas, 1.045 + 430 + 408 aprovações |
| Chromium com API simulada | 96 roteiros de estoque e uma medição passaram | 110 com a central ligada e 102 com a clássica. Zero falhas nas rodadas finais |
| Firefox com API simulada | Sem medição específica da central | 8 cenários da nova central aprovados |
| Chromium com NestJS e PostgreSQL locais | Sem execução de referência equivalente | 95 passaram em 96 roteiros. O teste da agenda em dia de fechamento foi pulado porque a unidade de demonstração estava aberta. A seleção inclui compras, estoque, caixa, vendas, financeiro, aplicações, agenda, relatórios, sugestões e operações entre unidades |
| Compilação e análise estática | Árvore de referência compilada para a medição | Contratos, NestJS e Next.js compilados localmente. OpenAPI e tipos gerados novamente, com as duas assinaturas estáveis. Formatação, lint, checagem de tipos e `git diff --check` passaram |
| Apresentação e configuração | Sem galeria ou variável de ativação | As nove imagens abriram por teclado em 375 e 1.440 pixels com a rede desligada. A sintaxe do supervisor e quatro configurações isoladas de ambiente passaram sem propagar os segredos fictícios ao web |

As etapas de correção e as repetições dirigidas não entram novamente nos totais. O Chromium dos testes de tela usou axe nas telas cobertas e verificação da largura da página. A tela da massa A teve respostas sintéticas controladas no navegador. Os cálculos dessa massa foram conferidos em testes independentes contra a API com PostgreSQL. A rodada integrada usa as próprias massas de demonstração que percorrem o CRM compilado de ponta a ponta. A comparação de rotas verificou todos os `page.tsx` em estoque contra a matriz.

**Falhas anteriores.** Na referência, o teste de inteligência e dois de cotação adotavam o dia UTC em parte das expectativas durante a virada de dia em Maceió. A data esperada agora usa o dia comercial da unidade. Não houve alteração nas datas gravadas. Na massa de reconciliação, nenhum desvio anterior de saldo ou valor foi encontrado.

**Falhas encontradas nas etapas intermediárias.** A primeira versão da guarda de transferências rejeitou uma fixture antiga. A migração foi corrigida e testada desde a restauração. A revisão de papéis encontrou um preço nas opções de recebimento e necessidade de verificar permissões atuais também ao repetir uma confirmação. A retirada do preço expôs uma regressão no aviso de 5%, corrigida com comparação em lote no servidor. Houve ainda uma exceção na simulação de unidade inválida do caixa, eliminada ao evitar uma leitura de estoque nessa tela. A posição semanal passou a considerar o cadastro pendente e o custo parcial. A cobertura inclui os centavos por vacina e a sobra vencida de frasco aberto.

**Escopo das verificações.** O projeto deixa os ensaios de carga de grande volume fora da execução padrão, condicionados a `SL_PERF=1`. Não foram ativados. Os logs das bibliotecas emitiram avisos de depreciação do driver PostgreSQL, de quantidade de listeners em um teste de servidor e de canvas indisponível no DOM simulado. Os testes de navegador usaram o navegador real. Não houve auditoria remota de dependências, CI externa ou execução da bateria de navegador de todos os módulos.

## Tempo até o primeiro indicador

| Condição | Mediana | Menor e maior leitura | Mediana de chamadas de estoque |
| --- | ---: | ---: | ---: |
| Referência `fa463cce` | 206 ms | 173 a 235 ms | 4 |
| Central desta entrega | 193 ms | 175 a 216 ms | 3 |

Foram dez navegações medidas por versão e dois aquecimentos descartados por versão. A ordem das séries de cinco foi referência, central, central e referência. A medição usa o mesmo perfil administrador, API local simulada, Chromium em 1.440 × 920, uma instância de teste por vez e builds otimizados já preparados. O cronômetro vai da navegação até o rótulo “Doses físicas” ficar visível. As requisições de estoque são contadas até a rede estabilizar. [Amostras individuais](evidencias/carregamento.csv) e [roteiro](MEDICAO.md).

A mediana caiu 13 ms. A central consulta os dados da tabela em lote e usa três consultas de estoque no carregamento, incluindo alertas e rotinas. A amostra pequena no navegador local não mede o tempo das consultas em produção, a leitura humana em dez segundos ou o comportamento de catálogos muito maiores.

## Limites e decisões para homologação

- A conferência é de laboratório. A clínica não forneceu uma cópia anonimizada da produção para este ensaio. Não se pode inferir os saldos reais das unidades ou garantir a integridade de arquivos externos a partir da massa sintética.
- A conferência de XML não valida assinatura digital nem consulta a SEFAZ. O processamento preserva uma entrada ativa por chave fiscal. Uma nova parcela do pedido exige uma nova nota válida. A fila incompleta permanece em memória enquanto a tela está aberta. Os valores digitados ou lidos pela própria pessoa são necessários para conferir a nota. O servidor só revela preço de pedido e custos com a concessão correspondente.
- Direitos antigos com aplicação vinculada ficam protegidos contra nova baixa. Um evento de outro sistema sem vínculo documental confiável, inclusive um título financeiro avulso, exige conciliação humana. Nenhum ajuste retroativo foi executado.
- A previsão mostra o histórico sazonal disponível. A política do projeto não aplica multiplicador sazonal automático. Sem prazo cadastrado de transporte, o operador deve validar o trajeto e a cadeia de frio antes da expedição. A alçada vigente permite também a expedição direta autorizada. A aprovação separada está disponível no fluxo por solicitação.
- O histórico de validade consulta movimentos. O legado não gravava o instante de primeira exibição de cada alerta. A confirmação do rótulo é obrigatória no fluxo profissional novo. O campo adicional do contrato permanece opcional para clientes anteriores, com revalidação do lote no servidor.
- O ambiente de teste não transmitiu NF-e, NFS-e, pedidos, e-mails nem eventos clínicos. Provedores externos, leitor físico, armazenamento real, dispositivos reais, treinamento da equipe e carga da clínica ainda precisam de validação autorizada. A publicação depende de autorização específica posterior. Consulte o [roteiro de implantação e reversão](IMPLANTACAO.md).
