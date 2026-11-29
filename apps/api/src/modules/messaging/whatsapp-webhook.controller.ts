import { Controller, Get, HttpCode, HttpStatus, Inject, Post, Query, Req, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../../core/auth/request-auth.js';
import { SignedWebhook } from '../../core/auth/csrf.guard.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { ApiProblems } from '../../core/serialization/response-schema.decorator.js';
import { InboundMessagesService } from './inbound-messages.service.js';
import { MESSAGING_PROVIDER, type MessagingProvider } from './messaging-provider.js';

/**
 * Webhook do WhatsApp oficial (ADR-0019), fora da sessão. Só existe no modo real (`WHATSAPP_PROVIDER=meta`); nos
 * outros modos responde como rota inexistente. O POST confere a assinatura `X-Hub-Signature-256` (HMAC-SHA256 do
 * corpo cru com o segredo do aplicativo) antes de qualquer efeito; o corpo cru vem do `express.raw` desta rota
 * (`configureApp`). É do provedor, não do web (o cliente do web não a usa).
 */
@ApiTags('webhooks')
@Public()
@SignedWebhook()
@Controller({ path: 'webhooks/whatsapp', version: '1' })
export class WhatsappWebhookController {
  constructor(
    @Inject(MESSAGING_PROVIDER) private readonly provider: MessagingProvider,
    private readonly inbound: InboundMessagesService,
  ) {}

  /** Verificação da inscrição: devolve o `hub.challenge` quando o token confere. */
  @Get()
  @ApiOperation({
    operationId: 'verifyWhatsappWebhook',
    summary: 'Verificação da inscrição do webhook do WhatsApp (só no modo real): devolve o desafio',
  })
  @ApiOkResponse({ description: 'O desafio, em texto', content: { 'text/plain': { schema: { type: 'string' } } } })
  @ApiProblems('resource.not_found', 'access.forbidden')
  verify(
    @Query('hub.mode') mode: string | undefined,
    @Query('hub.verify_token') token: string | undefined,
    @Query('hub.challenge') challenge: string | undefined,
    @Res() res: Response,
  ): void {
    if (this.provider.mode !== 'meta') throw new ProblemException('resource.not_found');
    if (mode !== 'subscribe' || !this.provider.verifyToken(token) || !challenge || !/^[\w-]{1,100}$/.test(challenge)) {
      throw new ProblemException('access.forbidden');
    }
    res.status(HttpStatus.OK).type('text/plain').send(challenge);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'receiveWhatsappWebhook',
    summary:
      'Situação das mensagens e respostas pelo WhatsApp (só no modo real; a assinatura X-Hub-Signature-256 substitui o CSRF)',
  })
  @ApiOkResponse({ description: 'Recebido (sem corpo)' })
  @ApiProblems('resource.not_found', 'access.forbidden', 'validation_failed')
  async receive(@Req() req: Request): Promise<void> {
    if (this.provider.mode !== 'meta') throw new ProblemException('resource.not_found');
    const raw = Buffer.isBuffer(req.body) ? req.body : null;
    const header = req.headers['x-hub-signature-256'];
    if (!raw || !this.provider.verifySignature(raw, typeof header === 'string' ? header : undefined)) {
      throw new ProblemException('access.forbidden');
    }
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new ProblemException('validation_failed');
    }
    await this.inbound.handle(payload);
  }
}
