import { z } from 'zod';

const booleanish = z
  .enum(['true', 'false', '1', '0'])
  .transform((value) => value === 'true' || value === '1');

function blankable<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    schema,
  );
}

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    TZ: z.string().default('Asia/Colombo'),
    API_PORT: z.coerce.number().int().positive().default(3000),
    APP_BASE_URL: z.string().url().default('http://localhost:4200'),

    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

    OIDC_WEB_TENANT_ID: z.string().min(1, 'OIDC_WEB_TENANT_ID is required'),
    OIDC_WEB_CLIENT_ID: z.string().min(1, 'OIDC_WEB_CLIENT_ID is required'),
    OIDC_WEB_CLIENT_SECRET: z
      .string()
      .min(1, 'OIDC_WEB_CLIENT_SECRET is required'),
    OIDC_WEB_REDIRECT_URI: blankable(z.string().url().optional()),
    SESSION_SECRET: z.string().min(1, 'SESSION_SECRET is required'),
    SECRETS_KEY: blankable(z.string().min(16).optional()),
    BOOTSTRAP_ADMINS: blankable(z.string().optional()),
    PREVIEW_LOGIN: booleanish.default(false),
    GOTENBERG_URL: z.string().url().default('http://gotenberg:3000'),
    REPORT_BASE_URL: z.string().url().default('http://web'),

    EOL_API_BASE: z.string().url().default('https://endoflife.date/api/v1'),
    SYNC_CRON: z.string().default('30 9 * * *'),
    SYNC_ON_STARTUP: booleanish.default(false),
    STATUS_APPROACHING_DAYS: z.coerce.number().int().positive().default(180),
    EOL_HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
    EOL_RETRY_ATTEMPTS: z.coerce.number().int().min(0).max(10).default(3),
    EOL_RETRY_BASE_DELAY_MS: z.coerce.number().int().positive().default(1000),
    EOL_REQUEST_DELAY_MS: z.coerce.number().int().min(0).default(1000),
    EOL_USER_AGENT: z.string().default('lime-eol-registry/0.1 (+internal)'),

    NOTIFY_CRON: z.string().default('45 9 * * *'),
    NOTIFY_EVENTS_CRON: z.string().default('0 11 * * *'),
    NOTIFY_DIGEST_CRON: z.string().default('30 11 * * 1'),
    JOBS_CATCH_UP: booleanish.default(true),
    NOTIFY_ENABLED: booleanish.default(false),
    NOTIFY_DRY_RUN: booleanish.default(true),
    TEAMS_WEBHOOK_URL: blankable(z.string().url().optional()),
    SMTP_HOST: blankable(z.string().optional()),
    SMTP_PORT: blankable(z.coerce.number().int().positive().optional()),
    SMTP_USER: blankable(z.string().optional()),
    SMTP_PASS: blankable(z.string().optional()),
    MAIL_FROM: blankable(z.string().optional()),

    JIRA_BASE_URL: blankable(z.string().url().optional()),
    JIRA_EMAIL: blankable(z.string().email().optional()),
    JIRA_API_TOKEN: blankable(z.string().optional()),
    JIRA_PROJECT_KEY: blankable(z.string().optional()),
    JIRA_TOKEN_TYPE: z.enum(['scoped', 'classic']).default('scoped'),
    JIRA_SYNC_CRON: z.string().default('*/15 * * * *'),
    JIRA_HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
    JIRA_DEMO: booleanish.default(false),
    JIRA_CREATE_ON_PLAN: booleanish.default(false),

    GITHUB_TOKEN: blankable(z.string().optional()),
    VERSIONS_REPO: z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'VERSIONS_REPO must be owner/repo').default('pasinduw-l6/lime-eol'),
    VERSIONS_FILE: z.string().default('eol-versions.yml'),
    VERSIONS_BRANCH: z.string().default('main'),
    VERSIONS_SYNC_CRON: z.string().default('*/15 * * * *'),

    GITHUB_APP_ID: blankable(z.string().regex(/^\d+$/, 'GITHUB_APP_ID is a number').optional()),
    GITHUB_APP_ORG: z.string().default('l6projects'),
    GITHUB_APP_PRIVATE_KEY_PATH: blankable(z.string().optional()),
    GITHUB_APP_PRIVATE_KEY: blankable(z.string().optional()),
    SOURCE_SCAN_CRON: z.string().default('*/15 * * * *'),

    // SBOM and vulnerability scanning.
    SBOM_SCAN_CRON: z.string().default('0 10 * * *'),
    SBOM_DIGEST_CRON: z.string().default('45 10 * * *'),
    /** Findings at or above this severity are alerted (Critical and KEV always straight away). */
    SBOM_ALERT_MIN_SEVERITY: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']).default('HIGH'),
    SBOM_ESCALATE_DAYS: z.coerce.number().int().positive().default(7),
    /** A Teams channel of its own for security alerts; blank uses the project's / default EOL channel. */
    SECURITY_TEAMS_WEBHOOK_URL: blankable(z.string().url().optional()),
    NVD_API_KEY: blankable(z.string().optional()),
    /** Read-only use of the existing private registry token, to resolve stale lockfiles. */
    NPM_REGISTRY_URL: blankable(z.string().url().optional()),
    NPM_TOKEN: blankable(z.string().optional()),
    OSV_API_BASE: z.string().url().default('https://api.osv.dev/v1'),
  })
  .refine(
    (env) => !(env.NODE_ENV === 'production' && env.JIRA_DEMO),
    'JIRA_DEMO=true is not allowed when NODE_ENV=production',
  )
  .refine((env) => {
    const parts = [
      env.JIRA_BASE_URL,
      env.JIRA_EMAIL,
      env.JIRA_API_TOKEN,
      env.JIRA_PROJECT_KEY,
    ].filter(Boolean).length;
    return parts === 0 || parts === 4;
  }, 'JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN and JIRA_PROJECT_KEY must be set together, or all left unset')
  .refine(
    (env) => !env.NOTIFY_ENABLED || env.NOTIFY_DRY_RUN || !!env.TEAMS_WEBHOOK_URL,
    'TEAMS_WEBHOOK_URL is required when NOTIFY_ENABLED=true and NOTIFY_DRY_RUN=false',
  )
  .refine(
    (env) => !(env.NODE_ENV === 'production' && env.PREVIEW_LOGIN),
    'PREVIEW_LOGIN=true is not allowed when NODE_ENV=production',
  );

export type AppEnv = z.infer<typeof envSchema>;

let validated: AppEnv | undefined;

export function validateEnv(raw: Record<string, unknown>): AppEnv {
  const parsed = envSchema.safeParse(raw);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }

  validated = parsed.data;
  return validated;
}

export function getEnv(): AppEnv {
  return validated ?? validateEnv(process.env);
}
