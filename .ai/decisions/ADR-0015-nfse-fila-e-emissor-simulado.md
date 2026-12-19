# ADR-0015 — NFS-e: configuração por CNPJ, fila na venda paga e emissor simulado

- **Status:** aceito (22/11/2026)
- **Contexto do pedido:** o proprietário disse "pode começar" (22/11) para o M13 com um emissor simulado, enquanto F3 (certificado A1) e F6 (exportação contábil) se resolvem.
- **Decisões que valem:** F1 (vacina como serviço, só NFS-e), F2 (emissor nacional gratuito), F4 (emissão no pagamento), F5 (antes da virada do ERP) e F7 (Lucro Real), em `.ai/architecture/M13-fiscal.md`.

## Decisão

### 1. Configuração fiscal por CNPJ (`fiscal_settings`)

- **Campos de cada CNPJ** (`legal_entities`):
  - emissão automática ligada ou desligada, e desde quando;
  - inscrição municipal;
  - código IBGE do município;
  - regime (Lucro Real por padrão, F7);
  - código de tributação nacional do serviço e a descrição;
  - alíquota do ISS;
  - alíquotas de teste da CBS e do IBS de 2026 (0,90% e 0,10%, a confirmar com o contador).
- **Quem configura:** só quem tem `fiscal.settings.manage`, na rede, que é sensível (pede MFA). Cada mudança fica na auditoria.
- **Sem certificado:** a configuração não guarda certificado. O certificado A1 espera a decisão F3 e nunca vai para o repositório.

### 2. A nota nasce quando a venda fica paga (F4)

- **Gatilho:** um gatilho no banco (`sales_fiscal_enqueue`) põe a nota na fila (`fiscal_documents`, situação `queued`) quando a venda passa a `paid`.
  - Assim, nenhum caminho de pagamento fica de fora: caixa, baixa ou correção.
  - O gatilho age só quando o CNPJ da venda tem a emissão ligada e o total é maior que zero.
- **Uma nota válida por venda** (desde o ADR-0055, também uma por dose de pacote, quando o CNPJ escolhe a nota em cada dose)**:** um índice único parcial garante isso; a cancelada não conta.
- **O que a nota já guarda:** o valor, as alíquotas e os tributos calculados, o código do serviço e o tomador. O tomador é a pessoa pagadora (nome civil) ou a empresa (razão social), com a referência ao cadastro. O CPF não é copiado: o emissor real o lê do cadastro cifrado na hora de emitir.
- **Vendas antigas ou cancelada:** para uma venda paga antes de ligar a emissão, ou depois de uma nota cancelada (substituição), `POST /fiscal/documents` põe a nota na fila à mão (`fiscal.write`).

### 3. A fila é processada fora do pedido (`FiscalQueueService`)

- **A cada 30 segundos**, como as outras rotinas (`JobTenantsService`), em três passos:
  1. **reservar:** uma transação marca até 20 notas `queued` como `processing`;
  2. **emitir:** chamar o emissor fora da transação do banco;
  3. **gravar:** outra transação grava `authorized` ou `rejected`, com auditoria sem ator.
- **Recuperação:** uma nota esquecida em `processing` por mais de 10 minutos volta para a fila.
- **Nos testes:** a rotina não liga sozinha; o teste chama `runOnce()`.

### 4. Emissor por adaptador (`FiscalProvider`), como a consulta de CPF (ADR-0012)

| `FISCAL_PROVIDER` | Quando | O que faz |
|---|---|---|
| `simulated` | Padrão fora de produção; **recusado em produção** | Autoriza com um número em sequência por CNPJ e uma chave fictícia que começa com `SIM`. Recusa o código de serviço `999999` (para testar a rejeição). A nota fica marcada "simulada, sem valor fiscal" |
| `disabled` | Padrão em produção | Não processa a fila: as notas ficam `queued` até o emissor real existir |
| emissor nacional | Depois de F3 | O próximo adaptador |

### 5. As mudanças da nota

| Mudança | Quem e como |
|---|---|
| `queued` → `processing` → `authorized` ou `rejected` | A rotina |
| `rejected` → `queued` | `POST /fiscal/documents/:id/retry`, depois de corrigir a configuração (`fiscal.write`). A nota pega de novo o código e as alíquotas da configuração atual; valor e tomador não mudam |
| `authorized` → `cancelled` | `POST /fiscal/documents/:id/cancel`, com motivo de 15 a 255 caracteres, como o padrão nacional pede (`fiscal.write`, sensível) |

- **Guarda no banco:** só essas mudanças são aceitas. Valor, tomador e tributos não mudam depois de criados, e nada se exclui.

### 6. Permissões (módulo `fiscal`)

| Permissão | Para que serve | Quem recebe |
|---|---|---|
| `fiscal.read` | Ler as notas da unidade; já existia desde o M01 e é sensível | Financeiro, Gerente, Auditor e Administrador |
| `fiscal.write` | Pôr na fila, reenviar e cancelar, na unidade; sensível | Financeiro, Gerente e Administrador |
| `fiscal.settings.manage` | Configurar os CNPJs; rede e sensível | Financeiro e Administrador |

## Fica para depois

- **F3:** o certificado A1 e o adaptador do emissor nacional, primeiro em homologação.
- **Cancelamento automático:** a nota se cancela sozinha quando a venda é devolvida. Na v1, o financeiro cancela à mão, com motivo.
- **Fatura da empresa cliente:** a nota por fatura (item 6 do M13).
- **F6:** a exportação contábil.
- **XML e PDF (DANFSe):** vêm com o emissor real.
