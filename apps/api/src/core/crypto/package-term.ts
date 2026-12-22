import { createHash, createHmac } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { AeadBox, type Bytes, deriveSubkey } from './secret-box.js';

export interface PackageTermOwner {
  readonly tenantId: string;
  readonly documentId: string;
}

const aadOf = (o: PackageTermOwner, part: string): string => `package-term:${o.tenantId}:${o.documentId}:${part}`;

/**
 * ADR-0065: o termo enviado traz CPF e contato de quem assina. Fica cifrado (AES-256-GCM, subchave própria), preso à
 * rede e ao documento. Os resumos por campo são HMAC com outra subchave: dizem que o dado mudou, sem revelar o dado.
 */
@Injectable()
export class PackageTermCipher {
  private readonly box: AeadBox;
  private readonly digestKey: Buffer;

  constructor(@Inject(APP_ENV) env: Pick<Env, 'DATA_ENCRYPTION_KEY'>) {
    this.box = new AeadBox(deriveSubkey(env.DATA_ENCRYPTION_KEY, 'sl:package-term:v1'));
    this.digestKey = deriveSubkey(env.DATA_ENCRYPTION_KEY, 'sl:package-term-review:v1');
  }

  seal(owner: PackageTermOwner, content: string): Bytes {
    return this.box.seal(gzipSync(Buffer.from(content, 'utf8')), aadOf(owner, 'content'));
  }

  open(owner: PackageTermOwner, sealed: Uint8Array): string {
    return gunzipSync(this.box.open(sealed, aadOf(owner, 'content'))).toString('utf8');
  }

  /** Comprovante do provedor para uma assinatura. */
  sealReceipt(owner: PackageTermOwner, role: string, receipt: string): Bytes {
    return this.box.seal(Buffer.from(receipt, 'utf8'), aadOf(owner, `receipt:${role}`));
  }

  openReceipt(owner: PackageTermOwner, role: string, sealed: Uint8Array): string {
    return this.box.open(sealed, aadOf(owner, `receipt:${role}`)).toString('utf8');
  }

  /** Resumo de um dado, separado por rede e por campo. */
  digest(tenantId: string, field: string, value: string): string {
    return createHmac('sha256', this.digestKey)
      .update(`${tenantId}:${field}:${value}`)
      .digest('base64url')
      .slice(0, 22);
  }
}

export const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
