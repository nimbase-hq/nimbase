# Nimbase decisions

Where the product and the infrastructure stand.

## Product

- Nimbase is a registry for a team's agent skills.
- The skill is the unit. A stack is an ordered list of skills.
- Skills and stacks are what people create, edit and share.
- Subagents and MCP servers come in with imports and can be edited. The web app creates only skills.
- A stack imported from a plugin carries its licence and the files it needs to run. Documentation, tests and build files stay behind. A plugin that runs code also carries the files at its top level and the paths its commands and scripts name. They are read-only and travel with the stack.
- A skill can list the tools it needs, each met by an MCP server, a command or either. The list lives in `nimbase.json` beside `SKILL.md`, so it is versioned with the skill.
- Without that file, a skill's needs are the MCP servers its `agents/openai.yaml` declares.
- A stack's needs are those of its skills, merged by name.
- The skill and stack pages show needs. Nimbase does not check or install them.
- Each skill lives in Nimbase or in a connected GitHub repo.
- It works with coding agents and AI chat apps: Claude Code, Claude, ChatGPT, Codex, Cursor and any other MCP client.
- A web app to browse, create, edit, share and see history.
- The Skills page has search, ownership and stack filters, and sorting. When empty, it offers to bring in the person’s skills.
- No desktop app.
- The server makes no model calls. All AI work runs on the user's own agent.
- Sign-in with GitHub, Google or a link sent by email. One email is one account across all three.

## GitHub

- Members can import private, editable skills from public GitHub folders or zip files. A zip can hold many skills, with each chosen before import.
- Public GitHub imports record the source folder and commit and update only when an editor asks.
- A plugin link imports its declared skills, or every skill in the plugin when its declared folders hold none. A marketplace link lets you pick one plugin, including one that has hooks or servers and no skills.
- A connected repo and a public stack link also take a plugin that has hooks or servers and no skills.
- A plugin can name other plugins it depends on. The import preview and the stack page list them and say which the workspace lacks. Nothing is imported for them.
- A repo with a skill at its root and more in nested folders imports all of them. When a repo ships the same skill in several folders, one copy is imported.
- File imports repair a missing or invalid name, description or front matter and say what changed. Agent and web edits keep every front matter key.
- An imported plugin's MCP servers become the needs of its skills that list none. Carried MCP config blanks environment and header values, URL credentials and sensitive arguments. Plugin imports omit credential files. Connected repos are left as they are.
- A stack imported from GitHub remembers its source and version.
- A stack downloads as a plugin. One that came from a plugin keeps its layout, with the current skills in place. One built in Nimbase gets an Agent Plugins manifest and a Claude Code manifest, plus MCP config for needs met by a remote server.
- A workspace can publish every workspace-shared stack to one GitHub marketplace. Changes go through one pull request. Repo edits to skills follow stack delivery rules. A source repo cannot be the marketplace. Moving or disabling it closes its pull request and leaves the published files in place. Only a branch still at the recorded Nimbase commit is removed.
- Marketplace catalogs retain their identity and foreign entries. A colliding foreign plugin name needs review before publication. Published plugin manifests omit fixed versions.
- The stack page says what a stack carries and that hooks run commands on the person's computer.
- An editor can check for updates. Updating never deletes a skill or replaces one edited in Nimbase unless asked.
- Workspace admins connect repositories through a GitHub App installation.
- A plugin or folder becomes one stack. A marketplace gives each picked plugin its own stack. A single skill stays loose.
- The admin chooses who can use each stack or loose skill. Stack members reach people through the stack.
- Connected stacks are edited in GitHub. Connected skills are edited in GitHub by default. An admin can enable two-way sync per repo to send skill edits from Nimbase in one pull request. Stack sharing stays editable in Nimbase.
- Older connections keep sharing loose skills until an admin converts them. Converted stacks start on.
- Pushes and manual syncs follow the default branch, adding new members, versioning changed skills and removing missing folders. Skipped folders record a reason on their stack.
- A failed or partial scan changes nothing. A broken `SKILL.md` skips that folder.
- Disconnecting keeps the skills and stacks as editable copies without a repo source.
- Admins can deliver a stack to installed repositories through pull requests.
- Each repo copy remembers its shared version. Updates keep repo edits and mark overlapping changes for review.
- An admin can promote a repo edit to the shared skill or reset the copy through a pull request.

## Onboarding

- A new admin names the workspace, then connects an agent, adds skills and invites the team. Every step can be skipped.
- A person who joins by invite connects an agent.
- After connecting, a coding agent offers once to bring in skills from the laptop. It imports privately only on a yes, then offers automatic sync once.
- The steps show once, right after the workspace is made or joined. The page shows connection, discovery and private import as three steps for coding agents. Chat agents finish at connection.

## People

- A workspace has two roles: Admin and Member.
- A person belongs to one workspace.
- People join through an invite that an admin sends by email. An invite works once and lasts seven days.
- An admin can resend an invite, copy its link or cancel it.
- Admins change roles, remove people and make teams.

- Admins may offer membership to verified addresses at their own private email domain. A domain belongs to one workspace and joining is optional.
- Admins can suspend all public links and restore their tokens, export the current files of every skill, or delete the workspace while preserving people’s accounts.
- Account deletion removes private skills and stacks and preserves shared work and author names. The last person deletes the workspace. A sole admin must promote another person before leaving a populated workspace.
- People and agents send feedback to the same store. An optional feedback address receives a plain-text copy.

## Connector

- One connector serves every agent: a remote MCP server with OAuth, at `/mcp` on the app's address.
- The web app has a connect step for each agent, and lists the agents a person has connected. A person can disconnect an agent.
- Agent-first: what a person can do in the web app, an agent can do through the connector. Signing in, connecting a GitHub repo, exporting or deleting the workspace, deleting an account and disconnecting an agent stay in the web app.
- 28 tools, each defined once in a single list: the guide; find, use, read, save, upload, history and restore for skills; list, read, save and switch for stacks; delete, share, public link, import from GitHub and update from source for both; workspace and usage; invite, member, team and workspace settings plus list_stack_repos, add_stack_to_repos, update_stack_repos and resolve_repo_edit for admins; report an issue.
- The eight people, settings and stack delivery tools are listed only for admins.
- Reading a skill to edit it does not count as a use. Only following a skill does.
- Updates are patches: what a call leaves out is kept.
- The guide has nine topics, loaded one at a time: the core, building a stack, writing skills, sharing, importing, reviewing, local files, onboarding and an example PR description.
- The connector's opening instructions tell an agent to look for a skill before it starts a task, name the skills the person can use, and name the stacks that are off for them.
- Results and errors say the next step, because agents often skip the guide.
- `use_skill` lists a skill's needs before its instructions and tells the agent to check them first.
- `use_skill` says what changed since that person's agent last used the skill, newest three versions first.
- `save_skill` takes the needs list. After saving it notes a short description, instructions over 500 lines, MCP tools mentioned without needs, files the instructions point to that the skill lacks, MCP servers missing from needs, Nimbase tools that do not exist, and up to two similar skills the person can see. Notes never block a save.
- `get_skill` says why the person has the skill: they made it, a share, a team, the workspace or a stack.
- Every agent sees the same skills. For known chat apps, `find_skills` and the opening instructions identify skills that need a command line.
- Every call carries the agent's name, so each change shows who made it.
- One plugin serves Claude Code, Cursor and Codex. It adds the connector and one built-in skill.
- Claude gets a link that opens its connector form filled in.

## CLI

- `nimbase` keeps a laptop's skill folders in step with the registry, for coding agents that read skills as files.
- Import finds user-level skill folders, uploads new skills privately, adopts identical registry copies in place and links identical Agents and Claude copies.
- Commands: login, logout, status, sync, auto-sync, import and publish. Every connector tool is also a command with the same name, read from the server when it runs, so the two cannot drift.
- Skills are written to `~/.agents/skills` and linked into `~/.claude/skills`.
- By default sync shows what will change and waits for Enter. It merges independent edits and leaves conflicting folders untouched. Local edits stay unpublished.
- Auto-sync adds a session-start hook that runs sync --quiet without prompting or printing on success. Auto-sync --off removes it.
- A coding agent is told when the laptop is behind and offers to sync their skill files and mentions automatic updates.
- Import and publish skip environment files. Against older servers they skip binary files too.
- A project pin in `nimbase.json` can be optional. An optional skill that is missing, archived or out of reach is skipped with a warning.
- Publish sends a local skill up as a new version. It merges team changes first and stops on conflicts unless forced.
- Deleting a local folder and syncing takes the team's copy.
- The CLI signs in through the browser like an agent, and shows in the list of connected agents.

## Sharing

- A new Nimbase skill is private to the person who made it.
- Share a skill or a stack with a person, a team or the whole workspace.
- Two levels: can use and can edit.
- Admins can see every skill and stack and edit those that live in Nimbase.
- Sharing a stack gives access to its skills. Your stacks start on for you and newly shared stacks start off.
- A stack passes a skill on only while the person who made the stack can edit that skill.
- Your agents use skills you created, skills shared directly with you, your team or the workspace, and accessible skills in stacks you turned on.
- Turning a stack off affects only you and deletes nothing.
- Saving a stack keeps members the editor cannot see.
- A link lets anyone view and download a skill. It is off by default, needs no sign-in and never allows editing.
- Publishing a stack link requires edit access to the stack and every current member skill. Turning it off revokes the token.
- A stack link shows the publishing workspace name and the current stack and its skills in order.
- Visitors can download the whole stack or a single member skill.
- Adding a stack copies the selected skills with fresh history, skips names already taken and keeps no connection to the publisher.
- Links cover people outside the workspace. There are no email guests for now.
- A skill or stack a person cannot see answers exactly like one that does not exist. A taken name still says it is taken.
- An access token reads workspace-shared skills or the skills of one chosen stack, and nothing else.

## Usage

- Each successful `use_skill` read waits up to one second to record the skill, person, agent and time, and returns the skill even if the write fails. Copies used from files on a laptop are not counted.
- Members see totals, last use and agents for visible skills. Admins see every skill, people counts and the split by person.
- Usage covers 7, 30 or 90 UTC days, with 30 days by default and in lists.

## Versions

- Every save makes a numbered version. The newest is live.
- An agent's edit goes live at once. There is no approval step.
- Each version records its author: a person, their agent or the Git commit author.
- Each version carries a one-line save or commit message.
- Undo and restore bring an earlier version back as a new version.
- A version holds at most 500 files and 25 MB. A text file is at most 1 MB and a binary file 3 MB.
- With a bucket, a binary file can be 50 MB and a version 250 MB.
- A file reference must belong to the workspace or to the caller’s pending uploads. Pending uploads expire after 24 hours and can total twice the version limit per person.
- Files move one at a time, so a large skill fits under the hosting request limit.

## Evals

- `pnpm evals` runs 50 use cases against Claude Code on Sonnet 5.5 and Codex on Sol 6.1, headless, on the person's own subscriptions.
- Each case gets a fresh local server with a seeded, fictional workspace, and one prompt that never names a tool.
- A case passes on the database state and the agent's tool calls afterwards, plus the sealed laptop file when specified.
- `--repeat` reruns each case, so one that passes only some of the time shows as flaky.
- Runs are sealed from the person's own skills, settings and connectors.

## Infrastructure

- Legal links are set by `TERMS_URL` and `PRIVACY_URL` and hidden when unset.
- One TypeScript repo, one package. Node 22 and pnpm.
- Server: Hono on Node.
- Database: Postgres through Drizzle. PGlite runs in its place when `DATABASE_URL` is unset.
- Files are stored by content hash in Postgres. An S3-compatible bucket is optional and then holds binary files, with direct uploads and downloads. Every upload is hashed before it is accepted.
- Sign-in: Better Auth.
- Email: Resend. Without it, invites are still made and an admin copies each link, and sign-in links are printed in the server log.
- Requests for a sign-in link are limited to five per client in ten minutes. Behind a reverse proxy, `TRUST_PROXY=true` reads the client address from the proxy.
- Web: React, Vite, Tailwind, Radix and Lucide. The design rules are in `DESIGN.md`.
- Checks: TypeScript, ESLint, Prettier and Vitest, run by `pnpm check`.
- Address: `skills.nimbase.ai`, with the API under `/api`.
- One hosted version, kept self-hostable with a Docker image and a compose file with Postgres.
- Hosting: Vercel for the app and Neon for Postgres. A push to `main` deploys, and production builds apply database changes.
- On a laptop, `NIMBASE_AUTH_DISABLED=true` signs in a sample user without OAuth keys. It works only on localhost and never in production.
- CI runs on every push to `main` and every pull request.

## Open source

- AGPL-3.0 for everything, the CLI included.
- Public on GitHub, with its full history.
- Outside changes come as pull requests. A contributor signs an agreement before their first one is merged.
