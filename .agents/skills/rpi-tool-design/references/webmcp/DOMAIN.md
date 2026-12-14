---
name: "webmcp"
description: "WebMCP tool design and the agent-facing tool contract: registering tools with document.modelContext, scoping one function per tool, naming tools by effect, schema and validation split, error messages as recovery instructions, and registering tools against page state."
---

# WebMCP

Use WebMCP for an action tied to an open page and its current state. An independently available capability belongs on a server. For a new tool set read the [design framework](references/tool-design-framework.md) and work through `rpi-tool-design` before implementation.

## Identify the failing boundary

The [10 December 2026 WebMCP draft](https://webmachinelearning.github.io/webmcp/) describes registration, discovery with `getTools()`, `toolchange` and execution with `executeTool()`. A discovered tool refers to one registration. Treat these as draft behavior. Verify support in the target browser and keep all use of `document.modelContext` inside one adapter.

- If the required API is missing, report browser support as unavailable. Keep the ordinary page interaction usable. No server rejection occurred.
- If registration fails, inspect the adapter, current view and duplicate registrations. If a call reached the server, inspect validation and authorization for the actual caller. Never bypass a denial by switching interfaces.
- Register only while the view and prerequisites apply. Abort on unmount or a change of identity or selection. Discard late results. A same-name tool after remount is a new registration. Discard old handles and rediscover the current tools.

## Name By Effect

Give each tool one function and a positive description. Split `manage_booking` into search and booking actions. `start_event_creation` opens a form. `create_event` commits the event. Never infer approval for the second from a request for the first.

Accept raw input such as “Express” or “next Tuesday”. Resolve IDs, dates and time zones in code. Ask about ambiguous intent. Use the schema to describe valid inputs. Check types, allowed values and current state in the handler. Validate inputs and enforce permissions again on the server. Check the returned shape before exposing a JSON-serializable result. An MCP `content` envelope is an application convention.

## Errors Are Recovery Instructions

Return a safe next action without stack traces, private data or guessed corrections.

- **Wrong state or missing prerequisite.** Ask the user to sign in or reopen the relevant view.
- **Invalid parameter.** Give an accepted date or status format.
- **Unexpected result.** Suggest broadening an empty search. Reject malformed output before using it.
- **Business rule violation.** For a booking conflict offer verified alternatives.

## A read-only search across a remount

This adapter example uses an application lookup that returns an HTTP status and recipe names. The injected document and lookup make the boundary testable. `readWithRecovery` uses application handles that expose `execute`. Map browser discovery, execution, serialization and stale-handle errors in the adapter. These handles are a simulation of that boundary.

```js
function mountSearch(document, lookup) {
  const context = document?.modelContext
  if (typeof context?.registerTool !== 'function') return { state: 'unavailable' }

  const lifetime = new AbortController()
  const signal = lifetime.signal
  const cancelled = { error: 'cancelled', next: 'Check the current view.' }
  const tool = {
    name: 'search_recipes',
    description: 'Search the current recipe list by text.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    async execute(input) {
      if (signal.aborted) return { error: 'stale', next: 'Rediscover the current search.' }
      if (typeof input?.query !== 'string' || !input.query.trim())
        return { error: 'input', next: 'Supply a recipe or ingredient name.' }
      let reply
      try {
        reply = await lookup(input.query.trim(), { signal })
      } catch {
        return signal.aborted ? cancelled : { error: 'request', next: 'Check service availability.' }
      }
      if (signal.aborted) return cancelled
      if (reply?.status === 403) return { error: 'denied', next: 'Check access to this list.' }
      const names = reply?.status === 200 && Array.isArray(reply.names) ? [...reply.names] : null
      if (!names || !names.every(name => typeof name === 'string' && name.trim()))
        return { error: 'output', next: 'Check the search response before using it.' }
      if (!names.length) return { error: 'empty', next: 'Try a broader search.' }
      return { names }
    }
  }
  try {
    context.registerTool(tool, { signal })
  } catch {
    lifetime.abort()
    return { state: 'registration failed', next: 'Check the current view and duplicate tools.' }
  }
  return { state: 'registered', unmount: () => lifetime.abort() }
}

async function readWithRecovery(handle, input, discover, mayRetry) {
  const result = await handle.execute(input)
  if (result.error !== 'stale') return result
  const fresh = await discover()
  if (!fresh || fresh === handle || fresh.name !== handle.name) return result
  if (await mayRetry(fresh, input) !== true) return result
  return fresh.execute(input)
}
```

Retry a stale read once only if the fresh tool, target, request and current authority match. Cancellation is a stop. A cancelled write may already have taken effect. Check its recorded outcome before any separately authorized retry. Never repeat an uncertain effect.

Exercise allowed, denied and malformed responses, cancellation during a request and stale handles after remount. Assert no call reaches the replacement through the old handle. Verify one permitted retry and no second retry. Record simulated results separately from actual browser behavior. Role-play clean and vague requests and ship evaluations for tool choice, parameters, state transitions and recovery.
