import dgram from 'node:dgram';
import { normalizeIpv4 } from './sdpEnrich';

const STUN_BINDING_REQUEST = 0x0001;
const STUN_BINDING_RESPONSE = 0x0101;
const STUN_MAGIC_COOKIE = 0x2112a442;
const ATTR_XOR_MAPPED_ADDRESS = 0x0020;

/**
 * Build a minimal RFC 5389 STUN Binding Success Response (32 bytes)
 * containing an IPv4 XOR-MAPPED-ADDRESS attribute for the sender.
 */
export function buildStunBindingResponse(
  request: Buffer,
  remoteIp: string,
  remotePort: number,
): Buffer | null {
  if (request.length < 20) return null;
  const msgType = request.readUInt16BE(0);
  const magicCookie = request.readUInt32BE(4);
  if (msgType !== STUN_BINDING_REQUEST || magicCookie !== STUN_MAGIC_COOKIE) {
    return null;
  }

  const ipv4 = normalizeIpv4(remoteIp);
  if (!ipv4) return null;
  const octets = ipv4.split('.').map(Number);
  const ipInt =
    ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;

  const res = Buffer.alloc(32);
  // Header (20 bytes)
  res.writeUInt16BE(STUN_BINDING_RESPONSE, 0);
  res.writeUInt16BE(12, 2); // Attribute length (4 header + 8 value)
  res.writeUInt32BE(STUN_MAGIC_COOKIE, 4);
  request.copy(res, 8, 8, 20); // Echo 12-byte Transaction ID

  // XOR-MAPPED-ADDRESS attribute (12 bytes)
  res.writeUInt16BE(ATTR_XOR_MAPPED_ADDRESS, 20);
  res.writeUInt16BE(8, 22);
  res.writeUInt8(0x00, 24);
  res.writeUInt8(0x01, 25); // IPv4 family
  res.writeUInt16BE((remotePort ^ (STUN_MAGIC_COOKIE >>> 16)) & 0xffff, 26);
  res.writeUInt32BE((ipInt ^ STUN_MAGIC_COOKIE) >>> 0, 28);

  return res;
}

export interface LocalStunStats {
  port: number | null;
  hitCount: number;
  recentPeers: string[];
}

export interface LocalStunServer {
  getPort: () => number | null;
  getStats: () => LocalStunStats;
  close: () => void;
}

/**
 * Start a zero-dependency RFC 5389 UDP STUN Binding responder bound on 0.0.0.0.
 * Falls back to an ephemeral port (0) if the preferred port is already in use.
 */
export function startLocalStunServer(preferredPort = 3478): LocalStunServer {
  let boundPort: number | null = null;
  let hitCount = 0;
  let closed = false;
  const recentPeers: string[] = [];

  const socket = dgram.createSocket('udp4');

  socket.on('message', (msg, rinfo) => {
    const response = buildStunBindingResponse(msg, rinfo.address, rinfo.port);
    if (!response) return;
    hitCount++;
    const peerKey = `${rinfo.address}:${rinfo.port}`;
    if (!recentPeers.includes(peerKey)) {
      recentPeers.unshift(peerKey);
      if (recentPeers.length > 20) recentPeers.pop();
    }
    socket.send(response, rinfo.port, rinfo.address);
  });

  socket.on('listening', () => {
    boundPort = socket.address().port;
  });

  socket.on('error', (err: NodeJS.ErrnoException) => {
    if (closed) return;
    if (err.code === 'EADDRINUSE' && boundPort === null && preferredPort !== 0) {
      // Retry on ephemeral port if 3478 is occupied
      socket.bind(0, '0.0.0.0');
    }
  });

  socket.bind(preferredPort, '0.0.0.0');
  socket.unref();

  return {
    getPort: () => boundPort,
    getStats: () => ({
      port: boundPort,
      hitCount,
      recentPeers: [...recentPeers],
    }),
    close: () => {
      if (closed) return;
      closed = true;
      try {
        socket.close();
      } catch {
        // ignore
      }
    },
  };
}
