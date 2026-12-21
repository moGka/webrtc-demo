import type {
  PageStrokes,
  SessionDescriptionPayload,
  SubmissionSummary,
} from '../shared/ink/schema';

export class ApiError extends Error {
  status: number;
  code: string;
  data: Record<string, unknown>;

  constructor(status: number, code: string, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

function normalizeBase(apiBase: string): string {
  return apiBase.trim().replace(/\/+$/, '');
}

async function requestJson<T>(
  apiBase: string,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const url = `${normalizeBase(apiBase)}${path}`;
  const res = await fetch(url, init);
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    throw new ApiError(
      res.status,
      String(data.code ?? 'HTTP_ERROR'),
      String(data.message ?? `请求失败 (${res.status})`),
      data,
    );
  }
  return data as T;
}

export interface ServerInfo {
  port: number;
  lanUrls: string[];
  localhostUrl: string;
  stunPort?: number | null;
  iceServers?: RTCIceServer[];
}

export interface PadClientDiag {
  ua?: string;
  isSecureContext?: boolean;
  candidateCount?: number;
  gatheringState?: string;
  elapsedMs?: number;
  timedOut?: boolean;
  iceServers?: string[];
  iceErrors?: string[];
}

export function fetchServerInfo(apiBase = '') {
  return requestJson<ServerInfo>(apiBase, '/api/server-info');
}

export function fetchSubmissions(apiBase = '') {
  return requestJson<{ submissions: SubmissionSummary[] }>(
    apiBase,
    '/api/submissions',
  );
}

export function createAnnotationSession(
  apiBase: string,
  submissionId: string,
  offer: SessionDescriptionPayload,
) {
  return requestJson<{
    sessionId: string;
    pairToken: string;
    pairCode: string;
    version: number;
    expiresAt: number;
  }>(apiBase, '/api/annotation-sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ submissionId, offer }),
  });
}

export function claimAnnotationSession(
  apiBase: string,
  sessionId: string,
  pairToken: string,
) {
  return requestJson<{
    sessionId: string;
    padToken: string;
    version: number;
    offer: SessionDescriptionPayload;
    iceServers?: RTCIceServer[];
  }>(apiBase, `/api/annotation-sessions/${encodeURIComponent(sessionId)}/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairToken }),
  });
}

export function claimAnnotationSessionByCode(
  apiBase: string,
  pairCode: string,
) {
  return requestJson<{
    sessionId: string;
    padToken: string;
    version: number;
    offer: SessionDescriptionPayload;
    iceServers?: RTCIceServer[];
  }>(apiBase, '/api/annotation-sessions/claim-by-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairCode }),
  });
}

export function putSessionAnswer(
  apiBase: string,
  sessionId: string,
  padToken: string,
  version: number,
  answer: SessionDescriptionPayload,
  clientDiag?: PadClientDiag,
) {
  return requestJson<{ ok: boolean; version: number }>(
    apiBase,
    `/api/annotation-sessions/${encodeURIComponent(sessionId)}/answer`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${padToken}`,
      },
      body: JSON.stringify({ version, answer, clientDiag }),
    },
  );
}

export function getSessionAnswer(
  apiBase: string,
  sessionId: string,
  version: number,
) {
  return requestJson<{
    version: number;
    claimed: boolean;
    answer: SessionDescriptionPayload | null;
    padDiag?: PadClientDiag | null;
  }>(
    apiBase,
    `/api/annotation-sessions/${encodeURIComponent(sessionId)}/answer?version=${version}`,
  );
}

export function putSessionOffer(
  apiBase: string,
  sessionId: string,
  version: number,
  offer: SessionDescriptionPayload,
) {
  return requestJson<{ ok: boolean; version: number }>(
    apiBase,
    `/api/annotation-sessions/${encodeURIComponent(sessionId)}/offer`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version, offer }),
    },
  );
}

export function getSessionOffer(
  apiBase: string,
  sessionId: string,
  padToken: string,
  afterVersion: number,
) {
  return requestJson<{
    version: number;
    offer: SessionDescriptionPayload | null;
    iceServers?: RTCIceServer[];
  }>(
    apiBase,
    `/api/annotation-sessions/${encodeURIComponent(sessionId)}/offer?afterVersion=${afterVersion}`,
    {
      headers: {
        Authorization: `Bearer ${padToken}`,
      },
    },
  );
}

export function deleteAnnotationSession(
  apiBase: string,
  sessionId: string,
  keepalive = false,
) {
  return fetch(
    `${normalizeBase(apiBase)}/api/annotation-sessions/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE', keepalive },
  ).catch(() => undefined);
}

export function saveSubmissionAnnotations(
  apiBase: string,
  submissionId: string,
  version: number,
  pages: PageStrokes[],
  keepalive = false,
) {
  return requestJson<{
    submissionId: string;
    version: number;
    updatedAt: number;
  }>(apiBase, `/api/submissions/${encodeURIComponent(submissionId)}/annotations`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version, pages }),
    keepalive,
  });
}

export async function fetchProtectedImageBlobUrl(
  apiBase: string,
  imageUrl: string,
  padToken: string,
): Promise<string> {
  const fullUrl = imageUrl.startsWith('http')
    ? imageUrl
    : `${normalizeBase(apiBase)}${imageUrl}`;
  const res = await fetch(fullUrl, {
    headers: {
      Authorization: `Bearer ${padToken}`,
    },
  });
  if (!res.ok) {
    throw new ApiError(res.status, 'IMAGE_FETCH_FAILED', `卷面加载失败 (${res.status})`);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}
