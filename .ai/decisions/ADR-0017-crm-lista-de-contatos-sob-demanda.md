# ADR-0017 — CRM, modo A: lista de contatos da recepção calculada sob demanda

- **Status:** aceito (22/11/2026)
- **Contexto do pedido:** o proprietário disse "Comece a trabalhar o módulo Pacotes e CRM" (22/11) e aprovou C9 a C12 como recomendadas. Já valiam C2 (começar pela lista, sem envio automático), C4 (termo novo, minuta do Claude, aprovação do jurídico) e C7 (com preço).
- **Documento:** `.ai/architecture/M11-chatbot.md`, seção 3.1.
- **Contratos:** 0.12.0 (`crm.ts`).

## Decisão

### 1. Duas listas por unidade, sem envio automático

| Lista | Consentimento | Quem entra |
|---|---|---|
| **Doses compradas** (`purchased`) | `vaccination_reminders` (existe, M02) | Direito de dose ainda a aplicar, vendido na unidade, de uma linha que a pessoa já pode tomar pelo calendário |
| **Oportunidades** (`offers`) | `vaccine_history_offers` (**nova**, C4) | Linha "pode tomar agora" sem direito a aplicar da mesma linha, na unidade da pessoa (C9), com o preço vigente (C7) |

- A recepção liga ou escreve pelo canal autorizado e registra o resultado. O sistema não manda nada.
- **Finalidade nova:** sem termo publicado dela, ninguém a autoriza e a lista de oportunidades fica vazia. Assim o código não depende do jurídico; o **uso** depende.

### 2. Cálculo sob demanda, sem tabela derivada

A cada leitura, numa transação:
1. o último registro de consentimento de cada pessoa para a finalidade da lista (`DISTINCT ON`, com índice novo por finalidade);
2. as pessoas ativas;
3. os cadastros marcados como duplicados delas, cujas doses e vendas contam para a pessoa;
4. no menor, o responsável que autorizou e os vínculos legais vigentes;
5. a unidade da pessoa (C9):
   - a da última aplicação não estornada, na rede;
   - senão, a da última venda em que ela é beneficiária;
   - senão, a do cadastro;
6. as doses da rede inteira:
   - aplicações não estornadas, com as linhas pela vacina do catálogo atual, como no cartão;
   - doses de outro local não anuladas;
7. `vaccinationStatus()` dos contratos, a mesma função do cartão (ADR-0014);
8. os direitos de dose ainda a aplicar (pendente, agendado, reservado);
9. os contatos recentes;
10. os preços vigentes da unidade.

A ordem e a página são feitas em memória. O cursor é cifrado (tem o nome) e preso à lista, ao tenant e ao usuário.

**Por que sob demanda, e não um retrato diário:**
- a lista acompanha na hora a aplicação, o estorno, a dose de outro local e a revogação. Ninguém é contatado com base num consentimento já retirado;
- não há uma segunda cópia do dado de saúde para manter coerente e proteger;
- **medição:** com 5 mil pessoas com consentimento numa unidade e duas doses de outro local cada, a primeira página levou p50 314 ms e p95 355 ms (`test/perf/crm-contact-list.perf.test.ts`). O limite do teste é 2 s.

**Consequência:** se uma unidade passar de dezenas de milhares de pessoas com consentimento e o p95 passar do limite, a lista vira um retrato diário, calculado de madrugada pelo padrão dos jobs (`JobTenantsService`), com a revogação tirando a pessoa na hora.

### 3. O "pode contatar?" é o do M02

- A lista usa `consentStatuses()` do M02. A pessoa entra só se estiver ativa, se o canal estiver autorizado, se quem autorizou ainda valer e se houver o contato do canal.
- **Quem autorizou ainda vale:**
  - o titular maior de idade;
  - no menor, um responsável legal efetivo.
- **O contato mostrado é o de quem vai atender:** a própria pessoa ou o responsável que autorizou. Só aparecem os contatos dos canais autorizados.

### 4. O registro do contato (`crm_contacts`)

- **Conteúdo:** unidade, pessoa, quem atendeu, lista, canal, linhas do cartão e resultado. Sem texto livre: a conversa não fica no sistema.
- **Só inclusão:** a guarda no banco recusa UPDATE e DELETE e exige que quem registra seja a pessoa da sessão. RLS com FORCE; `sl_readonly` sem acesso.
- **A API confere de novo, com a pessoa travada,** que ela está na lista, que o canal está autorizado e que as linhas são dela.
- **Resultados:**
  - **vai à unidade, comprou ou agendou, sem interesse:** a pessoa foi alcançada e sai das duas listas por 30 dias (C10);
  - **não atendeu, contato errado:** a pessoa fica na lista, com o último contato à mostra;
  - **não quer mais receber:** revoga, na mesma transação e pelo fluxo do M02, a finalidade da lista inteira (todos os canais). O registro tem a origem `crm_contact`, e o banco só aceita essa origem sem canal.

### 5. Permissões e auditoria

- **Permissões:**
  - `crm.read` (que já existia) dá a lista e o histórico;
  - `crm.contact` (nova) registra o contato;
  - as duas são de unidade e vão para a Recepção e o Gerente (C11), pelo seed nas redes existentes.
- **Não sensíveis:** a Recepção, de MFA opcional, trabalha a lista. Em compensação, a lista mostra só as doses a tomar, sem o histórico e sem CPF. A leitura pede o token CSRF, como o cartão.
- **Auditoria, sem nomes e sem as linhas do cartão:**
  - `crm.contact_list_viewed` grava a lista e a quantidade;
  - `crm.contact_registered` grava a lista, o canal, o resultado e se revogou;
  - a revogação também grava `patient.consent_recorded`, com a origem `crm_contact`.

## Alternativas descartadas

- **Retrato diário desde o início:** fica para quando o volume pedir. Hoje traria atraso (um dia) e uma cópia do dado de saúde.
- **Reaproveitar o termo "Ofertas e promoções":** ele não diz que o histórico de vacinas é usado (LGPD art. 11, consentimento específico).
- **Texto livre no contato:** atrairia informação de saúde e conversas para o banco sem necessidade.
- **Permissões sensíveis:** tirariam a Recepção da lista (os papéis de MFA opcional não recebem permissão sensível), contra a decisão C11.

## Pendências

- **Termo:** o jurídico aprova o texto (`.ai/legal/termo-historico-vacinal-minuta.md`); depois, o administrador o publica em Configurações.
- **Regras do calendário:** o RT valida as regras da situação vacinal, que decidem quem entra nas listas.
- **Telas (T-0026, Codex):** a lista com os dois filtros, o registro do contato e o histórico.
- **Modo B (mensagens automáticas):** decisões C1, C5, C6 e C8.
