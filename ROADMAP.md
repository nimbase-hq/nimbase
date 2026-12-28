# Nimbase roadmap

What we plan to build. [DECISIONS.md](DECISIONS.md) says what the product does today.

Nimbase is where a team keeps its agent skills, grouped into stacks, for every agent they use. A stack is a named set of skills for one kind of work, and each person turns on the stacks they want.

## Stacks

- Give each stack a front page: what it is for and which skill to start with.
- Hold agents in a stack, not only skills.
- Let a skill need hooks and environment variables.
- Check a laptop for what its skills need.
- Tell a stack's owner when it changes.

## GitHub and codebases

- Show a codebase's own skill folders as a stack.
- Let a repo name the stacks it uses.
- Treat a repo link and its default branch link as one source.
- Sync from GitLab, Bitbucket and Azure DevOps.

## Quality

- Save a correction to a shared skill for everyone.

### Preview what agents see

- Show the skill as it appears in `find_skills` while the author edits its description.
- Highlight the part of the description that agents won't see in the listing.

### Test which skill an agent picks

- Save example prompts that should and shouldn't lead an agent to use a skill.
- Run the prompts against the team's enabled stacks and show which skills the agent picked or missed.
- Show which skills compete for the same prompts and offer to merge overlapping skills.

### Compare skill versions

- Run past tasks on the person's own agent with two versions of a skill or with and without the skill.
- Show how often the agent picked the right skill, used it when it shouldn't, and completed the task.
- Show token use and which tasks started passing or failing in version history.
- Connect a team's evals tool.

### Check skill portability

- Check imported and exported skills against the Agent Skills specification.
- Show missing files, required tools and environment variables, and agent-specific settings in one report.
- Flag long instructions that could move into reference files agents load on demand.

## Review and access

- Always review changes to chosen skills.
- Release a version to a few people first.
- Show who has the latest version.
- Add single sign-on.
- Add a full audit log.

## Local work

- Publish local edits back without an explicit command.
- Create a personal version of a shared skill.

## Shared instructions

- Keep a team's `AGENTS.md` templates beside its skills.

## Other

- Take a new teammate from an invite straight to a first skill.
- Turn a document into a skill.
- Keep hosted skill files in a team's own bucket.
- Join multiple workspaces with one account.
- Add Slack integration.
- Suggest skills from agent traces.
