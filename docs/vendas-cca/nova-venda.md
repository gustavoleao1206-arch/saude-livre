# Nova venda no balcão

A unidade ativa determina a tabela de preços, a oferta de estoque, os contratos e o caixa. O formulário funciona em `/vendas/nova` e `/vendas/<id>/editar`. Ele usa os mesmos registros comerciais da tela clássica.

## O que foi preservado e o que mudou

| Área | Recurso existente | Experiência da nova tela |
| --- | --- | --- |
| Venda avulsa | Busca de pessoas por nome e preço da unidade ou da rede | Busque o paciente uma vez. Se for o pagador, use **O pagador é o paciente**. Para dependentes, escolha o responsável vinculado e alterne o paciente dos próximos itens. As linhas anteriores conservam o beneficiário. |
| Venda por empresa | Contrato ativo da unidade e preço contratado | Selecione **Empresa** antes do primeiro salvamento. A tela mostra a condição da fatura. O Financeiro recebe os valores. Sem beneficiário identificado, o direito fica com a empresa. |
| Nota fiscal | Tomador definido no servidor | A identificação mostra o pagador ou a empresa contratante que constará como tomador. A tela de confirmação discrimina o beneficiário de cada item vacinal. |
| Agenda | Horários, reservas, chegada, identificação da dose e permissões | **Vender as doses** importa itens em aberto da unidade. Só sugere atendimento imediato para chegada ou atendimento de hoje com disponibilidade. O vínculo salvo identifica exatamente o item da agenda. |
| Pacotes | Versões, termo, composição, avisos por idade e vacinação anterior | **Ver saldo no balcão** recupera as doses do paciente. A agenda e a sala usam o direito existente. A compra de um pacote novo preserva a prévia e os avisos da versão gravada. |
| Estoque | Saldo calculado a partir do estoque da unidade, apresentação e lote | A busca aceita vacina, apresentação, serviço, pacote e leitura GTIN/GS1 com dígito válido e correspondência única. Mostra a previsão comercial e as restrições. A equipe da sala confere o lote efetivamente usado. |
| Serviço | Item sem beneficiário vacinal e sem intenção de aplicação | A linha permite preço da tabela, quantidade e desconto sem campos clínicos. Uma venda só de serviço não cria direitos de vacinação. |
| Alçada | Desconto por item e geral, em reais ou percentual | Prévia em centavos, subtotal, rateio, percentual efetivo, total, recebido e saldo. Cortesia e desconto acima da alçada seguem para decisão de outra pessoa. |
| Rascunho e confirmação | Versão do registro, edição, descarte explícito e confirmação pelo servidor | Salvamento automático, recuperação pelo balcão ou URL do rascunho e conferência obrigatória. O recebimento é uma operação posterior. |

O servidor continua responsável pela autorização, cálculo final e concorrência. Os controles de reserva, baixa, devolução e transferência constam em [Regras de venda, agenda e estoque](./regras-venda.md). As condições fiscais e de registro oficial estão no [relatório de integrações](./integracoes.md).

## Uso com poucos passos

1. Entre pelo balcão, por um cadastro ativo, por um pacote da unidade ou pelo agendamento. Confira os direitos de dose e os demais rascunhos antes de adicionar uma compra.
2. Selecione o responsável ou informe que o próprio paciente paga. O sistema usa os nomes permitidos na busca e mantém o CPF fora dos resultados. A busca de pessoas começa após três caracteres.
3. Pesquise o item, use as setas e pressione Enter ou clique no resultado. O leitor de código de barras funciona como entrada de teclado. Leituras ambíguas ou inconsistentes exigem busca por nome. A leitura comercial não fixa lote ou validade.
4. Escolha **Aplicar agora** ou **Agendar** para cada linha de vacina. Para dividir a quantidade, use **Separar uma dose para agendar** antes de informar o desconto individual ou adicione linhas distintas. A compra futura sem horário continua como demanda prevista. A agenda efetiva a marcação e a reserva conforme as regras da unidade.
5. Confira o nome de cada beneficiário, preços, descontos e condições. O botão muda para **Solicitar aprovação** quando necessário. O sistema exige conferência adicional diante de possível repetição. Um reforço futuro distinto pode ser adquirido após a conferência.
6. A confirmação de uma venda particular com saldo abre a etapa de recebimento. A sessão do operador precisa estar aberta para receber. Em caso de interrupção, abra a venda no balcão e confira o saldo e os recibos existentes antes de registrar o valor restante.

O desconto percentual usa arredondamento de meio centavo para cima. O desconto geral incide sobre o líquido dos itens e a distribuição das frações usa o maior resto. A decisão de alçada compara os centavos exatos. Uma alteração de preço exige nova gravação e conferência.

## Recuperação, privacidade e limites

- O navegador envia o rascunho 1,2 segundo após a última edição válida. A primeira gravação define o tipo de cliente e, se houver, o contrato. A equipe pode usar **Salvar rascunho** imediatamente.
- A primeira gravação exige um item com preço vigente, pagador ou contrato e os beneficiários obrigatórios. Antes disso, a edição incompleta fica na memória da aba. Fechar ou recarregar nesse estado pode descartar a parte ainda sem gravação. O formulário avisa ao sair com alterações e bloqueia a troca de unidade durante uma gravação.
- Após sucesso, `?rascunho=<id>` permite reabrir o registro salvo. O balcão também permite retomá-lo. A seleção de um cadastro ou de um pacote usa um identificador transitório da aba. Os atalhos de agendamento enviam só o identificador da dose. A referência do paciente fica na memória por até dois minutos de validade e só é aceita para o mesmo usuário, rede e unidade. Em outra aba ou após expiração, selecione a pessoa de novo.
- Uma resposta de criação perdida permite **Recuperar gravação** com o mesmo conteúdo e chave de idempotência. A tela serializa envios. Alterações feitas durante o envio aguardam a próxima gravação. A confirmação sem resposta consulta a venda existente.
- No retorno à aba, a tela confere a versão salva. Um conflito interrompe a edição e permite reabrir a versão do servidor. A conferência de versão no servidor continua obrigatória mesmo sem o evento de foco.
- Ao voltar do estoque ou dos preços, a tela atualiza a consulta preservando os itens. A atualização também ocorre a cada minuto com a aba visível. A posição informa o horário da última leitura concluída pelo navegador. A confirmação consulta novamente os direitos e a disponibilidade. O servidor revalida no momento da transação.
- Uma consulta parcial sinaliza a limitação e impede a importação automática de itens da agenda. Uma reserva do paciente entra uma vez no cálculo de disponibilidade da vacina. A indicação de uso imediato não executa uma aplicação, uma baixa ou um envio à RNDS.
- Em desconexão, mantenha a aba aberta. O formulário suspende o envio enquanto o navegador indicar ausência de rede. Nenhuma cobrança é executada automaticamente durante a recuperação.

## Arquivos e ativação

O layout autenticado fornece a ativação por unidade aos atalhos da agenda, cadastro, pacotes e vendas. A chave `SALES_DESK_UNITS` precisa ser compatível na API e no web. O valor `*` nos ensaios habilita todas as unidades da base de teste. O balcão permite alternar para a visualização clássica. Mantenha a API compatível para concluir rascunhos com vínculo explícito de agenda antes de desativar a funcionalidade no servidor.

- `apps/web/src/features/sales/form.tsx` preserva a entrada clássica. `quick-sale.tsx` integra identificação, itens, resumo e revisão. Os componentes `quick-sale-people.tsx`, `quick-sale-items.tsx` e `quick-sale-summary.tsx` tratam os controles de cada etapa.
- `quick-sale-model.ts` trata cálculo, busca, duplicidade e importação. `use-sale-draft.ts` e `quick-sale-data.ts` tratam a persistência e a consulta autenticada.
- `quick-sale-shortcut.tsx` integra `patients/detail.tsx`, `packages/statement.tsx` e `appointments/new.tsx`. `appointments/detail.tsx` encaminha o compromisso ao balcão.
- A camada web reutiliza o banco e os endpoints transacionais existentes. O vínculo de origem da agenda usa a migração aditiva do servidor. Nenhuma rotina do formulário reescreve o histórico existente.

## Conferência com dados sintéticos

Os testes do formulário e da agenda usam os cadastros fictícios da suíte. Cobrem os cálculos de centavos e alçadas, produtos por GTIN, reservas, agenda, duas crianças com a mesma responsável, preço de contrato, 12 doses pendentes de cadastro, recuperação do estoque após regularização, falta de permissão, direitos de outra unidade, falha de rede, repetição, alterações concorrentes e reabertura do rascunho.

Comandos de verificação a partir de `apps/web`, com dependências e contratos locais já compilados.

```sh
pnpm exec vitest run tests/commerce/quick-sale* tests/appointments/screens.test.tsx tests/commerce/screens.test.tsx
pnpm exec eslint src/features/sales/quick-sale* src/features/sales/use-sale-draft.ts tests/commerce/quick-sale*
pnpm exec tsc --noEmit --incremental false
```

A execução de regressão do formulário, das telas comerciais e da agenda passou nos 166 testes, incluindo os 20 específicos da nova venda. A simulação de interface usa `e2e/quick-sale.spec.ts` com o perfil de administrador da suíte, a pessoa Ana Família Exemplo e o serviço Taxa domiciliar sintética. Essa simulação usa o estoque e as vendas dos dados de teste. A vinculação concorrente da agenda requer a API real.

O projeto opcional `fullstack-desk` do Playwright depende de `fullstack-admin`. Use exclusivamente o ambiente local de demonstração com PostgreSQL descartável, API em loopback, `E2E_FULLSTACK=1`, `SALES_DESK_UNITS=*` e `CI=1`. O cenário cria uma pessoa, serviço de R$ 300,00 e caixa sintéticos. Verifica o rascunho e a confirmação anterior ao pagamento, entrega de R$ 350,00 em dinheiro, troco de R$ 50,00, quitação, recibo, ausência de doses, fila, histórico e fechamento. As capturas opcionais em `CCA_EVIDENCE` exigem que o preparo da base também tenha recebido a configuração de evidências e que o administrador identificado em `/me` seja Marina Exemplo.

O script de preparação do projeto apaga a massa da base de teste escolhida. Nunca o execute em dados operacionais ou em um banco compartilhado. A confirmação de uma NFS-e ou de uma transmissão oficial em produção depende do ambiente e das autorizações de cada integração.

### Resultado do ensaio local integrado

O Playwright concluiu o cenário com a API e o PostgreSQL locais. Passaram os 19 testes de acesso e administração dos quais ele depende e o teste do balcão. A sessão abriu com R$ 0,00. A captura das requisições conferiu uma criação, uma confirmação e um único recebimento.

| Momento | Valor da venda | Recebido | Saldo comercial | Direitos de dose |
| --- | --- | --- | --- | --- |
| Rascunho sem número | R$ 300,00 | R$ 0,00 | Sem cobrança | 0 |
| Confirmação | R$ 300,00 | R$ 0,00 | R$ 300,00 | 0 |
| Quitação e recarga do histórico | R$ 300,00 | R$ 300,00 | R$ 0,00 | 0 |

O operador informou R$ 350,00 entregues e o pagamento registrou R$ 50,00 de troco. A fila identificou a venda quitada e sem envio clínico. O histórico manteve um pagamento e a conferência do caixa registrou R$ 300,00 em dinheiro com diferença de R$ 0,00.
