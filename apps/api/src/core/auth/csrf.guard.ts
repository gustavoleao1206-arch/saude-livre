import { type CanActivate, type ExecutionContext, Inject, Injectable, Logger, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CSRF_HEADER, CSRF_HEADER_VALUE } from '@sl/contracts';
import type { Request } from 'express';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { ProblemException } from '../errors/problem.exception.js';
import { PUBLIC_ROUTE } from './request-auth.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const CSRF_ON_READ = 'sl:csrf-on-read';

/**
 * (M02 3.5) Exige a proteção CSRF também no GET: rotas de leitura com efeito (ex.: abrir um
 * cadastro grava "quem abriu" e conta no limite diário). Um link de outro site aberto como
 * navegação (`Sec-Fetch-Site: cross-site`, sem o cabeçalho) não age em nome do usuário.
 */
export const RequireCsrfOnRead = (): MethodDecorator & ClassDecorator => SetMetadata(CSRF_ON_READ, true);

export const CSRF_SIGNED_WEBHOOK = 'sl:csrf-signed-webhook';

/**
 * (ADR-0019) Rota de webhook de um provedor (servidor a servidor, sem navegador nem cookie): sem a proteção CSRF,
 * porque a rota confere a assinatura do corpo antes de qualquer efeito. Só vale junto com `@Public()`.
 */
export const SignedWebhook = (): MethodDecorator & ClassDecorator => SetMetadata(CSRF_SIGNED_WEBHOOK, true);

/**
 * Proteção CSRF (ADR-0005, M01 3.4) em POST/PUT/PATCH/DELETE — inclusive no login:
 * 1. cabeçalho `x-sl-requested-with: fetch` obrigatório (um formulário ou `<img>` de outro site
 *    não consegue enviá-lo, e o `fetch` entre origens exigiria um preflight CORS, desligado);
 * 2. `Origin`, quando presente, igual a `APP_ORIGIN`;
 * 3. sem `Origin`, só passa cliente que não é navegador (ex.: o servidor do Next): se o
 *    navegador declarar `Sec-Fetch-Site` diferente de `same-origin`/`none`, recusa.
 * Somado ao `SameSite=Lax` do cookie. Falha → 403 `auth.csrf_failed`.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  private readonly logger = new Logger('CsrfGuard');
  private readonly appOrigin: string;

  constructor(
    @Inject(APP_ENV) env: Env,
    private readonly reflector: Reflector,
  ) {
    this.appOrigin = new URL(env.APP_ORIGIN).origin;
  }

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<Request>();
    const onRead = this.reflector.getAllAndOverride<boolean>(CSRF_ON_READ, [context.getHandler(), context.getClass()]);
    const signed = this.reflector.getAllAndOverride<boolean>(CSRF_SIGNED_WEBHOOK, [
      context.getHandler(),
      context.getClass(),
    ]);
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (signed && isPublic) return true;
    if (SAFE_METHODS.has(req.method) && !onRead) return true;

    const reason = this.check(req);
    if (reason) {
      this.logger.warn({ reason, method: req.method }, 'Requisição recusada pela proteção CSRF');
      throw new ProblemException('auth.csrf_failed');
    }
    return true;
  }

  private check(req: Request): string | null {
    if (req.headers[CSRF_HEADER] !== CSRF_HEADER_VALUE) return 'cabeçalho ausente';
    const origin = req.headers.origin;
    if (origin !== undefined) return origin === this.appOrigin ? null : 'origem diferente';
    const site = req.headers['sec-fetch-site'];
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return 'navegador de outro site';
    return null;
  }
}
