import { Global, Module } from '@nestjs/common';
import { PaymentKeyCipher } from './payment-key.js';
import { BlindIndex, PiiCipher } from './pii.js';
import { SecretBox } from './secret-box.js';

/** Cifragem de segredos (TOTP), de identificadores pessoais e da chave PIX de devolução (ADR-0009), com o índice cego. */
@Global()
@Module({
  providers: [SecretBox, PiiCipher, BlindIndex, PaymentKeyCipher],
  exports: [SecretBox, PiiCipher, BlindIndex, PaymentKeyCipher],
})
export class CryptoModule {}
