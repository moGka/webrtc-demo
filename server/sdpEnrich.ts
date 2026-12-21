/**
 * Normalize socket remote/local address to a plain IPv4 string.
 * Strips IPv4-mapped IPv6 prefix `::ffff:` and rejects `0.0.0.0` or IPv6-only addresses.
 */
export function normalizeIpv4(addr: string | undefined | null): string | null {
  if (!addr) return null;
  const trimmed = addr.trim();
  const stripped = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(stripped)) return null;
  if (stripped === '0.0.0.0') return null;
  const parts = stripped.split('.').map(Number);
  if (parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) return null;
  return stripped;
}

export function isLoopbackIpv4(ip: string | null): boolean {
  if (!ip) return false;
  return ip.startsWith('127.');
}

const MDNS_HOST_CANDIDATE_RE =
  /^a=candidate:(\S+)\s+(\d+)\s+(udp|UDP)\s+(\d+)\s+(\S+\.local)\s+(\d+)\s+(typ host.*)$/;

/**
 * Keep original `.local` mDNS host candidates AND append sibling IPv4 UDP host candidates
 * derived from the HTTP signaling socket IP so cross-subnet LAN peers (or TUN/VPN setups)
 * can establish direct DataChannels even when mDNS multicast resolution fails.
 */
export function enrichSdpWithLanIp(sdp: string, ip: string | null): string {
  const validIp = normalizeIpv4(ip);
  if (!validIp || !sdp) return sdp;

  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);

  // Index existing ip:port pairs so we never duplicate an already-present candidate
  const existingIpPorts = new Set<string>();
  for (const line of lines) {
    const m = line.match(
      /^a=candidate:\S+\s+\d+\s+(?:udp|UDP)\s+\d+\s+(\d{1,3}(?:\.\d{1,3}){3})\s+(\d+)\s+typ host/,
    );
    if (m) {
      existingIpPorts.add(`${m[1]}:${m[2]}`);
    }
  }

  const out: string[] = [];
  for (const line of lines) {
    out.push(line);
    const match = line.match(MDNS_HOST_CANDIDATE_RE);
    if (!match) continue;
    const [, foundation, component, transport, priority, , port, rest] = match;
    const key = `${validIp}:${port}`;
    if (existingIpPorts.has(key)) continue;
    existingIpPorts.add(key);
    const siblingFoundation = foundation.startsWith('lan')
      ? foundation
      : `lan${foundation}`;
    const siblingPriority = Math.max(1, Number(priority) - 100);
    out.push(
      `a=candidate:${siblingFoundation} ${component} ${transport} ${siblingPriority} ${validIp} ${port} ${rest}`,
    );
  }

  return out.join(eol);
}
