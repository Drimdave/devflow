# Offline baseline and edit contract

This historical snapshot predates the [current reliability suite](./ai-reliability.md).

Baseline 51ae628, Node 22.14.0. No live model, external service, database or browser involved.
Run the test TypeScript compiler followed by Node's test runner with --experimental-test-coverage on the emitted tests. Only imported compiled modules and tests are counted, not the whole application.

| Local run | Passed | Line | Branch | Function | Elapsed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Baseline | 110 | 92.53% | 87.31% | 95.20% | 268 ms |
| AI changes | 138 | 93.38% | 88.44% | 96.04% | 374 ms |

Single samples with different test counts. These are not latency benchmarks for users. Existing UI references at baseline are docs/screenshots/editor-run.png and editor-switch.png. No visual comparison performed. Measure end-to-end latency separately with controlled fixtures.

## Reproductions

- With A → B, return only A to the old server merge. B and the original connection return. With proposed A → C → B, the direct A → B also returns. Both reproduced against the original merge in isolation. The 10,000-iteration synthetic insertion loop including fixture construction took about 16 ms locally.
- A response containing arrays with duplicate IDs or a missing endpoint met the old generator's array checks. New offline cases exercise rejection, graph edits, simulated generation, canvas conversion and the execution engine.
- Stage 5 follow-up. The original client's final state updater returns failed when an execution stream ends while running. This releases the Run button but cannot establish that the server failed. In an isolated run of the original persistence block with a throwing save stub, the completion payload still indicated success with no run ID. The local C1/C2 update distinguishes these outcomes. See [run outcomes](./ai-reliability.md#run-outcomes).

## Contract

New workflows use complete nodes and edges. Edits use add_node, remove_node, update_node, replace_node, connect and disconnect. Removing a node removes incident edges. Disconnect a bypass explicitly when inserting a step. Replacements retain the ID and inherit position when omitted. Supplying data to an update replaces that entire config. A batch is staged in memory, then validated. The original canvas is never edited by this function.

Changed steps must use supported providers. Existing custom steps can survive unchanged. Blank Resend recipients are editable placeholders. Structural checks cannot establish intent, runtime output field existence or credential availability. Validate real model accuracy separately. A bad response allows one regeneration from the original input. Provider availability fallback applies only to the initial call. Live use can consume additional tokens. No retries occur in the offline suite against any provider.
