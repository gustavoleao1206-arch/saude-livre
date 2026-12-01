import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * (ADR-0019) O webhook do WhatsApp chega sem sessão nem tenant. Estas consultas usam as funções
 * `outbound_message_by_provider_id` e `outbound_message_by_phone_hash` (SECURITY DEFINER, dona sl_owner), que
 * devolvem SÓ o tenant e a mensagem de um envio. O tratamento segue numa transação do próprio tenant
 * (`TenantDb.runAs`), com o RLS de sempre.
 */
@Injectable()
export class MessageLookupService {
  constructor(private readonly prisma: PrismaService) {}

  async byProviderId(providerMessageId: string): Promise<{ tenantId: string; messageId: string } | null> {
    const [row] = await this.prisma.$queryRaw<{ tenantId: string; messageId: string }[]>`
      SELECT tenant_id::text AS "tenantId", message_id::text AS "messageId"
        FROM outbound_message_by_provider_id(${providerMessageId}::text)`;
    return row ?? null;
  }

  /** A última mensagem enviada ao número em cada rede (o "SAIR" digitado sem responder a uma mensagem). */
  async byPhoneHash(hash: Uint8Array, since: Date): Promise<{ tenantId: string; messageId: string }[]> {
    return this.prisma.$queryRaw<{ tenantId: string; messageId: string }[]>`
      SELECT tenant_id::text AS "tenantId", message_id::text AS "messageId"
        FROM outbound_message_by_phone_hash(${Buffer.from(hash)}::bytea, ${since}::timestamptz)`;
  }

  /** (M07) A rede e o link em vigor pelo hash do token do feed .ics (sem sessão: SECURITY DEFINER). */
  async calendarFeedByTokenHash(hash: Uint8Array): Promise<{ tenantId: string; feedId: string } | null> {
    const [row] = await this.prisma.$queryRaw<{ tenantId: string; feedId: string }[]>`
      SELECT tenant_id::text AS "tenantId", feed_id::text AS "feedId" FROM calendar_feed_by_token_hash(${hash})`;
    return row ?? null;
  }
}
