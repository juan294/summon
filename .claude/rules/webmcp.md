---
description: WebMCP tool authoring -- registration lifecycle, adapter isolation, and the tool contract
paths:
  - "**/*webmcp*"
  - "**/tools/**"
  - "**/*.tool.{ts,tsx,js,jsx}"
---

# WebMCP Rules

During `rpi-bootstrap`, `rpi-adopt` or `rpi-update` compare the path selectors with actual registrations and handlers. Preserve project-specific coverage.

## Adapter isolation (Rule 91)

Confine `document.modelContext` to one adapter. Handlers use the adapter. Feature-detect the required draft API in the target browser. Missing support leaves browser execution unverified. Distinguish it from a rejected registration or server denial.

## Tool contract

- Give each tool one function and name its effect. Distinguish opening a form from completing an action.
- Accept raw values. Resolve IDs and dates in code. Validate input, authorize the actual caller on the server and verify the output shape before serialization. Give a safe recovery action on error.
- Register only for the current view and identity. Abort on unmount and discard late results. Reject stale handles even after a same-name remount. Rediscover and confirm the intended target and authority before one retry. Stop on cancellation. Check prior effects before any retry of a write.
- Exercise success, denial, malformed output, cancellation and remount. Keep simulations separate from actual browser evidence.

See the `webmcp` skill for the adapter example and recovery checks.
