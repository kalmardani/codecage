# ADR 0003. A run is stopped through the runtime by container name

## Status
Accepted, 2026-11-27

## Context
`docker run` is only a client. Killing it leaves the container running inside the daemon, with
its cpu, memory and anything it was doing. A timeout that kills the client is no timeout.

## Decision
Every run gets a generated name, `codecage-` plus 16 random hex characters, and the label
`codecage=1`. When the wall clock timeout fires or an output stream passes its cap, codecage runs
`<runtime> kill <name>` and then `<runtime> rm -f <name>`. If the client has not exited three
seconds later it gets SIGKILL. After the client exits, one more `rm -f <name>` runs whenever the
run did not end normally, which removes a container that was still being created when the stop
fired. SIGINT and SIGTERM to codecage stop every active container the same way.

## Consequences
+ No container outlives its timeout, which CI checks after the attack suite.
+ The wall clock includes container start, about one second; the minimum timeout is one second.
- If codecage itself is killed with SIGKILL, its container can remain. `codecage doctor` lists
  leftovers by label.

## Confirmation
`test/execute.test.js` checks the order of calls with a fake runtime. `test/integration.test.js`
shows on docker that killing only the client leaves the container running, and that the timeout
path removes it.
