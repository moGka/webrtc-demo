import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function collectLanIpv4s(): string[] {
  const nets = os.networkInterfaces();
  const ips: string[] = [];
  for (const infos of Object.values(nets)) {
    if (!infos) continue;
    for (const info of infos) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return Array.from(new Set(ips)).sort();
}

export function ensureDevCert(): { key: Buffer; cert: Buffer } {
  const certDir = path.resolve(process.cwd(), '.certs');
  const certPath = path.join(certDir, 'dev-cert.pem');
  const keyPath = path.join(certDir, 'dev-key.pem');
  const sanPath = path.join(certDir, 'san.txt');

  const lanIps = collectLanIpv4s();
  const sanEntries = ['DNS:localhost', 'IP:127.0.0.1', ...lanIps.map((ip) => `IP:${ip}`)];
  const sanString = sanEntries.join(',');

  const hasValidFiles =
    fs.existsSync(certPath) &&
    fs.existsSync(keyPath) &&
    fs.existsSync(sanPath) &&
    fs.readFileSync(sanPath, 'utf-8').trim() === sanString;

  if (!hasValidFiles) {
    fs.mkdirSync(certDir, { recursive: true });
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-sha256',
        '-days',
        '30',
        '-nodes',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-subj',
        '/CN=InkPad Dev',
        '-addext',
        `subjectAltName=${sanString}`,
      ],
      { stdio: 'pipe' },
    );
    fs.writeFileSync(sanPath, `${sanString}\n`, 'utf-8');
  }

  return {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
  };
}
