import { z } from "zod";
const secret = z.string().min(32);
const optional = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().optional(),
);
const optionalUrl = z.url().or(z.literal("")).optional();
export const envSchema = z
  .object({
    NODE_ENV: z.string().optional(),
    NIMBASE_AUTH_DISABLED: z.string().optional(),
    NIMBASE_AUTH_DISABLED_AS: z.email().or(z.literal("")).optional(),
    TRUST_PROXY: optional,
    NIMBASE_SCANNER_SOCKET: optional,
    RESEND_API_KEY: optional,
    EMAIL_FROM: optional,
    FEEDBACK_EMAIL: z.email().or(z.literal("")).optional(),
    TERMS_URL: optionalUrl,
    PRIVACY_URL: optionalUrl,
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: z.url().or(z.literal("")).optional(),
    S3_ENDPOINT: optionalUrl,
    S3_BUCKET: optional,
    S3_REGION: optional.transform((v) => v || "auto"),
    S3_ACCESS_KEY_ID: optional,
    S3_SECRET_ACCESS_KEY: optional,
    S3_FORCE_PATH_STYLE: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    APP_URL: z.url().default("http://localhost:5173"),
    BETTER_AUTH_SECRET:
      process.env.NODE_ENV === "production"
        ? secret
        : z.preprocess(
            (value) => value || undefined,
            secret.default("nimbase-local-development-secret-only"),
          ),
    GITHUB_APP_ID: optional,
    GITHUB_APP_SLUG: optional,
    GITHUB_APP_CLIENT_ID: optional,
    GITHUB_APP_CLIENT_SECRET: optional,
    GITHUB_APP_PRIVATE_KEY: optional,
    GITHUB_WEBHOOK_SECRET: optional,
    AUTH_GITHUB_CLIENT_ID: z.string().optional(),
    AUTH_GITHUB_CLIENT_SECRET: z.string().optional(),
    AUTH_GOOGLE_CLIENT_ID: z.string().optional(),
    AUTH_GOOGLE_CLIENT_SECRET: z.string().optional(),
  })
  .refine((v) => {
    const values = [
      v.S3_ENDPOINT,
      v.S3_BUCKET,
      v.S3_ACCESS_KEY_ID,
      v.S3_SECRET_ACCESS_KEY,
    ];
    return values.every(Boolean) || values.every((x) => !x);
  }, "Set S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY together.")
  .refine((value) => {
    const settings = [
      value.GITHUB_APP_ID,
      value.GITHUB_APP_SLUG,
      value.GITHUB_APP_CLIENT_ID,
      value.GITHUB_APP_CLIENT_SECRET,
      value.GITHUB_APP_PRIVATE_KEY,
      value.GITHUB_WEBHOOK_SECRET,
    ];
    return settings.every(Boolean) || settings.every((value) => !value);
  }, "Set all GitHub App settings together.")
  .refine(
    (value) => Boolean(value.RESEND_API_KEY) === Boolean(value.EMAIL_FROM),
    "Set RESEND_API_KEY and EMAIL_FROM together.",
  )
  .refine(
    (value) => Boolean(value.TERMS_URL) === Boolean(value.PRIVACY_URL),
    "Set TERMS_URL and PRIVACY_URL together.",
  );
export const env = envSchema.parse(process.env);
