---
name: "macos-rules"
description: "Diagnose macOS launchd jobs that differ from a terminal, BSD grep flag errors and externally managed Python installations."
---

# macOS development

## A scheduled job produces no output

1. Identify the process. A terminal uses its shell environment. A LaunchAgent runs in a user context. A LaunchDaemon runs in the system domain and may use a configured service account. Verify the actual label, domain, account and plist. Check syntax with `plutil -lint "$plist"`.
2. Inspect `launchctl print "$target"` privately for the verified target, for example `gui/$(id -u)/$label` for the current graphical session or `system/$label` for a daemon. Check job state, executable paths, arguments, working directory, HOME, PATH, TERM and actual soft and hard descriptor limits. Compare with the failing process. Never dump credentials or assume interactive profiles load.
3. Check supported non-interactive authentication for the installed client and job account. Existing credentials may suffice. `claude setup-token` is one setup route. Installing a job, starting it or running an inference probe needs explicit authorization.
4. For an authorized scheduler test, use the project's procedure for the exact target. A successful `launchctl start` or a zero exit in `launchctl list` can coexist with a failed task. Require sanitized logs and fresh expected output from this run. A terminal success verifies only the terminal.

For a location-dependent `Unexpected` error, record macOS and client versions. Read the [historical launchd wrapper and limits](references/launchd.md) before considering the workaround. Restore a missing reference first. Compare direct and wrapped execution with identical inputs under the same authorized scheduler. The original report lacked a client version. Use the wrapper only for a reproduced failure and verify the original output again.

## grep rejects a flag

Check the installed executable. macOS BSD grep lacks `-P`. Changing from zsh to Bash cannot add PCRE support. For plain text use `grep -E`, `rg` or Python `re` with a supported pattern. For JSON, parse JSON:

```bash
python3 -c 'import json; print(json.load(open("package.json"))["version"])'
```

## pip reports an externally managed environment

Keep project libraries in the declared virtual environment. For a CLI verify its exact package name and publisher against official documentation before any authorized installation. For a verified Homebrew formula use `brew install "$formula"`. For a Python application use `pipx install "$package"`. Use the approved private registry for internal packages. Never bypass PEP 668, guess a package name or install a placeholder.
