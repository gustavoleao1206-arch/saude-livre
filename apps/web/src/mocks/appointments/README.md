# Mock da agenda (T-0028)

Somente para testes. A aplicação importa a fachada real de `features/appointments/data.ts`.

- `createAppointmentsMock(session, store?)` implementa `AppointmentsData` e usa os esquemas de `@sl/contracts`.
- `makeAppointmentsStore(session, now?)` cria uma base sintética isolada, com grade útil, uma pessoa adulta, uma vacina, um direito pendente e um lote. O relógio é injetável.
- O argumento `store` permite testar pacientes inativos, responsáveis legais, oposição ao WhatsApp, estoque, datas mínimas por vacina, unidades e permissões sem acessar a rede.
- Sem `store`, a base em memória é separada por tenant. `resetAppointmentsMocks()` limpa essas bases.
- `processAppointmentsQueue(store)` processa as confirmações da véspera dentro da janela local das 8h às 20h. Sempre marca a mensagem como simulada e nunca faz envio. Sem destinatário, WhatsApp ou com oposição, registra a mensagem como não enviada.
- Reservas consomem a disponibilidade do lote válido na data, em ordem FEFO. Remarcação recusada restaura a base; cancelamento e falta devolvem a dose pendente e liberam a reserva.

A base não integra os stores de vendas/aplicações. A confirmação da venda na chegada e o consumo pela aplicação devem ser conferidos pelo Claude na API fictícia dos E2E e nos testes da API real. Não há worker de produção, webhook nem persistência neste mock.
