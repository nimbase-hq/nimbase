import { z } from "zod";
export const finding = z.object({
  path: z.string(),
  line: z.number().nullable(),
  rule: z.string(),
  message: z.string(),
});
export type Finding = z.infer<typeof finding>;
export const reviewStatus = z.enum([
  "warning",
  "pending",
  "approved",
  "rejected",
]);
export const scanReport = z.object({
  status: reviewStatus,
  findings: z.array(finding),
});
export const securityPolicy = z.enum(["warn", "review"]);
export const securityDecision = z.object({
  id: z.string(),
  decision: z.enum(["approved", "rejected"]),
});
export const securityOverview = z.object({
  policy: securityPolicy,
  eligible: z.boolean(),
  packageScanning: z.boolean().optional(),
  pending: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      version: z.string(),
      author: z.string().nullable(),
      findings: z.array(finding),
    }),
  ),
  events: z.array(
    z.object({
      id: z.string(),
      actor: z.string().nullable(),
      name: z.string().nullable(),
      version: z.string().nullable(),
      action: z.string(),
      createdAt: z.string(),
    }),
  ),
});
