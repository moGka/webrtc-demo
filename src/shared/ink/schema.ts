import { z } from 'zod';

export const PROTOCOL_VERSION = 1;

export const PointSchema = z.tuple([z.number(), z.number(), z.number()]);
export type Point = z.infer<typeof PointSchema>;

export const ToolSchema = z.enum(['pen', 'highlighter']);
export type StrokeTool = z.infer<typeof ToolSchema>;

export const StrokeSchema = z.object({
  id: z.string().min(1),
  submissionId: z.string().min(1),
  page: z.number().int().min(1),
  tool: ToolSchema,
  color: z.string().min(1),
  width: z.number().positive(),
  points: z.array(PointSchema).min(1),
});
export type Stroke = z.infer<typeof StrokeSchema>;

export const ImageSizeSchema = z.object({
  width: z.number().positive(),
  height: z.number().positive(),
});
export type ImageSize = z.infer<typeof ImageSizeSchema>;

export const OverlaySchema = z.object({
  id: z.string(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  kind: z.enum(['correct', 'wrong', 'score']),
  label: z.string(),
});
export type Overlay = z.infer<typeof OverlaySchema>;

export const PageStrokesSchema = z.object({
  page: z.number().int().min(1),
  strokes: z.array(StrokeSchema),
});
export type PageStrokes = z.infer<typeof PageStrokesSchema>;

export const SubmissionSummarySchema = z.object({
  id: z.string(),
  studentLabel: z.string(),
  examTitle: z.string(),
  totalPages: z.number().int().min(1),
  imageSize: ImageSizeSchema,
  version: z.number().int().min(1),
  pages: z.array(PageStrokesSchema),
  overlaysByPage: z.record(z.string(), z.array(OverlaySchema)),
  imageUrls: z.array(z.string()),
});
export type SubmissionSummary = z.infer<typeof SubmissionSummarySchema>;

// Web Host -> Tablet Pad
export const HostToPadMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    protocolVersion: z.number().int(),
    role: z.literal('host'),
  }),
  z.object({
    type: z.literal('context'),
    contextSeq: z.number().int().min(1),
    submissionId: z.string().min(1),
    studentLabel: z.string(),
    page: z.number().int().min(1),
    totalPages: z.number().int().min(1),
    imageUrl: z.string().min(1),
    imageSize: ImageSizeSchema,
    overlays: z.array(OverlaySchema),
    canPrev: z.boolean(),
    canNext: z.boolean(),
  }),
  z.object({
    type: z.literal('snapshot'),
    contextSeq: z.number().int().min(1),
    submissionId: z.string().min(1),
    page: z.number().int().min(1),
    strokes: z.array(StrokeSchema),
  }),
  z.object({
    type: z.literal('stroke:ack'),
    id: z.string().min(1),
    submissionId: z.string().min(1),
    page: z.number().int().min(1),
  }),
  z.object({
    type: z.literal('stroke:reject'),
    id: z.string().min(1),
    reason: z.string(),
  }),
  z.object({
    type: z.literal('stroke:removed'),
    id: z.string().min(1),
    submissionId: z.string().min(1),
    page: z.number().int().min(1),
  }),
  z.object({
    type: z.literal('ping'),
    ts: z.number(),
  }),
  z.object({
    type: z.literal('pong'),
    ts: z.number(),
  }),
]);
export type HostToPadMessage = z.infer<typeof HostToPadMessageSchema>;

// Tablet Pad -> Web Host
export const PadToHostMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('pad:ready'),
  }),
  z.object({
    type: z.literal('stroke:live'),
    id: z.string().min(1),
    contextSeq: z.number().int().min(1),
    submissionId: z.string().min(1),
    page: z.number().int().min(1),
    tool: ToolSchema,
    color: z.string().min(1),
    width: z.number().positive(),
    points: z.array(PointSchema).min(1),
    seq: z.number().int().min(0),
  }),
  z.object({
    type: z.literal('stroke:commit'),
    contextSeq: z.number().int().min(1),
    stroke: StrokeSchema,
  }),
  z.object({
    type: z.literal('stroke:delete'),
    id: z.string().min(1),
    submissionId: z.string().min(1),
    page: z.number().int().min(1),
  }),
  z.object({
    type: z.literal('nav:request'),
    contextSeq: z.number().int().min(1),
    direction: z.enum(['next', 'prev']),
  }),
  z.object({
    type: z.literal('ping'),
    ts: z.number(),
  }),
  z.object({
    type: z.literal('pong'),
    ts: z.number(),
  }),
]);
export type PadToHostMessage = z.infer<typeof PadToHostMessageSchema>;

export interface SessionDescriptionPayload {
  type: 'offer' | 'answer';
  sdp: string;
}

export const SessionDescriptionPayloadSchema = z.object({
  type: z.enum(['offer', 'answer']),
  sdp: z.string().min(1),
});
