# RPI workflow

Follow the RPI Details section in `AGENTS.md`. Stop for phase acceptance unless the user explicitly authorizes continuation. Verify every phase and keep parallel work local.

Run `/rpi-explore-release` on the fixed candidate after `/rpi-update-docs` and before `/rpi-release`. Wave B charter reports supply the `charter.*` rows in the release evidence manifest. A failed or incomplete charter blocks release through `pnpm analyze:release`. Follow [the release checklist](../../docs/release/release-checklist.md) from the release PR onward.
