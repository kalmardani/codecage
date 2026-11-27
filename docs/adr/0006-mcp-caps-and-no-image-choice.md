# ADR 0006. The MCP tool lets an agent lower limits, never raise them or pick an image

## Status
Accepted, 2026-11-27

## Context
An agent calling `run_code` is driven by a model that may have read hostile text. Whatever the
tool accepts, an attacker who controls that text can ask for.

## Decision
`run_code` has a closed schema: language, code, stdin, files, env and six limit fields. There is
no image, mount, network, user or capability field. The operator sets ceilings with
`codecage mcp --max-*` or `CODECAGE_MCP_MAX_*`; a requested limit above a ceiling is rejected with
the field and the maximum named, not silently lowered. Defaults are the built in ones, lowered to
the ceiling, with a 16 KiB output cap per stream to protect the agent's context window. A second
tool, `describe_sandbox`, reports languages, defaults and ceilings.

## Consequences
+ The worst an agent can ask for is the operator's ceiling on a pinned image with no network.
- Agents cannot use custom images through MCP. The CLI and the library can.

## Confirmation
`test/mcp.test.js`.
