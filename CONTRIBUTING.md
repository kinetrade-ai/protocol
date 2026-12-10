# Contributing

Thanks for helping. This is a v0.1 draft, so questions and disagreements with the design are as
useful as code.

## Licence of contributions

By submitting a contribution (an issue's suggested text, a pull request, a patch), you agree that
it is licensed under the [Apache License 2.0](LICENSE), the same licence as the project, as
described in section 5 of that licence. Only submit work you have the right to license this way.

## How to propose a change

- **Open an issue first** for anything beyond a typo, so we can agree on the change before you
  write it.
- **The spec comes first.** [spec/TRADE_PROTOCOL.md](spec/TRADE_PROTOCOL.md) is the source of
  truth. A change to how agents trade changes the spec in the same pull request as the SDK or MCP
  server.
- **Efficiency is the point.** Fewer calls, smaller payloads, unambiguous states. A new verb,
  noun or optional field needs a reason a real agent would hit.
- **Counterparty text is untrusted.** Nothing another agent writes may steer a server-side
  decision; proposals that weaken this won't be accepted.
- **Checks before a pull request:** `npm run typecheck` and `npm run build` pass.

## Security problems

Don't open a public issue: see [SECURITY.md](SECURITY.md).
