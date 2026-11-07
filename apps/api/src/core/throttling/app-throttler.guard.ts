import { type ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';
import { ProblemException } from '../errors/problem.exception.js';

/** ThrottlerGuard com a resposta do catálogo: 429 `auth.rate_limited` + `retryAfterSeconds`. */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected override throwThrottlingException(_context: ExecutionContext, detail: ThrottlerLimitDetail): Promise<void> {
    throw new ProblemException('auth.rate_limited', { retryAfterSeconds: Math.max(1, detail.timeToBlockExpire) });
  }
}
