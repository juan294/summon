# Summon

Open your Ghostty or Rex project workspace with one command.

[![CI](https://github.com/juan294/summon/actions/workflows/ci.yml/badge.svg)](https://github.com/juan294/summon/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/summon-ws)](https://www.npmjs.com/package/summon-ws)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![CodeQL](https://github.com/juan294/summon/actions/workflows/codeql.yml/badge.svg?branch=develop)](https://github.com/juan294/summon/actions/workflows/codeql.yml)

Start your editor or coding agents, Git UI, and dev server in the terminal’s native panes. Summon remembers layouts by project and detects Ghostty or Rex from the terminal where you run it.

<a href="https://chapa.thecreativetoken.com/u/juan294"><img src="https://chapa.thecreativetoken.com/u/juan294/badge.svg" alt="Juan González’s Chapa impact badge" width="100%" /></a>

## Get started

Use macOS with [Ghostty 1.3.1 or newer](docs/ghostty.md) or [Rex](docs/rex.md). Install with Homebrew, or run `npm install -g summon-ws` with Node.js 22.12 or newer.

```sh
brew install juan294/tap/summon
```

From your project directory, run `summon .`.

The first-run wizard helps you choose commands and a layout. Run `summon setup` to change your defaults or `summon doctor` to check your terminal. Review project `.summon` files before granting trust. They can start commands on your machine.

## Documentation

- [First-run wizard preview](assets/setup-wizard.gif) and [user manual](docs/user-manual.md)
- [Rex workflows](docs/rex.md) and [Ghostty workflows](docs/ghostty.md)
- [Contributing](CONTRIBUTING.md), [security](SECURITY.md), and [changelog](CHANGELOG.md)

## License

[MIT](LICENSE)
