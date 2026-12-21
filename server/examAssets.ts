import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Overlay } from '../src/shared/ink/schema';

export const EXAM_IMAGE_SIZE = { width: 2000, height: 1413 } as const;

export interface ExamPageMeta {
  page: number;
  overlays: Overlay[];
}

export interface ExamSubmissionSeed {
  id: string;
  studentLabel: string;
  examTitle: string;
  pages: ExamPageMeta[];
}

// JSON-driven AI grading overlay marks aligned to the 2000×1413 scanned math exam image
export const EXAM_SUBMISSIONS: ExamSubmissionSeed[] = [
  {
    id: 'sub-001',
    studentLabel: '学号 2026111107 · 数学模拟卷',
    examTitle: '高三数学模拟试卷（第 3–4 页）',
    pages: [
      {
        page: 1,
        overlays: [
          { id: 'ov-17-total', x: 780, y: 155, width: 155, height: 54, kind: 'score', label: 'AI 15/15' },
          { id: 'ov-17-1', x: 425, y: 396, width: 140, height: 48, kind: 'correct', label: '✓ +6分' },
          { id: 'ov-17-2', x: 765, y: 845, width: 150, height: 48, kind: 'correct', label: '✓ +9分' },
          { id: 'ov-18-total', x: 1720, y: 135, width: 165, height: 54, kind: 'score', label: 'AI 17/17' },
          { id: 'ov-18-1', x: 1625, y: 735, width: 145, height: 48, kind: 'correct', label: '✓ +6分' },
          { id: 'ov-18-2', x: 1630, y: 1235, width: 235, height: 50, kind: 'correct', label: '✓ +11分 · 建系规范' },
        ],
      },
      {
        page: 2,
        overlays: [
          { id: 'ov-p2-17', x: 780, y: 155, width: 155, height: 54, kind: 'score', label: 'AI 15/15' },
          { id: 'ov-p2-18', x: 1720, y: 135, width: 165, height: 54, kind: 'score', label: 'AI 14/17' },
          { id: 'ov-p2-18-1', x: 1625, y: 735, width: 145, height: 48, kind: 'correct', label: '✓ +6分' },
          { id: 'ov-p2-18-2', x: 1630, y: 1235, width: 255, height: 52, kind: 'wrong', label: '⚠ 存疑 8/11 待复核' },
        ],
      },
    ],
  },
  {
    id: 'sub-002',
    studentLabel: '学号 2026111108 · 复核对照卷',
    examTitle: '高三数学模拟试卷（第 3–4 页）',
    pages: [
      {
        page: 1,
        overlays: [
          { id: 'ov-s2-17-total', x: 780, y: 155, width: 155, height: 54, kind: 'score', label: 'AI 11/15' },
          { id: 'ov-s2-17-1', x: 425, y: 396, width: 140, height: 48, kind: 'correct', label: '✓ +6分' },
          { id: 'ov-s2-17-2', x: 730, y: 845, width: 215, height: 50, kind: 'wrong', label: '⚠ 期望计算待核' },
          { id: 'ov-s2-18-total', x: 1720, y: 135, width: 165, height: 54, kind: 'score', label: 'AI 10/17' },
          { id: 'ov-s2-18-1', x: 1625, y: 735, width: 145, height: 48, kind: 'correct', label: '✓ +6分' },
          { id: 'ov-s2-18-2', x: 1630, y: 1235, width: 235, height: 52, kind: 'wrong', label: '✗ 法向量待查' },
        ],
      },
      {
        page: 2,
        overlays: [
          { id: 'ov-s2-p2-17', x: 780, y: 155, width: 155, height: 54, kind: 'score', label: 'AI 15/15' },
          { id: 'ov-s2-p2-17-2', x: 765, y: 845, width: 150, height: 48, kind: 'correct', label: '✓ +9分' },
          { id: 'ov-s2-p2-18', x: 1720, y: 135, width: 165, height: 54, kind: 'score', label: 'AI 12/17' },
          { id: 'ov-s2-p2-18-2', x: 1630, y: 1235, width: 245, height: 52, kind: 'score', label: '复核中 6/11' },
        ],
      },
    ],
  },
];

let cachedImageBuffer: Buffer | null = null;

function loadRealExamImage(): Buffer {
  if (!cachedImageBuffer) {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    cachedImageBuffer = fs.readFileSync(path.resolve(dir, 'assets/exam-page-real.jpg'));
  }
  return cachedImageBuffer;
}

export function getExamPageImage(
  submissionId: string,
  page: number,
): { buffer: Buffer; contentType: string } | null {
  const sub = EXAM_SUBMISSIONS.find((s) => s.id === submissionId);
  if (!sub) return null;
  if (page < 1 || page > sub.pages.length) return null;
  return {
    buffer: loadRealExamImage(),
    contentType: 'image/jpeg',
  };
}
