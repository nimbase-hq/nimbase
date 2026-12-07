---
name: team-skills
description: Find and follow your team's agent skills in Nimbase, and manage the team's skills and stacks there. Use at the start of a task to check whether the team has its own way of doing it, and when asked to save, change, share, import or review skills or stacks.
---

# Team skills

Your team keeps its skills in Nimbase, grouped into stacks. A skill is the team's instructions for one kind of task. Use the connected `nimbase` MCP server for everything below.

1. Before each task, call `find_skills` and read the names and descriptions. If one fits, call `use_skill` for its current instructions and follow them. Briefly name the returned skill and version. If none fits, carry on as usual.
2. Follow a team skill over your own defaults, but never over what the person asks in this conversation.
3. Before you change anything in Nimbase (a skill, a stack, who has access, people or teams), call `get_guide`, then call it again with the topic it names for the job, and follow that. The guide names the tool for each step.
4. For setup or a first task, call `get_guide` with topic `onboarding`. Help the person get a useful result on their actual task. With shell access on the person's laptop, follow the onboarding guide to run npx -y nimbase@latest import --dry-run and offer a private import once, after any task they arrived with. Upload, save or share only with their agreement.
5. If Nimbase gets in your way, call `report_issue`, then carry on.

If the `nimbase` tools are missing or sign-in fails, preserve the current task and help the person connect or reauthenticate. The address is `https://skills.nimbase.ai/mcp`, and https://skills.nimbase.ai/setup.md has the current setup instructions. Use the sign-in link returned by the client; never invent one or ask for a token in chat. Resume the task after sign-in. If Nimbase remains unavailable, say you could not load the team's instructions and continue when possible.
