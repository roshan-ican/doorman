import { z } from "zod";

export const WebhookIngestSchema = z.object({
  source: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/, "source must be alphanumeric/._-"),
  eventId: z.string().trim().min(1).max(128),
  type: z.string().trim().min(1).max(128),
  timestamp: z.string().datetime().optional(),
  payload: z.record(z.unknown()).default({}),
});

export type WebhookIngestInput = z.infer<typeof WebhookIngestSchema>;

export const VisitActionSchema = z.enum([
  "visit",
  "cv_click",
  "cta_click",
  "outbound_click",
  "project_click",
]);

export const VisitBeaconSchema = z.object({
  ref: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/, "ref must be alphanumeric/._-"),
  path: z.string().trim().min(1).max(256).default("/"),
  referrer: z.string().trim().max(512).optional().default(""),
  sessionId: z.string().trim().max(128).optional(),
  visitorId: z.string().trim().max(128).optional(),
  action: VisitActionSchema.optional(),
  label: z.string().trim().max(128).optional(),
  timezone: z.string().trim().max(64).optional(),
});

export type VisitBeaconInput = z.infer<typeof VisitBeaconSchema>;

export const QueueEnvelopeSchema = z.object({
  correlationId: z.string().min(1),
  source: z.string().min(1),
  eventId: z.string().min(1),
  type: z.string().min(1),
  receivedAt: z.string().datetime(),
  payload: z.record(z.unknown()),
});

export type QueueEnvelope = z.infer<typeof QueueEnvelopeSchema>;

export const CreateFollowupSchema = z.object({
  leadId: z.string().trim().min(1).max(128),
  note: z.string().trim().min(1).max(500),
  /** ISO-8601 timestamp when reminder is due; defaults to +48h in handler. */
  dueAt: z.string().datetime().optional(),
});

export type CreateFollowupInput = z.infer<typeof CreateFollowupSchema>;

export const AckEventSchema = z.object({
  note: z.string().trim().max(300).optional(),
});

export type AckEventInput = z.infer<typeof AckEventSchema>;

export const RedirectSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9._-]+$/, "slug must be alphanumeric/._-");

export const RedirectRefSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9._-]+$/, "ref must be alphanumeric/._-");

export const CreateRedirectLinkSchema = z.object({
  slug: RedirectSlugSchema,
  targetUrl: z
    .string()
    .trim()
    .max(1024)
    .url("targetUrl must be a valid URL")
    .refine((val) => {
      try {
        const parsed = new URL(val);
        return parsed.protocol === "https:" || parsed.protocol === "http:";
      } catch {
        return false;
      }
    }, "targetUrl must use http:// or https://"),
  label: z.string().trim().max(128).optional(),
});

export type CreateRedirectLinkInput = z.infer<typeof CreateRedirectLinkSchema>;
