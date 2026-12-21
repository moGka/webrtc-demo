import { describe, expect, it } from 'vitest';
import { enrichSdpWithLanIp, isLoopbackIpv4, normalizeIpv4 } from './sdpEnrich';

describe('sdpEnrich', () => {
  it('normalizes IPv4-mapped IPv6 and rejects invalid or IPv6-only addresses', () => {
    expect(normalizeIpv4('::ffff:10.0.0.76')).toBe('10.0.0.76');
    expect(normalizeIpv4('10.0.1.44')).toBe('10.0.1.44');
    expect(normalizeIpv4('::1')).toBeNull();
    expect(normalizeIpv4('0.0.0.0')).toBeNull();
    expect(normalizeIpv4('fe80::1')).toBeNull();
    expect(normalizeIpv4(undefined)).toBeNull();
    expect(isLoopbackIpv4('127.0.0.1')).toBe(true);
    expect(isLoopbackIpv4('10.0.1.44')).toBe(false);
  });

  it('appends sibling IPv4 host candidates for .local mDNS entries while preserving CRLF', () => {
    const sdp = [
      'v=0',
      'a=candidate:12345 1 udp 2113937151 abc-def.local 54321 typ host generation 0 network-cost 999',
      'a=candidate:67890 1 tcp 1518280447 abc-def.local 9 typ host tcptype active generation 0',
      '',
    ].join('\r\n');

    const enriched = enrichSdpWithLanIp(sdp, '::ffff:10.0.1.44');
    expect(enriched).toContain('\r\n');
    const lines = enriched.split('\r\n');
    expect(lines).toContain(
      'a=candidate:12345 1 udp 2113937151 abc-def.local 54321 typ host generation 0 network-cost 999',
    );
    expect(lines).toContain(
      'a=candidate:lan12345 1 udp 2113937051 10.0.1.44 54321 typ host generation 0 network-cost 999',
    );
    // TCP candidate should not be duplicated
    expect(lines.filter((l) => l.includes('67890'))).toHaveLength(1);
  });

  it('does not duplicate when IPv4:port host candidate already exists', () => {
    const sdp = [
      'v=0',
      'a=candidate:111 1 udp 2113937151 10.0.0.76 50000 typ host generation 0',
      'a=candidate:222 1 udp 2113937051 foo.local 50000 typ host generation 0',
      '',
    ].join('\r\n');

    const enriched = enrichSdpWithLanIp(sdp, '10.0.0.76');
    const matches = enriched.match(/10\.0\.0\.76 50000 typ host/g) ?? [];
    expect(matches).toHaveLength(1);
  });
});
