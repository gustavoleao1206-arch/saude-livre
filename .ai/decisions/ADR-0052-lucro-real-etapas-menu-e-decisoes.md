# ADR-0052 — Lucro Real: etapas, menu novo, acessos e decisões

- **Situação:** aceita (18/12/2026) e revista no mesmo dia com as diretrizes fechadas do proprietário. Etapa 1 no ar
  desde 18/12/2026, 18h09 (publicação 124, producao `d23bb125`); da etapa 2 em diante, uma de cada vez, com a palavra dele.
- **Pedido do proprietário (18/12/2026):** reorganizar o sistema para o Lucro Real. A empresa começa do zero nesse regime,
  sem operação anterior, e o contador ainda será contratado. **Nenhuma etapa espera por ele:** o que ele pode querer mudar
  vira configuração.
- **Publicação:** cada etapa só vai ao ar com o backup e o OK do proprietário.

## 1. O que foi decidido

1. **Zero legado.** Cancelada a etapa 0 (estoque em uma data, planilha por NCM e CST e crédito presumido do art. 381 da LC
   214/2025). Sem saldo de PIS/COFINS de 2026 e sem recálculo de custo antigo. O sistema segue a CBS/IBS (LC 214/2025) e o
   IRPJ/CSLL (RIR/2018).
2. **Custo:** média ponderada móvel por produto e por CNPJ. Cada saída (aplicação, perda ou transferência) grava o custo
   unitário do momento na movimentação. Base: RIR/2018, arts. 305 (custo de aquisição) e 307 (custo médio). O ponto de
   partida é o estoque do dia em que a etapa 2 entrar no ar; a saída anterior fica "sem custo gravado".
3. **Vacina e aplicação:** fornecimento único de serviço de vacinação (LC 214, art. 7º, II e § 2º), NBS 1.2301.99.00, com
   redução de 60% (Anexo III, item 20). A separação em NF-e da vacina e NFS-e da aplicação é opção por CNPJ, desligada. No
   fornecimento único, o preço inteiro é tributado com a redução.
4. **Pacotes:** o pagamento é adiantamento de clientes; receita e custo entram no mês de cada dose aplicada (CPC 47). A
   antecipação de CBS/IBS é registrada no pagamento (art. 10, § 4º). O gatilho da NFS-e é configurável por CNPJ: por dose
   aplicada (padrão) ou no pagamento. **O gatilho muda a data da nota, não a do imposto.**
5. **Retenções:** empresa privada nasce "sem retenção". Campos por contrato para IRRF, CSLL, PIS, COFINS e ISS, com motivo e
   auditoria. A SC Cosit 224/2026 só trata da vacinação em ambulatório; na sede do cliente, o contrato mostra o aviso.
6. **Plano de contas padrão** para clínica de vacinas, já preenchido e editável, com dedutível ou indedutível. Perda só é
   dedutível com o laudo sanitário e a prova da incineração (RIR/2018, art. 303, II, "a"; SC SRRF06 6.015/2019).
   Exportação dos lançamentos em CSV e Excel.
7. **O Gerente vê o Financeiro e o Fiscal só da unidade dele, e não vê o Contábil.** As permissões do Contábil nascem só de
   rede e com MFA.
8. **O CRM prepara os dados e o contador transmite** (ECD e ECF). O sistema não envia nada ao SPED.
9. **O vínculo com o documento fiscal só é obrigatório no fechamento do mês.** Exceção: a NF-e de transferência (item 10).
10. **Compras só no CNPJ da matriz; a filial é abastecida por transferência.** Sem CBS/IBS, mas com documento fiscal
    obrigatório (LC 214, arts. 6º, II, e 60, § 2º, II).
    - O envio exige a NF-e (CFOP 5.152), conferida pelo XML: emitente, destinatário, CFOP, itens e quantidades. O
      recebimento continua cego (ADR-0024).
    - A dose sai pela média da matriz no momento e entra na filial pelo mesmo valor, gravado na linha de cada lote.
    - Entre estabelecimentos da mesma raiz de CNPJ **não há acerto mensal**: o ADR-0030 fica para empresas diferentes.
    - O CRM não emite NF-e. Onde ela será emitida é decisão da etapa 3.
    - **Até a etapa 3, o envio entre a matriz e a filial não funciona:** a chave entre CNPJs (ADR-0030) está desligada, e
      ligá-la geraria a cobrança mensal.
11. **DRE por CNPJ e consolidada** (matriz + filial), na etapa 5. A consolidada é a base do IRPJ e da CSLL, que são da
    empresa; a CBS/IBS também consolida todos os estabelecimentos (LC 214, art. 42). A transferência interna não é receita
    nem custo em nenhuma das visões.

## 2. As etapas

| Etapa | Entrega | Situação |
|---|---|---|
| 0 | Estoque em uma data | **Cancelada** e retirada do código (contratos 0.66.0); nunca publicada |
| 1 | Menu em oito grupos, Matriz ou Filial no menu, Frente de caixa separada de Vendas, acessos do Gerente e nota substituta | **No ar** (contratos 0.66.0, publicação 124) |
| 2 | Custo médio por produto e CNPJ, congelado em cada saída | **No ar** desde 18/12, validada (ADR-0053, contratos 0.67.0, publicação 125) |
| 3 | Entradas, catálogo fiscal, insumos e transferência da matriz para a filial com NF-e | **No ar** desde 19/12, validada (ADR-0054, em três partes, contratos 0.73.0, publicação 126) |
| 4 | Pacotes: adiantamento, competência, antecipação e gatilho da NFS-e | **No ar** desde 19/12, validada (ADR-0055, contratos 0.74.0, publicação 128) |
| 5 | Plano de contas, lançamentos, DRE, fechamento, perdas com laudo e exportação | **No ar** desde 19/12, validada (ADR-0056, contratos 0.75.0, publicação 129) |
| 6 | Imobilizado e depreciação | **No ar** desde 20/12, validada (ADR-0058, contratos 0.77.0, publicação 130) |
| 7 | Conciliação bancária e de cartões | Pronta, esperando o backup e o OK para publicar (ADR-0059, contratos 0.78.0) |
| 8 | Apuração de CBS e IBS e retenções na fonte | **No ar** desde 20/12, validada (ADR-0057, contratos 0.76.0, publicação 130) |
| 9 | Comercial: funil, orçamentos e campanhas | Espera a palavra do proprietário e o WhatsApp oficial |

## 3. Etapa 1: menu, Frente de caixa, acessos e nota substituta

### 3.1 Menu (`apps/web/src/config/navigation.ts`)

| Grupo | Itens |
|---|---|
| Visão geral | Dashboard |
| Atendimento | Pacientes, Agendamentos, Aplicações, Envios ao DataSUS |
| Comercial | Vendas, Pacotes e planos, Empresas e convênios (o CRM saiu em 19/12/2026 e o nome perdeu "e marketing" em 20/12/2026, a pedido do proprietário) |
| Suprimentos e estoque | Catálogo de vacinas, Estoque e lotes, Transferências entre unidades, Perdas e avarias, Compras, Fornecedores |
| Financeiro | Frente de caixa, Fluxo de caixa, Contas a pagar, Contas a receber |
| Fiscal | Notas emitidas, Emitidas e recebidas, Notas de entrada (XML) (etapa 3), Configuração fiscal |
| Contábil | Exportação contábil |
| Gestão e administração | Relatórios, Unidades, Usuários, Papéis e permissões, Auditoria, Importar planilhas, Configurações |

- **Estabelecimento ativo no menu lateral** (`unit-selector.tsx`): unidade, Matriz ou Filial e CNPJ, com a troca ali mesmo.
  Com o menu recolhido ou no celular, o seletor vai para o cabeçalho; nunca aparecem dois. Matriz ou filial vem do número
  de ordem do CNPJ (`cnpjEstablishment`). Estoque, caixa e notas já eram da unidade ativa (`X-Unit-Id`), e cada unidade tem
  um CNPJ só.
- **O menu só mostra tela que existe.** Um item novo aparece quando a etapa dele é entregue.
- **"Fluxo de caixa" ficou**, embora não estivesse na tabela do plano: é a tela de entrada do Financeiro de hoje.
- **Item só da rede** (`network: true`) aparece com a permissão num vínculo de rede. Antes, o menu olhava só a unidade.
- **`/vendas/caixa` agora é `/caixa`.** O endereço antigo redireciona e leva junto a venda a receber, se os dados forem
  válidos.
- **A Exportação contábil saiu da janela do Fiscal** e virou a tela `/contabil/exportacao`. No Fiscal ficou um link.

### 3.2 Acessos

| Papel | Financeiro | Fiscal | Contábil |
|---|---|---|---|
| Administrador da rede e Financeiro | Sim | Sim | Sim |
| Gerente de unidade | Consulta da unidade e o próprio caixa | Notas da unidade | Não |
| Recepção e Caixa | Só a Frente de caixa | Não | Não |
| Aplicador | Não | Não | Não |
| Auditor | Leitura | Leitura | Só quando houver leitura do Contábil; a exportação, não |

- **Nenhuma permissão mudou.** O Gerente já não tinha nada do Contábil. O que mudou é a regra: ela dava a ele todo código
  `.read` novo, e agora é uma lista (`MANAGER_READS`).
- **O teste confere cada papel em cada módulo** (`system-roles.test.ts`). Módulo novo quebra o teste até alguém decidir.

### 3.3 Nota substituta depois da devolução parcial

- **O defeito:** concluída a devolução, a venda fica `partially_refunded`, e a emissão só aceitava `paid`. Cancelada a nota
  original, a substituta pelo valor que ficou era recusada.
- **A correção:** uma regra só, `saleAcceptsFiscalDocument`, na emissão, na prévia e no balcão.
- **A substituta é manual:** cancelar a original e usar **Emitir nota fiscal** na venda.
- **Limite conhecido:** depois do cancelamento, o balcão mostra a nota cancelada e não avisa que falta a substituta.

## 4. O que ficou para depois

- **Etapa 0:** o código está no commit `1ebd2923`. A planilha Excel sem biblioteca nova (`src/lib/files/xlsx.ts`) e a leitura
  do CST no XML servem de base para as etapas 3 e 5.
- **Para o contador rever quando for contratado:** serviço único ou separado, retenção na sede do cliente, declaração da
  antecipação com a nota por dose, receita das doses vencidas e não usadas, e o crédito presumido (até junho de 2027).
- **Não confirmado em fonte oficial:** o texto do CFOP 5.152, o ICMS da transferência em Alagoas e o regulamento da
  antecipação da CBS/IBS.
