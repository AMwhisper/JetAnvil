# Visualization IPC v1

[简体中文](README.zh-CN.md) · [Test vectors](vectors.json)

This English document defines the internal wire format for a future Python or C++ publisher and its local visualization child. The reference implementation is for conformance testing. This change installs no SDK, opens no network port and makes no changes to project manifests.

## Transport and lifetime

The application creates two connected Unix stream socket pairs, `control` and `preview`. Start one child per application instance. Pass only its endpoints across exec. Close unused ends immediately and set close-on-exec. After fork, workers must close inherited endpoints without shutdown and disable inherited publishers. Keep the child in the application's process group and redirect standard streams away from Runner pipes. The child must also monitor the original parent (e.g. a pidfd opened before spawning, or checking the original parent PID). Terminate on parent death even if a forked worker retained a descriptor. Session IDs detect stale or mixed streams. They do not authenticate Web clients.

Start one monotonic clock before sending hello. Assign a fresh 128-bit random session per run. Both channels use it. The publisher sends hello once per channel. The child collects both hellos before returning one ready per channel. The publisher waits for both replies before sending data. The child may announce demand on control after returning both replies. The publisher must finish reading both replies before processing further control input. Use one absolute 5 s handshake deadline including partial reads. Disable visualization on failure and let the application continue.

## Record

Concatenate a four-byte unsigned big-endian header length (1–16384), that many UTF-8 bytes containing one flat JSON object, then exactly `payload_length` raw bytes. Check length before reading the header. Validate fields, channel, session and declared size before reading the payload. Read exactly the requested length across short reads. Never assume a socket read equals one message.

After parsing a JSON object, check `v` before the message type and its field set. A missing or unsupported version reports `version` even if the type or fields are also new.

Reject BOM, invalid UTF-8, unpaired surrogates, duplicate keys, nested containers, unknown fields, missing fields and non-finite numbers. Field order and insignificant whitespace do not matter. Unsigned fields use JSON integer tokens from 0 to 9007199254740991 inclusive, excluding booleans, decimals and exponents. Treat integer -0 as zero and round decimal underflow to binary64 including signed zero. Only `value` can be a signed integer (same magnitude limit), finite binary64 decimal or null. Use null for a missing measurement.

Each record requires `v` (integer 1), `session` (32 lowercase hex digits), `type` and `payload_length` (unsigned, zero except for frames). These are the exact additional fields.

| Type | Sender | Socket | Fields |
| --- | --- | --- | --- |
| hello | publisher | both | role equal to socket name |
| ready | child | both | role equal to socket name |
| demand | child | control | stream, enabled (boolean) |
| sample | publisher | control | stream, seq, t_us, label, unit, value |
| frame | publisher | preview | stream, seq, t_us, label |
| close | either | control | reason, one of done, stopped, error |

- `stream` matches ASCII `[a-z][a-z0-9_-]{0,63}`. Up to 64 distinct streams per session, including demand. A stream ID has one kind, label and unit per run. Labels are 1–128 UTF-8 bytes, units 0–32. Neither may contain ASCII control characters or DEL. Compare exactly without Unicode normalization.
- `seq` and `t_us` are unsigned. Assign seq from zero per stream before dropping queued items. Received sequences must strictly increase, with gaps including an initial gap allowed. Timestamp submissions in microseconds since the common start. Time cannot decrease within a stream. There is no cross-channel delivery order.
- Frame payloads are JPEG bytes, 2–4194304 bytes inclusive, beginning FF D8. This layer checks only size and marker. Decoders must separately guard dimensions and malformed images. Pass the same reserved preview stream IDs to both endpoints at launch (default `video`, empty for metrics only). They count towards the stream limit, must be unique, and cannot be used by samples. Only these IDs accept demand and frames. A stream starts with demand off. Skip encoding while nobody watches. Demand is a hint, so accept in-flight frames after demand changes.
- Business threads must never wait for socket writes. Use a bounded queue with priority for control and the latest unsent preview per stream. Count drops. Replace only before sending the first byte. Finish partial writes or abort both channels. C++ publishers must suppress SIGPIPE on send.

## Shutdown and conformance

Either peer can close after handshake. On close or control boundary EOF, shut down and close both sockets and discard residual previews. If preview boundary EOF arrives first, retire only preview. Stop sending and immediately drain control to close or EOF using one absolute one-second deadline, so queued samples and the close reason survive. Then terminate both sockets even on timeout. Boundary EOF does not establish successful application completion. EOF inside a record is truncation. On timeout, wrong direction, malformed or unsupported input, session failure or I/O error, abort both sockets without resynchronization or replay. Short applications must not wait indefinitely for the child. HTTP, parameter writes, storage and public API design are outside v1 of this contract.

[Vectors](vectors.json) use concatenated hex octets. Compare decoded semantics or the named error for each vector, not re-encoded bytes. Each record vector starts a fresh decoder without session state. Transcript tests additionally enforce direction, handshake, stream consistency and lifetime. Large boundary cases are generated in the [tests](../../../tests/integration/test_visualization_wire.py).

## Optional independent preview mode

Both peers must explicitly opt in at launch with one reserved stream, `video`. This overrides shared-failure rules only after both handshakes. Use independent state and a dedicated worker for preview. Retire only preview on preview EOF, timeout, I/O or protocol error. Never resume a partial record. Control remains authoritative for lifetime and termination. In this mode the reverse direction of control carries only idempotent demand changes. On reverse write failure stop writing that direction. On reverse decode failure retire preview. Both cases preserve forward samples and close. All other failures follow the default rules.

## Optional parameter side channel

The [internal Python implementation](../../../python/visualization/jetanvil_viz/_controls.py) uses an additional Linux AF_UNIX SOCK_SEQPACKET socketpair. No paths or shared keys are used for local IPC. Both peers receive the session ID and the same 1–16 named parameter declarations during initialization. The initial value defines the type. Booleans have no bounds. Numeric values require inclusive limits. Integer parameters require safe integer values and limits. Names follow the stream ID syntax.

Each message is one UTF-8 JSON object up to 8192 bytes without ancillary data. Reject duplicate or extra keys, truncation and invalid values. A change contains only `v` (1), `session`, `seq` (consecutive from 1), `name`, `value`, `revision` (per parameter from zero) and `deadline` (device monotonic microseconds, up to 30 seconds ahead). A reply contains only `v`, `session`, `seq`, `name`, `revision` and `status`. Use the same SDK build for the application and dashboard.

Each poll processes at most one change. Python dispatches on the creating thread. The [C++ SDK](../../../cpp/visualization/README.md#confirm-display-settings-from-the-application) keeps the same state in the application process and dispatches on the calling thread, rejecting concurrent and recursive polls. All four outcomes advance that parameter's `revision` by one, even if the value stayed the same. This prevents late requests from passing a rejection or expiry.

- `applied` means the handler returned True and applied the new value.
- `rejected` means the handler returned False and promises no change.
- `expired` means the application polled at or after the start deadline and skipped the handler. An admitted handler can finish later.
- `failed` means the handler raised an exception or did not return a boolean. The application reports the cause on stderr. Only that parameter becomes unknown (null) until successfully set again.

The broker rejects a stale revision before sending (`stale`). A revision mismatch at the application therefore indicates loss of synchronization. A disconnected channel, malformed or mismatched reply stops parameter control. Samples and previews continue. A handler already running at disconnect may finish. The SDK never replays a request.

The page creates a 32-character lowercase hex `operation` for matching each edit. HTTP can return `waiting` within about a second while one background reader waits for the reply. Snapshot field `parameters.pending` holds the single pending name, operation, sequence and elapsed seconds. Each item's `last` holds only the most recent completed name, operation, sequence and status. Transferring control leaves an admitted change intact. Only the application can confirm expiry.

## Optional dashboard invitations

In an ordinary Run the controller can request `process.dashboard` over the owning SSH process connection. It supplies the process session ID, port and verified listener PID. The Runner checks the live process tree and the unique loopback listener's inode before and after the exchange. Other services, unknown capabilities or unavailable identities receive no invitation. The extension only requests one for an explicit open of the verified HTTP root in the integrated or external browser on local desktop VS Code.

Parameter-enabled dashboards listen on Linux abstract AF_UNIX SOCK_SEQPACKET addresses. A zero byte precedes ASCII `jetanvil-viz-v1-<listener PID>-<port>` for C++ (one process can serve multiple dashboards) or `jetanvil-viz-v1-<listener PID>` for a Python child. The Runner tries the port-specific address first and falls back to the child address only on connection refusal or a missing endpoint. Both sides check the UID and PID with SO_PEERCRED. A managed dashboard requires the launching Runner as an ancestor. The local desktop command checks the TCP owner but trusts other processes under its own account. Each direction uses one UTF-8 JSON object of at most 512 bytes. The request has integer `pid` and `port`, optionally `cancel` with an existing ticket. A grant contains the visualization `session` (32 lowercase hex digits) and `ticket` (64 lowercase hex digits). A cancellation or refusal yields no grant. Only one invitation per dashboard can be outstanding. Issuing one leaves the writer unchanged.

The initial fragment is `#ja-v1-<session>-<ticket>`. A ticket is single-use and valid for 30 seconds. The page removes it and posts the grant to `/api/redeem` only after matching the dashboard session. A successful claim returns a fresh 64-digit lowercase hex token and invalidates the previous token. A claim or release advances a public `grant` counter in the parameter snapshot. A page with an older grant must stop editing. Ignore stale snapshots with a smaller number. Refresh and reconnect require `/api/verify` with the session and token before editing. Control ends on release, takeover or session shutdown. An edit admitted before takeover may still complete. Release explicitly via `/api/release`. A late cancellation cannot revoke an already redeemed ticket or a newer invitation. The browser or desktop opener may retain the short-lived fragment. Never transmit the persistent write key through this route.
