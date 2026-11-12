import { describe, expect, it } from 'vitest';
import { expandIpv6, ipHint, ipRateKey, normalizeIp } from './client-info.js';

describe('IP do cliente (exibição, auditoria e limites)', () => {
  it('normalizeIp: IPv4 mapeado em IPv6 vira IPv4; valor inválido vira null', () => {
    expect(normalizeIp('::ffff:203.0.113.10')).toBe('203.0.113.10');
    expect(normalizeIp('2001:db8::1')).toBe('2001:db8::1');
    expect(normalizeIp('não é ip')).toBeNull();
    expect(normalizeIp(undefined)).toBeNull();
  });

  it('expandIpv6: expande "::", IPv4 embutido e zona', () => {
    expect(expandIpv6('::1')).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(expandIpv6('::')).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(expandIpv6('2804::abcd')).toEqual([0x2804, 0, 0, 0, 0, 0, 0, 0xabcd]);
    expect(expandIpv6('2804:14c:65:8000::1')).toEqual([0x2804, 0x14c, 0x65, 0x8000, 0, 0, 0, 1]);
    expect(expandIpv6('fe80::1%eth0')).toEqual([0xfe80, 0, 0, 0, 0, 0, 0, 1]);
    expect(expandIpv6('64:ff9b::192.0.2.33')).toEqual([0x64, 0xff9b, 0, 0, 0, 0, 0xc000, 0x221]);
    expect(expandIpv6('2001:db8:0:0:0:0:0:7')).toEqual([0x2001, 0xdb8, 0, 0, 0, 0, 0, 7]);
    expect(expandIpv6('203.0.113.10')).toBeNull();
  });

  it('ipHint: IPv4 com dois octetos; IPv6 com os dois primeiros grupos JÁ expandidos', () => {
    expect(ipHint('177.12.34.56')).toBe('177.12.x.x');
    expect(ipHint('::ffff:177.12.34.56')).toBe('177.12.x.x');
    expect(ipHint('2804:14c:65:8000::1')).toBe('2804:14c:x:x');
    // Antes da correção: "1:0:x:x" (o "::" não era expandido) e "2804:abcd:x:x" (último grupo).
    expect(ipHint('::1')).toBe('0:0:x:x');
    expect(ipHint('2804::abcd')).toBe('2804:0:x:x');
    expect(ipHint('fe80::1%eth0')).toBe('fe80:0:x:x');
    expect(ipHint(null)).toBeNull();
    expect(ipHint('lixo')).toBeNull();
  });

  it('ipRateKey: IPv4 inteiro; IPv6 agrupado por /64 (o cliente controla os 64 bits finais)', () => {
    expect(ipRateKey('203.0.113.10')).toBe('203.0.113.10');
    expect(ipRateKey('::ffff:203.0.113.10')).toBe('203.0.113.10');
    const a = ipRateKey('2001:db8:aa:bb:1:2:3:4');
    expect(a).toBe('2001:db8:aa:bb::/64');
    expect(ipRateKey('2001:db8:aa:bb::ffff')).toBe(a);
    expect(ipRateKey('2001:0db8:00aa:00bb:dead:beef:0:1')).toBe(a);
    expect(ipRateKey('2001:db8:aa:bc::1')).not.toBe(a);
    expect(ipRateKey('::1')).toBe('0:0:0:0::/64');
    expect(ipRateKey(undefined)).toBe('desconhecido');
  });
});
