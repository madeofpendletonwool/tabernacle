# Contributing

Bug reports, ideas and pull requests are welcome. For anything big, open an issue first so we can
agree on the shape of it before you spend the time.

## Getting it running

You need Go 1.27+ and Node 24+.

```sh
cd web && npm ci && cd ..
make dev    # the API on :8080 and Vite on :5173, which proxies /api
make test   # everything CI runs, plus the speed tests
```

`go test ./...` takes a few minutes; `go test -short ./...` skips the speed tests.
[How it works](docs/architecture.md) says what lives where.

## Before you send a pull request

- `make test` passes, and new behaviour has a test.
- **Database changes** are a new migration at the end of `migrate.go`. Never edit an existing one.
- **Drafts** are checked by the server in Go and by the app in TypeScript. Change both, and the
  shared fixtures that keep them in step.
- **Recordings are never altered or deleted** except when the person asks for it.
- **No features that write music or lyrics.** Listening, sorting, measuring and transcribing are fine.
- Don't add real song lyrics or other people's tabs to tests or docs. Make some up.
- Look at it on a phone width, and in light and dark.
- User-facing changes are described in `docs/`.

By contributing you agree that your work is released under the [GPL-3.0](LICENSE).
