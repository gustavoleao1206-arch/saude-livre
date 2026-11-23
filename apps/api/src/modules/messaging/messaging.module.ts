import { Module } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { MaintenanceModule } from '../../core/maintenance/maintenance.module.js';
import { InboundMessagesService } from './inbound-messages.service.js';
import { MessageQueueService } from './message-queue.service.js';
import {
  DisabledMessagingProvider,
  MESSAGING_PROVIDER,
  MetaMessagingProvider,
  type MessagingProvider,
  SimulatedMessagingProvider,
} from './messaging-provider.js';
import { WhatsappWebhookController } from './whatsapp-webhook.controller.js';

/** Canal de mensagens do serviço (ADR-0019): WhatsApp simulado, desligado ou oficial; a fila e o webhook. */
@Module({
  imports: [MaintenanceModule],
  controllers: [WhatsappWebhookController],
  providers: [
    MessageQueueService,
    InboundMessagesService,
    {
      // ADR-0019: o WhatsApp oficial só com a contratação (os valores vêm do ambiente do servidor).
      provide: MESSAGING_PROVIDER,
      inject: [APP_ENV],
      useFactory: (env: Env): MessagingProvider =>
        env.WHATSAPP_PROVIDER === 'meta'
          ? new MetaMessagingProvider({
              apiUrl: env.WHATSAPP_API_URL,
              phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID!,
              accessToken: env.WHATSAPP_ACCESS_TOKEN!,
              appSecret: env.WHATSAPP_APP_SECRET!,
              verifyToken: env.WHATSAPP_VERIFY_TOKEN!,
            })
          : env.WHATSAPP_PROVIDER === 'simulated'
            ? new SimulatedMessagingProvider()
            : new DisabledMessagingProvider(),
    },
  ],
  exports: [MESSAGING_PROVIDER, MessageQueueService, InboundMessagesService],
})
export class MessagingModule {}
