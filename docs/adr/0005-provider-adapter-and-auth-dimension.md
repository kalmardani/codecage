# ADR 0005. Provider adapter and auth as two dimensions in one module

## Status
Accepted, 2026-11-27

## Context
Only `codecage demo` calls a model. Users connect with an API key, through an OAuth protected
gateway, or with their own subscription of a vendor. Subscriptions may only be used through the
vendor's official CLI. The sibling tools of the same author use the same design.

## Decision
`src/model/provider.js` resolves an adapter (`openai`, `anthropic`, `claude-cli`, `codex-cli`,
`fake`, `none`) and an auth kind (`api-key`, `oauth`, `subscription`, `none`). HTTP adapters take
`api-key` or `oauth`. CLI adapters take only `subscription`, run the official CLI as a
subprocess from a fresh empty temp folder and remove it afterwards. codecage never reads, copies
or forwards the credentials those CLIs store and never calls a vendor API with a consumer
subscription token. The OAuth client has three grants (client credentials, authorization code
with PKCE on a loopback redirect, device authorization) and a 0600 token cache in the per user
config dir.

## Consequences
+ `run`, `attack`, `doctor` and `mcp` never touch the provider layer.
+ The demo sees only `complete({system, user})`.
- The CLI adapters inherit whatever context the vendor CLI adds to each call.

## Confirmation
`test/providers.test.js`, `test/oauth.test.js`, `test/workdir.test.js`.
