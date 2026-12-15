---
name: "rpi-tool-design"
description: "Derive an agent-facing tool contract and seed evaluations from clean and vague role-play transcripts grounded in the actual initial state."
argument-hint: "[request]"
---
The request is supplied as literal arguments: $ARGUMENTS


# Design agent-facing tools

Use this before `rpi-plan` for an existing or proposed agent-facing surface. Skip it if none is planned. State the intended outcome, required context and scope limits. If the goal is unclear, stop and return to `rpi-brainstorm`.

## Project overlay

Open `.rpi/project/rpi-tool-design.md` directly by that path (a file search or glob can skip the hidden `.rpi` directory). If it exists, read it completely before you start, together with the controlling instructions. It adds this project's procedure and checks and can make this workflow stricter. It cannot grant push, tag, merge, deployment or publication authority. It cannot relax a gate: a rule that blocks or permits a release, publication, merge, deployment or phase acceptance, or a safety or authorization rule. It can change other procedure detail only under a `## Declared overrides` heading that quotes the stock rule, gives the reason and names the owner decision. Name the overlay you read, and any declared override you applied, in the handoff.

## Trace the interaction

Read the bundled [WebMCP contract](references/webmcp/DOMAIN.md) and [design framework](references/webmcp/references/tool-design-framework.md) completely. Stop on a missing reference and name its path. Identify the actual interface. Keep browser WebMCP registration and lifetime separate from an MCP server's tool contract.

1. Establish the initial view, loaded data, login state, filters and selection from code. Cite `file:line` for each fact. Separate what the agent already knows from system limits, permissions and unavailable data.
2. Role-play the clean request turn by turn. Record what the agent needs, its next action, the tool or question, and the expected response and state. If a capability is missing, mark the gap, propose the smallest contract change and replay that turn.
3. Repeat with the same goal underspecified. Missing intent calls for clarification before any effect. Resolve facts already available. Never invent a required parameter.
4. Include failure and recovery in each transcript. On a stale selection after remount, act on neither the old item nor its replacement. Rediscover current options and resolve the intended target. A denied action leaves state unchanged. For an authorized retry, check for prior success and verify one effect in total.

## Contract and seed evaluations

Save `docs/plans/YYYY-MM-DD-tools-[slug].md` with the goal, initial state, both transcripts and gaps for planning. Include only tools needed by a turn.

- Give each tool one effect, an unambiguous name and description, a schema for raw user input, handler validation and permission checks, return shape and availability by state.
- Give a recovery message for each failure class, covering wrong state or missing prerequisite, invalid parameter, unexpected result and business rule violation.
- Derive seed evaluations from each turn. Record the expected tool and parameters or no call, allowed and forbidden effects, expected state and recovery. Flag missing tools, checks and recovery paths. Leave execution and deployment to separately authorized work.

Use at most three temporary `[NEEDS CLARIFICATION]` markers. Resolve all before acceptance. Use no placeholders. Review and repair the specification against both transcripts. Preserve it before cleanup. Report its path to `rpi-plan` and stop unless continuation is explicit. No implementation or live actions here.
