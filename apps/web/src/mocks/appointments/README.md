# Mock da agenda (T-0028 / T-0031)

Somente para testes. A aplicação importa a fachada real de `features/appointments/data.ts`.

- `createAppointmentsMock(session, store?)` implementa `AppointmentsData` e usa os esquemas de `@sl/contracts`.
- `makeAppointmentsStore(session, now?)` cria uma base sintética isolada, com grade útil, uma pessoa adulta, duas vacinas com suas linhas do cartão, um direito pendente e um lote. As próximas doses incluem hepatite B em dois dias (`upcoming`) e influenza no dia atual (`due`). O relógio é injetável.
- O argumento `store` permite testar pacientes inativos, responsáveis legais, oposição ao WhatsApp, estoque, datas mínimas por vacina, unidades e permissões sem acessar a rede.
- Sem `store`, a base em memória é separada por tenant. `resetAppointmentsMocks()` limpa essas bases.
- `processAppointmentsQueue(store)` processa as confirmações da véspera dentro da janela local das 8h às 20h. Sempre marca a mensagem como simulada e nunca faz envio. Sem destinatário, WhatsApp ou com oposição, registra a mensagem como não enviada.
- Reservas consomem a disponibilidade do lote válido na data, em ordem FEFO. Remarcação recusada restaura a base; cancelamento e falta devolvem a dose pendente e liberam a reserva.

A base não integra os stores de vendas/aplicações. A confirmação da venda na chegada e o consumo pela aplicação devem ser conferidos pelo Claude na API fictícia dos E2E e nos testes da API real. Não há worker de produção, webhook nem persistência neste mock.

## Próximas doses

`nextDoses({ unitId, patientId })` valida a consulta por `AppointmentNextDosesQuerySchema`, exige `appointments.manage` na unidade ativa e devolve `resource.not_found` (404) para pessoa desconhecida. Não exige `applications.read`, `stock.read` nem `appointments.read`. A resposta passa por `AppointmentNextDosesSchema`, contém somente os campos desse contrato e não expõe histórico ou cadastro.

- `MockPatient.birthDate = null` produz `unavailable: "no_birth_date"` e lista vazia.
- `MockPatient.nextDoses = []` produz lista vazia com `unavailable: null`.
- `nextDoses` guarda as linhas sintéticas (grupo, dose, data e nota); a situação é calculada comparando `dueFrom` com o dia da unidade, usando o relógio injetável. Não recalcula um calendário clínico a partir do nascimento/histórico.
- `vaccines.cardGroup` associa as vacinas à linha; somente `active: true` entra em `vaccineIds`, incluindo todas as vacinas ativas daquela linha.
- `MockPatient.due` continua alimentando o aviso `before_due_date` ao criar o agendamento. A base inicial usa as mesmas datas das sugestões; ao alterar cenários de intervalo nos testes, mantenha os dois campos coerentes.
- Tudo fica em memória, com dados sintéticos, sem rede, console ou armazenamento local. O mock não substitui a auditoria e as regras clínicas da API real.
