import dgram from 'node:dgram';
import { describe, expect, it } from 'vitest';
import { buildStunBindingResponse, startLocalStunServer } from './localStun';

const MAGIC = 0x2112a442;

function makeBindingRequest(txIdHex = '00112233445566778899aabb'): Buffer {
  const req = Buffer.alloc(20);
  req.writeUInt16BE(0x0001, 0);
  req.writeUInt16BE(0, 2);
  req.writeUInt32BE(MAGIC, 4);
  Buffer.from(txIdHex, 'hex').copy(req, 8);
  return req;
}

function decodeXorMapped(res: Buffer): { ip: string; port: number } {
  expect(res.length).toBe(32);
  expect(res.readUInt16BE(0)).toBe(0x0101);
  expect(res.readUInt32BE(4)).toBe(MAGIC);
  expect(res.readUInt16BE(20)).toBe(0x0020);
  expect(res.readUInt8(25)).toBe(0x01);
  const port = res.readUInt16BE(26) ^ (MAGIC >>> 16);
  const ipInt = (res.readUInt32BE(28) ^ MAGIC) >>> 0;
  const ip = [
    (ipInt >>> 24) & 0xff,
    (ipInt >>> 16) & 0xff,
    (ipInt >>> 8) & 0xff,
    ipInt & 0xff,
  ].join('.');
  return { ip, port };
}

describe('localStun', () => {
  it('builds a valid RFC 5389 Binding Response with XOR-MAPPED-ADDRESS', () => {
    const req = makeBindingRequest();
    const res = buildStunBindingResponse(req, '::ffff:10.0.0.76', 51234);
    expect(res).not.toBeNull();
    expect(res!.subarray(8, 20).toString('hex')).toBe('00112233445566778899aabb');
    expect(decodeXorMapped(res!)).toEqual({ ip: '10.0.0.76', port: 51234 });
  });

  it('rejects malformed requests', () => {
    expect(buildStunBindingResponse(Buffer.alloc(10), '10.0.0.76', 5000)).toBeNull();
    const bad = makeBindingRequest();
    bad.writeUInt32BE(0xdeadbeef, 4);
    expect(buildStunBindingResponse(bad, '10.0.0.76', 5000)).toBeNull();
  });

  it('responds to a real UDP STUN Binding Request on loopback', async () => {
    const server = startLocalStunServer(0);
    const client = dgram.createSocket('udp4');

    try {
      const serverPort = await new Promise<number>((resolve, reject) => {
        const start = Date.now();
        const check = () => {
          const p = server.getPort();
          if (p) return resolve(p);
          if (Date.now() - start > 2000) return reject(new Error('STUN server did not bind'));
          setTimeout(check, 20);
        };
        check();
      });

      const response = await new Promise<{ msg: Buffer; clientPort: number }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('STUN timeout')), 2000);
        client.once('message', (msg) => {
          clearTimeout(timer);
          resolve({ msg, clientPort: client.address().port });
        });
        client.bind(0, '127.0.0.1', () => {
          client.send(makeBindingRequest(), serverPort, '127.0.0.1');
        });
      });

      expect(decodeXorMapped(response.msg)).toEqual({
        ip: '127.0.0.1',
        port: response.clientPort,
      });
      expect(server.getStats().hitCount).toBe(1);
    } finally {
      client.close();
      server.close();
    }
  });
});
