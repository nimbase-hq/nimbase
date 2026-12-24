import type { Finding } from "../../shared/security.js";
import { sql } from "drizzle-orm";
import { check } from "drizzle-orm/pg-core";
import {
  type AnyPgColumn,
  pgTable,
  pgEnum,
  index,
  jsonb,
  uniqueIndex,
  text,
  boolean,
  integer,
  bigint,
  timestamp,
  primaryKey,
  unique,
} from "drizzle-orm/pg-core";
const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
const time = (name: string) => timestamp(name, { withTimezone: true });
const created = () => time("created_at").notNull().defaultNow();
const updated = () => time("updated_at").notNull().defaultNow();
export const user = pgTable("user", {
  id: id(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text(),
  createdAt: created(),
  updatedAt: updated(),
});
const userRef = (name: string) =>
  text(name)
    .notNull()
    .references(() => user.id, { onDelete: "cascade" });
export const session = pgTable("session", {
  id: id(),
  userId: userRef("user_id"),
  token: text().notNull().unique(),
  expiresAt: time("expires_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: created(),
  updatedAt: updated(),
});
export const account = pgTable(
  "account",
  {
    id: id(),
    userId: userRef("user_id"),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: time("access_token_expires_at"),
    refreshTokenExpiresAt: time("refresh_token_expires_at"),
    scope: text(),
    password: text(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [unique().on(t.providerId, t.accountId)],
);
export const rateLimit = pgTable("rate_limit", {
  id: id(),
  key: text().notNull().unique(),
  count: integer().notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});
export const verification = pgTable("verification", {
  id: id(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: time("expires_at").notNull(),
  createdAt: created(),
  updatedAt: updated(),
});
export const workspace = pgTable("workspace", {
  reviewSkills: boolean("review_skills").notNull().default(false),
  joinDomain: text("join_domain").unique(),
  publicLinks: boolean("public_links").notNull().default(true),
  id: id(),
  name: text().notNull(),
  createdAt: created(),
});
export const role = pgEnum("workspace_role", ["admin", "member"]);
const workspaceRef = () =>
  text("workspace_id")
    .notNull()
    .references(() => workspace.id, { onDelete: "cascade" });
export const securityEvent = pgTable(
  "security_event",
  {
    id: id(),
    workspaceId: workspaceRef(),
    actor: text(),
    name: text(),
    version: text(),
    action: text().notNull(),
    createdAt: created(),
  },
  (t) => [index("security_events").on(t.workspaceId, t.createdAt)],
);
export const workspaceBilling = pgTable("workspace_billing", {
  workspaceId: workspaceRef().primaryKey(),
  customer: text().notNull().unique(),
  method: text(),
  subscription: text().unique(),
  setupSession: text("setup_session"),
});
export const importRun = pgTable(
  "import_run",
  {
    userId: userRef("user_id"),
    workspaceId: workspaceRef(),
    found: integer().notNull(),
    total: integer().notNull(),
    imported: integer().notNull(),
    skipped: integer().notNull(),
    current: text(),
    folders: text().array().notNull(),
    finishedAt: time("finished_at"),
    updatedAt: updated(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.workspaceId] })],
);
export const invite = pgTable(
  "invite",
  {
    id: id(),
    workspaceId: workspaceRef(),
    email: text().notNull(),
    token: text().notNull().unique(),
    invitedBy: userRef("invited_by"),
    createdAt: created(),
    expiresAt: time("expires_at").notNull(),
  },
  (t) => [unique().on(t.workspaceId, t.email)],
);
export const membership = pgTable(
  "membership",
  {
    workspaceId: workspaceRef(),
    userId: userRef("user_id"),
    role: role().notNull(),
    lastSyncedAt: time("last_synced_at"),
    createdAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    unique().on(t.userId),
  ],
);
export const githubInstallation = pgTable("github_installation", {
  id: text().primaryKey(),
  workspaceId: workspaceRef(),
  account: text().notNull(),
  connectedBy: userRef("connected_by"),
  createdAt: created(),
});
export const githubRepo = pgTable(
  "github_repo",
  {
    id: id(),
    workspaceId: workspaceRef(),
    installationId: text("installation_id")
      .notNull()
      .references(() => githubInstallation.id, { onDelete: "cascade" }),
    repoId: text("repo_id").notNull(),
    fullName: text("full_name").notNull(),
    defaultBranch: text("default_branch").notNull(),
    writeBack: boolean("write_back").notNull().default(false),
    prNumber: integer("pr_number"),
    prUrl: text("pr_url"),
    branchHead: text("branch_head"),
    leaseUntil: time("lease_until"),
    dirty: boolean().notNull().default(false),
    retryAfter: time("retry_after"),
    failures: integer().notNull().default(0),
    lastError: text("last_error"),
    lastSha: text("last_sha"),
    syncedAt: time("synced_at"),
    problems: text(),
    selection: text(),
    connectedBy: userRef("connected_by"),
  },
  (t) => [unique().on(t.workspaceId, t.repoId)],
);
export const skill = pgTable(
  "skill",
  {
    id: id(),
    kind: text({ enum: ["skill", "agent", "mcp"] })
      .notNull()
      .default("skill"),
    workspaceId: workspaceRef(),
    name: text().notNull(),
    description: text().notNull(),
    repoId: text("repo_id").references(() => githubRepo.id, {
      onDelete: "set null",
    }),
    state: text({ enum: ["active", "deprecated", "archived"] })
      .notNull()
      .default("active"),
    reason: text(),
    replacementId: text("replacement_id").references(
      (): AnyPgColumn => skill.id,
      { onDelete: "set null" },
    ),
    stateChangedBy: text("state_changed_by").references(() => user.id, {
      onDelete: "set null",
    }),
    stateChangedAt: time("state_changed_at"),
    originUrl: text("origin_url"),
    originSha: text("origin_sha"),
    originVersion: integer("origin_version"),
    folder: text(),
    repoBase: integer("repo_base"),
    repoPending: integer("repo_pending"),
    repoConflict: boolean("repo_conflict").notNull().default(false),
    treeSha: text("tree_sha"),
    link: text().unique(),
    createdBy: text("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: created(),
  },
  (t) => [unique().on(t.workspaceId, t.name)],
);
export const skillVersion = pgTable(
  "skill_version",
  {
    id: id(),
    skillId: text("skill_id")
      .notNull()
      .references(() => skill.id, { onDelete: "cascade" }),
    findings: jsonb().$type<Finding[]>(),
    review: text({ enum: ["warning", "pending", "approved", "rejected"] }),
    description: text(),
    number: integer().notNull(),
    version: text().notNull(),
    message: text().notNull(),
    authorUserId: text("author_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    commitSha: text("commit_sha"),
    commitUrl: text("commit_url"),
    commitAuthor: text("commit_author"),
    authorAgent: text("author_agent"),
    createdAt: created(),
  },
  (t) => [unique().on(t.skillId, t.number), unique().on(t.skillId, t.version)],
);
export const blob = pgTable("blob", {
  hash: text().primaryKey(),
  storage: text({ enum: ["db", "s3"] })
    .default("db")
    .notNull(),
  binary: boolean().default(false).notNull(),
  content: text().notNull(),
  size: integer().notNull(),
});
export const skillVersionFile = pgTable(
  "skill_version_file",
  {
    versionId: text("version_id")
      .notNull()
      .references(() => skillVersion.id, { onDelete: "cascade" }),
    path: text().notNull(),
    executable: boolean().notNull().default(false),
    modeKnown: boolean("mode_known").notNull().default(false),
    blobHash: text("blob_hash")
      .notNull()
      .references(() => blob.hash),
  },
  (t) => [primaryKey({ columns: [t.versionId, t.path] })],
);

export const oauthClient = pgTable(
  "oauth_client",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull().unique(),
    clientSecret: text("client_secret"),
    clientDiscoveryId: text("client_discovery_id"),
    disabled: boolean("disabled").default(false),
    skipConsent: boolean("skip_consent"),
    enableEndSession: boolean("enable_end_session"),
    subjectType: text("subject_type"),
    scopes: text("scopes").array(),
    clientCredentialsScopes: text("client_credentials_scopes")
      .array()
      .default([]),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at"),
    updatedAt: timestamp("updated_at"),
    name: text("name"),
    uri: text("uri"),
    icon: text("icon"),
    contacts: text("contacts").array(),
    tos: text("tos"),
    policy: text("policy"),
    softwareId: text("software_id"),
    softwareVersion: text("software_version"),
    softwareStatement: text("software_statement"),
    redirectUris: text("redirect_uris").array().notNull(),
    postLogoutRedirectUris: text("post_logout_redirect_uris").array(),
    backchannelLogoutUri: text("backchannel_logout_uri"),
    backchannelLogoutSessionRequired: boolean(
      "backchannel_logout_session_required",
    ),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
    applicationType: text("application_type"),
    jwks: text("jwks"),
    jwksUri: text("jwks_uri"),
    grantTypes: text("grant_types").array(),
    responseTypes: text("response_types").array(),
    requirePKCE: boolean("require_pkce"),
    dpopBoundAccessTokens: boolean("dpop_bound_access_tokens").default(false),
    referenceId: text("reference_id"),
    metadata: jsonb("metadata"),
  },
  (t) => [index("oauth_client_user_id_idx").on(t.userId)],
);
export const oauthResource = pgTable("oauth_resource", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull().unique(),
  name: text("name").notNull(),
  accessTokenTtl: integer("access_token_ttl"),
  refreshTokenTtl: integer("refresh_token_ttl"),
  signingAlgorithm: text("signing_algorithm"),
  signingKeyId: text("signing_key_id"),
  allowedScopes: text("allowed_scopes").array(),
  customClaims: jsonb("custom_claims"),
  dpopBoundAccessTokensRequired: boolean(
    "dpop_bound_access_tokens_required",
  ).default(false),
  disabled: boolean("disabled").default(false),
  createdAt: timestamp("created_at"),
  updatedAt: timestamp("updated_at"),
  policyVersion: integer("policy_version").default(1),
  metadata: jsonb("metadata"),
});
export const oauthClientResource = pgTable(
  "oauth_client_resource",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    resourceId: text("resource_id")
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: "cascade" }),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at"),
  },
  (t) => [
    index("oauth_client_resource_client_id_idx").on(t.clientId),
    index("oauth_client_resource_resource_id_idx").on(t.resourceId),
    uniqueIndex("oauth_client_resource_0_unique").on(t.clientId, t.resourceId),
  ],
);
export const oauthRefreshToken = pgTable(
  "oauth_refresh_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => session.id, {
      onDelete: "set null",
    }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
    revoked: timestamp("revoked"),
    rotatedAt: timestamp("rotated_at"),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: timestamp("rotation_replay_expires_at"),
    authTime: timestamp("auth_time"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (t) => [
    index("oauth_refresh_token_client_id_idx").on(t.clientId),
    index("oauth_refresh_token_session_id_idx").on(t.sessionId),
    index("oauth_refresh_token_user_id_idx").on(t.userId),
    index("oauth_refresh_token_authorization_code_id_idx").on(
      t.authorizationCodeId,
    ),
  ],
);
export const oauthAccessToken = pgTable(
  "oauth_access_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => session.id, {
      onDelete: "set null",
    }),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    refreshId: text("refresh_id").references(() => oauthRefreshToken.id, {
      onDelete: "cascade",
    }),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
    revoked: timestamp("revoked"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (t) => [
    index("oauth_access_token_client_id_idx").on(t.clientId),
    index("oauth_access_token_session_id_idx").on(t.sessionId),
    index("oauth_access_token_user_id_idx").on(t.userId),
    index("oauth_access_token_authorization_code_id_idx").on(
      t.authorizationCodeId,
    ),
    index("oauth_access_token_refresh_id_idx").on(t.refreshId),
  ],
);
export const oauthConsent = pgTable(
  "oauth_consent",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    scopes: text("scopes").array().notNull(),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (t) => [
    index("oauth_consent_client_id_idx").on(t.clientId),
    index("oauth_consent_user_id_idx").on(t.userId),
  ],
);
export const oauthClientAssertion = pgTable("oauth_client_assertion", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
});

export const agentConnection = pgTable(
  "agent_connection",
  {
    userId: userRef("user_id"),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    name: text().notNull(),
    lastUsedAt: time("last_used_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.clientId] })],
);
export const agentFeedback = pgTable("agent_feedback", {
  id: id(),
  userId: userRef("user_id"),
  workspaceId: workspaceRef(),
  agentName: text("agent_name"),
  whatHappened: text("what_happened").notNull(),
  createdAt: created(),
});

export const team = pgTable(
  "team",
  {
    id: id(),
    workspaceId: workspaceRef(),
    name: text().notNull(),
  },
  (t) => [unique().on(t.workspaceId, t.name)],
);
export const teamMember = pgTable(
  "team_member",
  {
    teamId: text("team_id")
      .notNull()
      .references(() => team.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => membership.userId, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.userId] })],
);
export const grantKind = pgEnum("grant_kind", ["workspace", "user", "team"]);
export const grantLevel = pgEnum("grant_level", ["use", "edit"]);
export const skillGrant = pgTable(
  "skill_grant",
  {
    skillId: text("skill_id")
      .notNull()
      .references(() => skill.id, { onDelete: "cascade" }),
    kind: grantKind().notNull(),
    subjectId: text("subject_id").notNull(),
    level: grantLevel().notNull(),
  },
  (t) => [primaryKey({ columns: [t.skillId, t.kind, t.subjectId] })],
);

export const stack = pgTable(
  "stack",
  {
    id: id(),
    repoId: text("repo_id").references(() => githubRepo.id, {
      onDelete: "set null",
    }),
    folder: text(),
    problems: text(),
    allowedBy: text("allowed_by").references(() => user.id, {
      onDelete: "set null",
    }),
    allowedAt: time("allowed_at"),
    heldFolders: text("held_folders").array(),
    heldSha: text("held_sha"),
    heldFingerprint: text("held_fingerprint"),
    acceptedSource: jsonb("accepted_source").$type<
      ReturnType<typeof import("../plugin-files.js").runningCode> & {
        agentNames?: Record<string, string>;
        omittedAgents?: string[];
        declinedConversions?: string[];
        treeHash?: string;
        scans?: import("../plugin-files.js").SelectionScan[];
        memberTrees?: Record<string, string>;
        manifestShapes?: Record<string, string>;
      }
    >(),
    heldChanges: text("held_changes"),
    declinedFingerprint: text("declined_fingerprint"),
    syncedAt: time("synced_at"),
    link: text().unique(),
    defaultOn: boolean("default_on").notNull().default(false),
    workspaceId: workspaceRef(),
    name: text().notNull(),
    description: text().notNull(),
    originUrl: text("origin_url"),
    originSha: text("origin_sha"),
    originVersion: text("origin_version"),
    createdBy: text("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: created(),
  },
  (t) => [unique().on(t.workspaceId, t.name)],
);
export const stackGrant = pgTable(
  "stack_grant",
  {
    stackId: text("stack_id")
      .notNull()
      .references(() => stack.id, { onDelete: "cascade" }),
    sharedBy: text("shared_by").references(() => user.id, {
      onDelete: "set null",
    }),
    kind: grantKind().notNull(),
    subjectId: text("subject_id").notNull(),
    level: grantLevel().notNull(),
  },
  (t) => [primaryKey({ columns: [t.stackId, t.kind, t.subjectId] })],
);

export const stackState = pgTable(
  "stack_state",
  {
    stackId: text("stack_id")
      .notNull()
      .references(() => stack.id, { onDelete: "cascade" }),
    userId: userRef("user_id"),
    on: boolean("on"),
  },
  (t) => [primaryKey({ columns: [t.stackId, t.userId] })],
);

export const stackPluginFile = pgTable(
  "stack_plugin_file",
  {
    stackId: text("stack_id")
      .notNull()
      .references(() => stack.id, { onDelete: "cascade" }),
    path: text().notNull(),
    executable: boolean().notNull().default(false),
    modeKnown: boolean("mode_known").notNull().default(false),
    blobHash: text("blob_hash")
      .notNull()
      .references(() => blob.hash),
  },
  (t) => [primaryKey({ columns: [t.stackId, t.path] }), index().on(t.blobHash)],
);

export const stackSkill = pgTable(
  "stack_skill",
  {
    stackId: text("stack_id")
      .notNull()
      .references(() => stack.id, { onDelete: "cascade" }),
    skillId: text("skill_id")
      .notNull()
      .references(() => skill.id, { onDelete: "cascade" }),
    folder: text(),
    position: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.stackId, t.skillId] }),
    unique().on(t.stackId, t.position),
    index().on(t.skillId),
  ],
);
export const skillUse = pgTable(
  "skill_use",
  {
    id: id(),
    skillId: text("skill_id")
      .notNull()
      .references(() => skill.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    agent: text().notNull(),
    createdAt: created(),
  },
  (t) => [index().on(t.skillId, t.createdAt)],
);
export const marketplace = pgTable("marketplace", {
  workspaceId: workspaceRef().primaryKey(),
  installationId: text("installation_id")
    .notNull()
    .references(() => githubInstallation.id, { onDelete: "cascade" }),
  repoId: text("repo_id").notNull().unique(),
  fullName: text("full_name").notNull(),
  prNumber: integer("pr_number"),
  prUrl: text("pr_url"),
  pluginModes: jsonb("plugin_modes")
    .$type<{
      base: Record<string, boolean>;
      pending: Record<string, boolean>;
    }>()
    .notNull()
    .default({ base: {}, pending: {} }),
  owned: jsonb().$type<string[]>().notNull().default([]),
  pending: jsonb().$type<string[]>().notNull().default([]),
  enabled: boolean().notNull().default(true),
  branchHead: text("branch_head"),
  leaseUntil: time("lease_until"),
  lastError: text("last_error"),
  retryAfter: time("retry_after"),
  failures: integer().notNull().default(0),
  dirty: boolean().notNull().default(true),
});
export const stackRepo = pgTable(
  "stack_repo",
  {
    id: id(),
    marketplaceId: text("marketplace_id").references(
      () => marketplace.workspaceId,
      { onDelete: "cascade" },
    ),
    stackId: text("stack_id")
      .notNull()
      .references(() => stack.id, { onDelete: "cascade" }),
    installationId: text("installation_id")
      .notNull()
      .references(() => githubInstallation.id, { onDelete: "cascade" }),
    repoId: text("repo_id").notNull(),
    fullName: text("full_name").notNull(),
    defaultBranch: text("default_branch").notNull(),
    folder: text().notNull(),
    prNumber: integer("pr_number"),
    prUrl: text("pr_url"),
    checkedAt: time("checked_at"),
  },
  (t) => [
    uniqueIndex("stack_repo_delivery_unique")
      .on(t.stackId, t.repoId)
      .where(sql`${t.marketplaceId} is null`),
    unique().on(t.stackId, t.marketplaceId),
  ],
);
export const stackRepoSkill = pgTable(
  "stack_repo_skill",
  {
    stackRepoId: text("stack_repo_id")
      .notNull()
      .references(() => stackRepo.id, { onDelete: "cascade" }),
    skillId: text("skill_id")
      .notNull()
      .references(() => skill.id, { onDelete: "cascade" }),
    base: integer().notNull(),
    edited: boolean().notNull(),
    conflict: boolean().notNull(),
    pending: integer(),
    resetting: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.stackRepoId, t.skillId] })],
);

export const pendingShare = pgTable(
  "pending_share",
  {
    inviteId: text("invite_id")
      .notNull()
      .references(() => invite.id, { onDelete: "cascade" }),
    skillId: text("skill_id").references(() => skill.id, {
      onDelete: "cascade",
    }),
    stackId: text("stack_id").references(() => stack.id, {
      onDelete: "cascade",
    }),
    level: grantLevel().notNull(),
    sharedBy: text("shared_by").references(() => user.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    unique().on(t.inviteId, t.skillId),
    unique().on(t.inviteId, t.stackId),
    check("one_resource", sql`num_nonnulls(${t.skillId}, ${t.stackId}) = 1`),
  ],
);

export const pendingUpload = pgTable(
  "pending_upload",
  {
    userId: text("user_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    hash: text().notNull(),
    size: integer().notNull(),
    verified: boolean().notNull().default(false),
    disposable: boolean().notNull(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.workspaceId, t.hash] }),
    index().on(t.createdAt),
  ],
);
export const automationToken = pgTable("automation_token", {
  id: id(),
  workspaceId: workspaceRef(),
  name: text().notNull(),
  digest: text().notNull().unique(),
  prefix: text().notNull(),
  creatorName: text("creator_name").notNull(),
  creatorId: text("creator_id").references(() => user.id, {
    onDelete: "set null",
  }),
  stackId: text("stack_id").references(() => stack.id, {
    onDelete: "set null",
  }),
  stackName: text("stack_name"),
  createdAt: created(),
  expiresAt: time("expires_at"),
  lastUsedAt: time("last_used_at"),
});
