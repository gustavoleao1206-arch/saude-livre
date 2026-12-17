# Saúde Livre • Vendas e caixa

**Entrega local de 17/12/2026 para revisão e homologação.** A frente de caixa foi implementada na aplicação existente, com os mesmos cadastros, razão financeiro, lotes, contratos, agenda, prontuário e filas. A ativação começa desligada. Não houve publicação, consulta a dados de produção, uso de credenciais reais, movimentação real ou transmissão para um emissor.

[Comparar as 28 telas](./telas/index.html) · [Testes e medições](./testes.md) · [Conferência das 144 tabelas](./conferencia.csv) · [Arquivos](./arquivos.md) · [Venda](./nova-venda.md) · [Agenda e estoque](./regras-venda.md) · [NFS-e e RNDS](./integracoes.md)

## Como atender

1. Em **Vendas e caixa**, confira unidade, operador e sessão. Localize o atendimento pela busca ou pelo indicador. A tecla `/` leva à busca. Os filtros avançados deixam período e critérios juntos. O painel lateral mostra histórico e mantém a posição na fila.
2. Comece pelo compromisso ou cadastro quando houver. Em **Nova venda**, identifique o paciente e confira se já existe uma dose que atenda ao pedido. **Usar dose do pacote** aproveita um direito válido sem cobrá-lo novamente. Na compra, confirme o pagador, que pode ser responsável por vários dependentes. O beneficiário fica em cada item vacinal. O tomador segue a pessoa pagadora ou a empresa contratante.
3. Pesquise os itens, ajuste quantidades e confira descontos e saldo. O sistema verifica a tabela, a alçada e a disponibilidade. Um rascunho válido é salvo no servidor após a pausa no preenchimento. O usuário vê o estado do salvamento e pode retomar pela fila. Dados incompletos ou ainda sem confirmação do servidor não têm garantia de recuperação. A aprovação continua independente.
4. Confirme a venda. Para recebê-la, abra o caixa se necessário e confira cada forma de pagamento. O caminho **Abrir e receber** retorna à venda após a abertura. O formulário já apresenta o saldo. Um pagamento misto registra cada parte em separado. O operador confere banco ou terminal antes de confirmar. O Financeiro acompanha a liquidação do adquirente.
5. Entregue o recibo, encaminhe à sala ou agende a dose. **A confirmação comercial não baixa o lote.** Ela valida a disponibilidade imediata e gera os direitos. A agenda reserva conforme a janela vigente. Só a aplicação registrada pelo profissional consome a dose física do lote efetivamente utilizado. Uma devolução comercial não desfaz o ato clínico.
6. Acompanhe as situações de pagamento, aplicação, NFS-e e RNDS individualmente. A recepção pode encaminhar a pendência ao setor habilitado. A fila fiscal e a fila clínica são independentes e continuam no servidor. Uma venda de serviço não gera vacinação.

![Fila de atendimentos com o caixa fechado e atalhos para venda e recebimento](./telas/depois-balcao-1280.png)

## Diagnóstico e matriz de preservação

A referência foi o código de `09a46d12c427fdb9927c25c6792856957fc481d8`, na linha de desenvolvimento da Central de Estoque. O diagnóstico incluiu as páginas e rotas diretas, os contratos Zod e OpenAPI, os controladores Nest, o Prisma, as funções e restrições do PostgreSQL, os processadores automáticos e os testes. A observação inicial usou a versão separada dessa revisão com dados sintéticos. A classificação considera o fluxo solicitado e o que existia antes.

| Função e caminho anterior | Antes | Novo acesso e mudança | Regra mantida e prova automatizada |
| --- | --- | --- | --- |
| Fila em `/vendas` | Parcial. A lista dependia de abas e filtros e separava datas | Balcão, busca unificada, período, indicadores, próximos passos, painel lateral e visão clássica | Unidade e permissões no servidor. `vendas-balcao.spec.ts`, `payments.e2e.test.ts` |
| Indicadores conjuntos de atendimento, cobrança, sala e integrações | Ausente na lista | `POST /sales-desk/query` entrega contagens, página de 25 e situações do atendimento | Sem saldo de fechamento ou ampliação de acesso. `isolation.e2e.test.ts` e `dashboard.perf.test.ts` |
| Pessoas, responsáveis e empresas em `/pacientes` e `/vendas/nova` | Existente, com preenchimento separado | Atalhos no cadastro, identificação única, pagador igual ao paciente ou responsável, itens por beneficiário, contratos e tabela | Mesmas pessoas e vínculos. `quick-sale-screens.test.tsx`, `company-sales.e2e.test.ts` e `sale-family.e2e.test.ts` |
| Agendamento em `/agendamentos` | Parcial. Faltava a origem exata no item da venda | Importar apenas os itens abertos, manter o vínculo no rascunho e rever chegada, pessoa, vacina, unidade e reserva no servidor | Controle de concorrência e remarcação. `quick-sale-agenda.test.tsx`, `sale-context.e2e.test.ts` |
| Inclusão e edição em `/vendas/nova` e `/vendas/[id]/editar` | Parcial. Salvamento manual em formulário longo | Carrinho, pesquisa por nome ou código, resumo fixo e rodapé móvel, salvamento automático, conflito de versão, confirmação e pagamento | Os mesmos rascunhos, valores em centavos e transições. `quick-sale.test.ts`, `quick-sale.spec.ts` |
| Preço, serviço e alçada em `/vendas/precos` e `/vendas/aprovacoes` | Existente | Navegação local, prévia de descontos e acesso a preço ausente | Sem gratuidade implícita. O solicitante não aprova a própria operação. `config.e2e.test.ts`, `sales.e2e.test.ts` e `adjustments.e2e.test.ts` |
| Apresentação, saldo e lote em `/catalogo` e `/estoque` | Parcial na venda | `POST /sales/context` mostra as restrições do estoque, ofertas, compromissos e direitos. Atualização ao voltar ao formulário | Reutiliza o cálculo de estoque e validações da sala. `sale-availability.test.ts`, `sale-context.e2e.test.ts`, `applications.e2e.test.ts` |
| Pacotes em `/pacotes` | Existente. Risco de outra compra no balcão | Saldo do paciente, atalho para usar o direito, verificação de pacote aberto e confirmação de nova compra futura | Termo, versão, vigência e unidades permitidas. `package-sale.e2e.test.ts`, `package-changes.e2e.test.ts` e `package-official-record.e2e.test.ts` |
| Receber, imprimir e estornar em `/vendas/[id]` | Existente | Ação da fila, saldo, parcelas, troco, comprovante e histórico | Mesmos pagamentos, estornos, identificadores e versões, conferência e direitos. `payments.e2e.test.ts`, `cash-corrections.e2e.test.ts` |
| Caixa em `/vendas/caixa` | Existente. Estado pouco visível durante a venda | **Meu caixa**, estado no cabeçalho, seleção do caixa único elegível e retorno ao recebimento | Valor informado pelo operador, suprimento, sangria, transferência, divergência, recontagem e fechamento cego. `cash.e2e.test.ts`, `vendas-balcao-real.spec.ts` |
| Receber em `/vendas/outra-unidade` | Existente | Atalho e `POST /sales-desk/counter` auditado. A consulta antiga permanece compatível | Mesmo CNPJ completo, acesso de origem separado do caixa que recebeu. `other-unit.e2e.test.ts` |
| Títulos e relatórios em `/financeiro` e `/vendas/relatorios` | Existente | Mesmas páginas e lançamentos, fatura no detalhe e pagamentos vinculados | Preserva vencimentos, taxas, liquidação, venda por confirmação e recebimentos por ingresso. `settlements.e2e.test.ts`, `finance-titles.e2e.test.ts` e `reports.e2e.test.ts` |
| Sala e histórico em `/aplicacoes` | Existente | Direito no detalhe, conferência de lote, alertas e complemento clínico autorizado | Triagem, profissional, FEFO, lote real, frascos abertos, estorno próprio e bloqueio de direito já aplicado. `applications.e2e.test.ts` e `open-vials.e2e.test.ts` |
| Nota em `/fiscal` e `/fiscal/configuracao` | Parcial. Canal dependente do estabelecimento, risco de reenvio após falha de resposta | Situação no balcão, confirmação do canal, corte de passivo, consulta da DPS, revisão, alerta de valor divergente | Configuração do CNPJ, numeração, descrição, imagem dos parâmetros usados, documento, XML e exportação. `fiscal-national*.e2e.test.ts` e `fiscal-description.e2e.test.ts` |
| Registro oficial em `/aplicacoes/envios` | Parcial. Simulação existente e revisão de retornos pendente | Pré-validação, prazo por conectividade, revisão de respostas incertas, complemento pelo aplicador e identificação do ambiente | Um registro por dose aplicada. Estorno clínico separado. `official-records-panel.e2e.test.ts` e `rnds-fhir.e2e.test.ts` |

## Decisões operacionais

- **Atualização.** A fila exibe a hora da leitura. O sistema atualiza no retorno à aba, ao recuperar conexão, depois das operações e periodicamente enquanto a lista está ativa. A sessão é consultada a cada 30 segundos. A fila usa a rotina de 60 segundos da Central de Estoque. O servidor confere o estado novamente na gravação. Durante uma indisponibilidade, uma ação sem confirmação confiável exige consulta antes de nova tentativa.
- **Visibilidade.** O contexto de busca usa POST para manter termos e dados de pessoas fora da URL. Os atalhos novos de pessoa ou pacote utilizam memória. As rotas de operações usam identificadores internos. O servidor aplica sessão, unidade, permissão, proteção CSRF e isolamento de redes. O painel não inclui saldo esperado da gaveta. A contagem cega e o acesso independente à conferência continuam nos fluxos de caixa.
- **Venda e estoque.** O compromisso imediato sem horário vale para o dia da unidade. Uma reserva própria conta uma vez. Previsão de demanda futura não fixa um lote. O estoque físico pode ser maior que o disponível, inclusive se toda a quantidade depender de cadastro. A sala revalida elegibilidade, validade, recolhimento e consumo do direito. Uma baixa histórica com aplicação ativa vinculada bloqueia nova saída. Um lançamento avulso sem vínculo verificável exige conciliação humana.
- **Permissões e sessões.** Mantive o seletor global e a navegação lateral. Filtros ficam em memória durante a navegação do módulo e são separados por sessão e unidade. A preferência pela visão clássica é da aba, por rede, usuário e unidade. Uma troca de contexto não transfere vendas, caixa ou estoque. A reabertura de um rascunho recupera o conteúdo já aceito pelo servidor.
- **Assistência e cobrança.** A aplicação, o estorno clínico, a confirmação de recebimento, a liberação de uma obrigação antiga e a abertura de caixa continuam exigindo autorização. O atalho de pagamento economiza a passagem pelo detalhe. As ações compartilhadas usam o fluxo já em operação.

## Banco e conferência

As 150 migrações anteriores foram mantidas. Quatro migrações aditivas foram aplicadas em uma restauração descartável no PostgreSQL 18.6. A implantação usa uma espera limitada por bloqueios. A conferência considerou todas as colunas públicas existentes antes, exceto a tabela interna de migrações do Prisma.

| Migração em `apps/api/prisma/migrations` | Efeito |
| --- | --- |
| `20261217121000_vendas_integracoes` | Conectividade, prazo da fila, data de habilitação fiscal e conferência de passivo |
| `20261217122000_vendas_ria_contexto` | Contexto protegido e informação de tentativa da RNDS |
| `20261217130000_m05_venda_por_agendamento` | Referência opcional por rede entre o item vendido e a dose da agenda, restrição e índice |
| `20261217131000_ria_complemento_profissional` | Gatilho para permitir somente o complemento autorizado do contexto ausente |

O ensaio fez uma cópia em formato personalizado, restaurou em outro banco, comparou o conteúdo, aplicou as migrações e comparou de novo. Cada leitura ocorreu em transação somente de leitura, com horário em UTC, contagem e resumo MD5 das linhas serializadas e ordenadas por resumo. O manifesto completo inclui também totais financeiros e direitos. O SHA-256 foi igual nas três leituras, `82b12b3c5e717999335a5061265dace5d4340b8686f10e9c785084027a06b9f0`. A [planilha de conferência](./conferencia.csv) traz as três contagens e os três resumos por tabela.

| Massa inteiramente sintética | Antes | Restaurada | Migrada |
| --- | ---: | ---: | ---: |
| Tabelas comparadas | 144 | 144 | 144 |
| Registros nas colunas originais | 1.090 | 1.090 | 1.090 |
| Pacientes / vínculos com responsáveis | 30 / 8 | 30 / 8 | 30 / 8 |
| Agendamentos / reservas | 5 / 3 | 5 / 3 | 5 / 3 |
| Doses físicas / reservadas / bloqueadas | 34 / 1 / 2 | 34 / 1 / 2 | 34 / 1 / 2 |
| Movimentos de estoque | 19 | 19 | 19 |
| Vendas / itens / pagamentos / devoluções | 6 / 8 / 6 / 2 | 6 / 8 / 6 / 2 | 6 / 8 / 6 / 2 |
| Total das vendas | R$ 1.077,50 | R$ 1.077,50 | R$ 1.077,50 |
| Valor pago nas vendas / devolvido | R$ 705,00 / 47,50 | R$ 705,00 / 47,50 | R$ 705,00 / 47,50 |
| Soma dos registros de recebimento | R$ 575,00 | R$ 575,00 | R$ 575,00 |
| Sessões de caixa / títulos / movimentos financeiros | 1 / 14 / 15 | 1 / 14 / 15 | 1 / 14 / 15 |
| Títulos / liquidação / taxas | R$ 2.007,40 / 240,00 / 4,35 | R$ 2.007,40 / 240,00 / 4,35 | R$ 2.007,40 / 240,00 / 4,35 |
| Saldos financeiros | R$ 308,90 | R$ 308,90 | R$ 308,90 |
| Direitos pendentes / reservados / cancelados | 4 / 1 / 1 | 4 / 1 / 1 | 4 / 1 / 1 |
| Aplicações / registros na fila RNDS / notas | 1 / 1 / 0 | 1 / 1 / 0 | 1 / 1 / 0 |
| Papéis / permissões / associações | 8 / 65 / 179 | 8 / 65 / 179 | 8 / 65 / 179 |

**Nenhuma diferença nos dados comparados.** Os totais vêm de colunas e fluxos diferentes e devem ser comparados horizontalmente. Essa massa não tinha documentos fiscais antigos. A conferência não atesta os saldos de Ponta Verde ou Serraria em produção.

### Segundo ensaio com documentos fiscais anteriores

A revisão original também preparou uma base independente com as suítes de NFS-e e registro de pacote. Os sete testes passaram. A base já continha duas notas autorizadas pelo simulador, somando R$ 300,00, antes do backup. Repeti a restauração e a atualização das 150 para 154 migrações nessa cópia. [As 144 tabelas mantiveram o conteúdo](./conferencia-fiscal.csv). O manifesto das três fases teve o mesmo SHA-256, `3b8044a07a38abb3ab276ac7e3dcb3186e139e98046021001f74fdae20632abd`.

| Ensaio independente | Antes | Restaurada | Migrada |
| --- | ---: | ---: | ---: |
| Registros originais | 486 | 486 | 486 |
| NFS-e simuladas / total | 2 / R$ 300,00 | 2 / R$ 300,00 | 2 / R$ 300,00 |
| Vendas / recebimentos | R$ 600,00 / 600,00 | R$ 600,00 / 600,00 | R$ 600,00 / 600,00 |
| Saldo financeiro | R$ 640,00 | R$ 640,00 | R$ 640,00 |
| Doses físicas / bloqueadas | 20 / 11 | 20 / 11 | 20 / 11 |

Os ensaios usam bases separadas. Seus saldos não devem ser somados.

## Ativação por unidade e reversão

1. Revisar o conjunto de alterações, executar os testes em ambiente isolado e confirmar recuperação de backup recente. Conferir janela de baixa atividade e bloqueios antes de qualquer atualização autorizada. Uma autorização específica para esta versão continua necessária.
2. Aplicar as quatro migrações em ordem, com `SALES_DESK_UNITS` vazio. Instalar API e web compatíveis. Verificar o estado dos processadores e dos canais de integração antes de retomar processamento. A ativação da interface não controla os gatilhos de banco ou a proteção contra duplicidade nos módulos compartilhados.
3. Em homologação, habilitar primeiro o UUID de uma unidade em `SALES_DESK_UNITS` nos dois serviços e reiniciá-los com a mesma configuração. Separar por vírgula os UUIDs de mais de uma unidade. Reservar `*` para a base sintética. O supervisor repassa a variável. Manter credenciais e ambientes externos isolados nas configurações próprias.
4. Conferir a lista por perfil, negar acesso cruzado, validar o estoque, exercitar desconto com duas pessoas, pagamento parcial e misto, fechamento, relatório, encaminhamento, obrigações e filas. Comparar vendas, saldo por lote, reservas, recebíveis e contagem de eventos antes de liberar a segunda unidade. Para as duas unidades, validar individualmente CNPJ, CNES, acesso e regras de contrato.
5. Para interromper o piloto, selecionar **Visão clássica** ou retirar a unidade da variável em ambos os serviços. Preservar banco, versão compatível da API, rascunhos, movimentos, aplicações e identificadores novos. Conferir as origens de agenda já gravadas. Se for necessário reverter serviço de integração, suspender os processadores afetados, reconciliar as respostas incertas, manter leitura dos novos estados e só então retomar. Não remover colunas nem restaurar um backup antigo sobre operações posteriores.

## Limites e pendências

- **Emissão por estabelecimento.** O sistema mantém a emissão integral configurada para uma venda liquidada e a espera por uma aplicação imediata. Regras novas por etapa, antecipação, competência e mudança de regime precisam de validação contábil. O conector nacional foi testado com respostas locais. A escolha do canal para cada CNPJ depende da autorização efetiva. Para o canal municipal, ainda faltam especificação de RPS, desenvolvimento do conector GissOnline e homologação. O fluxo de cancelamento atual é síncrono. Não foi identificado conector Questor no código. A exportação contábil existente permanece.
- **RNDS.** O adaptador de rotina e a reconciliação foram testados em servidor local. A conexão real ainda exige provisionamento do serviço, ambiente de homologação, credenciamento, certificados, CNES, solicitante, códigos vigentes e definição de um único transmissor por aplicação. O sistema classifica a conectividade por unidade. Salas de classes diferentes na mesma unidade precisam de configuração mais granular antes de usar o prazo ampliado. Acompanhar avisos no painel. Estratégias especiais, campanhas e substituição automática de documento oficial ficam fora da integração de rotina. [Referências oficiais, condições e controles](./integracoes.md).
- **Meios de pagamento.** Mantida a conferência manual identificada do operador e a liquidação no Financeiro. Não foi contratado nem habilitado novo provedor de Pix, cartão ou terminal. Um QR Code ou redirecionamento por si só não quita títulos.
- **Alcance da validação.** Os testes usam pessoas, contratos, lotes e respostas fictícias. A ativação em ambiente operacional, homologações externas e conferência com os profissionais de cada unidade permanecem pendentes. Os indicadores usam atualização periódica e por eventos de navegação. O tempo no equipamento e na rede das unidades deve ser medido no piloto. Não houve envio ao GitHub ou execução remota de CI nesta entrega.
