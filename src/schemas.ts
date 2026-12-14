import { z } from "zod";
import {
  MAX_BATCH_SIZE,
  MAX_INPUT_CHARS,
  MAX_TRUNCATED_BATCH_INPUT,
} from "./decoder.js";

export function isValidIanaTimezone(value: string): boolean {
  if (value.trim().length === 0 || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const ianaTimezoneSchema = z
  .string()
  .trim()
  .min(1, "Timezone must not be empty.")
  .max(64, "Timezone identifier is too long.")
  .refine(isValidIanaTimezone, "Must be a valid IANA timezone (for example, UTC or America/Los_Angeles).");

const inputDescription =
  `Raw GCLID or landing-page URL containing gclid= (max ${MAX_INPUT_CHARS} characters).`;

const decodeOptions = {
  timezone: ianaTimezoneSchema.default("UTC").describe("IANA timezone for local time in results (default UTC)."),
  include_raw_fields: z.boolean().default(false)
    .describe("Include decoded protobuf fields and the blob when present (default false)."),
  redact_input: z.boolean().default(false)
    .describe("Mask the returned GCLID (default false). Raw fields remain visible if requested."),
};

export const decodeGclidInputSchema = z
  .object({
    input: z
      .string()
      .trim()
      .min(1, "A GCLID or URL containing a gclid parameter is required.")
      .max(MAX_INPUT_CHARS, `Input must be ${MAX_INPUT_CHARS} characters or fewer.`)
      .describe(inputDescription),
    ...decodeOptions,
    timeout_ms: z.number().int().min(50).max(10_000).default(2_000)
      .describe("Timeout for the call in milliseconds (50–10000, default 2000)."),
  })
  .strict();

export type DecodeGclidInput = z.infer<typeof decodeGclidInputSchema>;

export const decodeGclidBatchInputSchema = z
  .object({
    inputs: z
      .array(
        z
          .string()
          .max(MAX_INPUT_CHARS, `Each input must be ${MAX_INPUT_CHARS} characters or fewer.`)
          .describe(inputDescription),
      )
      .min(1, "At least one input is required.")
      .max(
        MAX_TRUNCATED_BATCH_INPUT,
        `Batch input array cannot exceed ${MAX_TRUNCATED_BATCH_INPUT} items.`,
      )
      .describe(`Supply 1–${MAX_BATCH_SIZE} GCLIDs or URLs. With truncate_over_limit, supply up to ${MAX_TRUNCATED_BATCH_INPUT} and decode only the first ${MAX_BATCH_SIZE}.`),
    ...decodeOptions,
    truncate_over_limit: z.boolean().default(false)
      .describe("By default (false), more than 50 inputs are invalid arguments. Set true to accept up to 500, decode the first 50 and report skips via truncated and omitted_count."),
    timeout_ms: z.number().int().min(50).max(15_000).default(5_000)
      .describe("Timeout for the whole batch in milliseconds (50–15000, default 5000)."),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!data.truncate_over_limit && data.inputs.length > MAX_BATCH_SIZE) {
      ctx.addIssue({
        code: "custom",
        path: ["inputs"],
        message: `Batch size cannot exceed ${MAX_BATCH_SIZE} items unless truncate_over_limit is true.`,
      });
    }
  });

export type DecodeGclidBatchInput = z.infer<typeof decodeGclidBatchInputSchema>;

export const serverInfoInputSchema = z.object({}).strict();

export const scalarFieldSchema = z.object({
  path: z.array(z.number().int()),
  wire: z.enum(["varint", "fixed32"]),
  value: z.string(),
});

export const bytesFieldSchema = z.object({
  path: z.array(z.number().int()),
  wire: z.literal("bytes"),
  hex: z.string(),
});

export const fieldSchema = z.union([scalarFieldSchema, bytesFieldSchema]);

export const formattedTimeSchema = z.union([
  z.object({
    kind: z.literal("click_instant"),
    unit: z.literal("microseconds"),
    timestamp: z.string(),
    utc: z.string(),
    timezone: z.string(),
    local: z.string(),
  }),
  z.object({
    kind: z.literal("click_date"),
    unit: z.literal("seconds"),
    timestamp: z.string(),
    utc: z.string(),
    timezone: z.string(),
    local: z.string(),
    pacific_date: z.string(),
    pacific_midnight: z.boolean(),
    precision_note: z.string(),
  }),
]);

export const decodeSuccessOutputSchema = z.object({
  gclid: z.string(),
  extracted_from_url: z.boolean(),
  redacted: z.boolean(),
  layout: z.enum(["short", "legacy", "long"]),
  time: formattedTimeSchema,
  blob: z
    .object({
      prefix: z.string(),
      next4: z.string(),
      rest: z.string(),
    })
    .optional(),
  fields: z.array(fieldSchema).optional(),
});

export type DecodeSuccessOutput = z.infer<typeof decodeSuccessOutputSchema>;

export const toolErrorOutputSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

// SDK 1.32 skips errors on the server, but its client validates structured errors
// after tools/list. Advertise both shapes while validating successes as before.
export function decoderOutputSchema(success: z.ZodObject) {
  const { anyOf } = z.toJSONSchema(z.union([success, toolErrorOutputSchema]), { target: "draft-7" });
  return success.meta({ properties: undefined, required: undefined, additionalProperties: undefined, anyOf });
}

export const batchItemOutputSchema = z.union([
  z.object({
    index: z.number().int().nonnegative(),
    ok: z.literal(true),
    result: decodeSuccessOutputSchema,
  }),
  z.object({
    index: z.number().int().nonnegative(),
    ok: z.literal(false),
    error: z.object({
      code: z.string(),
      message: z.string(),
    }),
  }),
]);

export const decodeBatchOutputSchema = z.object({
  total: z.number().int().nonnegative().describe("Inputs processed, including failures but excluding omissions."),
  succeeded: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  truncated: z.boolean(),
  omitted_count: z.number().int().nonnegative(),
  items: z.array(batchItemOutputSchema),
});

export type DecodeBatchOutput = z.infer<typeof decodeBatchOutputSchema>;

export const serverInfoOutputSchema = z.object({
  name: z.string(),
  version: z.string(),
  supported_layouts: z.array(z.enum(["short", "legacy", "long"])),
  limits: z.object({
    max_gclid_chars: z.number().int().positive(),
    max_gclid_bytes: z.number().int().positive(),
    max_input_chars: z.number().int().positive(),
    max_batch_size: z.number().int().positive(),
    max_concurrent: z.number().int().positive(),
    max_queue: z.number().int().nonnegative(),
  }),
  privacy: z.object({
    network_calls: z.literal(false),
    stores_inputs: z.literal(false),
    logs_inputs: z.literal(false),
  }),
});

export type ServerInfoOutput = z.infer<typeof serverInfoOutputSchema>;

export function formatValidationError(error: z.ZodError): string {
  const parts = error.issues.map((issue) => {
    const fieldPath = issue.path.length > 0 ? issue.path.join(".") : "arguments";
    return `${fieldPath}: ${issue.message}`;
  });
  return `Invalid arguments: ${parts.join("; ")}`;
}
