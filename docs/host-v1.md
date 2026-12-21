# UH Host protocol v1

The contract between a UH Host (`src/host/`) and its clients (the Android app in `android/`, later the Mac app). The JSON examples in [test/fixtures/host-v1](../test/fixtures/host-v1) are part of this contract. Both clients test against them.

[Android connectivity](android-connectivity.md) explains why the Host exists and what it trusts.

## Origins

A Host serves HTTPS only on the machine's Tailscale addresses, with the certificate from `tailscale cert`.

| Origin | Use |
| --- | --- |
| `https://<dns>:<controlPort>` | The control API below. Default port 4780. |
| `https://<dns>:<pagePort>` | One for each allowed project, from 4781 up. The Host keeps the port of a project when it can. A port is an address, never an identity. |

`<dns>` is the machine's MagicDNS name, such as `mac-a.tail1234.ts.net`.

## Identity

| Field | Type | Rule |
| --- | --- | --- |
| `hostId` | string | 26 characters of Crockford base32 (`0-9` and `A-Z` without `I`, `L`, `O`, `U`). Random. Made once when the Host is first set up. |
| `projectId` | string | 26 characters of Crockford base32 (`0-9` and `A-Z` without `I`, `L`, `O`, `U`). Random. Made once for each canonical project root on that Host. `(hostId, projectId)` names a tab. |
| `generation` | string or null | Opaque. Changes when the Ultimate process is replaced (new PID or new start time), and tells neither. A client only compares it for equality. Null when the project is not running. |
| `deviceId` | string | 26 characters of Crockford base32 (`0-9` and `A-Z` without `I`, `L`, `O`, `U`). Made by the Host when the owner approves a device. |
| `conversationId` | integer | Ultimate's conversation ID in that project. |
| `questionId` | integer | Ultimate's board message ID (`message.id`) of an open question. |

The Host never sends a path, a port of Ultimate, a PID, a token, or a command to a client.

## Errors

Every error response has this body:

```json
{ "error": { "code": "stale", "message": "The project restarted." } }
```

| `code` | HTTP | Meaning |
| --- | --- | --- |
| `invalid` | 400 | The request has a wrong shape. |
| `unauthenticated` | 401 | No session, or the session expired. Get a new session. |
| `denied` | 403 | The device is not approved, is revoked, lacks the capability, or calls from a different tailnet node. |
| `not_found` | 404 | No such project, pairing, or alert for this device. |
| `stale` | 409 | The `generation` or `revision` in the request is not current. Read the snapshot again. |
| `conflict` | 409 | Another operation on the same project is in progress. |
| `expired` | 410 | The pairing code or challenge expired or was used. |
| `unsupported` | 501 | This Host does not offer the operation. |
| `unreachable` | 502 | The project's Ultimate did not answer. This is not an agent failure. |
| `uncertain` | 504 | The Host cannot say whether the operation happened. Check before you try again. |

## Pairing

The owner runs `uh-host pair` on the machine. It shows a pairing string, as a QR code and as text:

```text
uhpair:1:mac-a.tail1234.ts.net:4780:<hostId>:<code>
```

`<code>` is 10 characters of Crockford base32 (`0-9` and `A-Z` without `I`, `L`, `O`, `U`). It is good for one use and five minutes. An unknown, used, or expired code answers `expired`.

1. `POST /v1/pair` with [pair-request.json](../test/fixtures/host-v1/pair-request.json). The Host uses the code, reads the caller's tailnet node and user with `tailscale whois`, and answers 202 with [pair-accepted.json](../test/fixtures/host-v1/pair-accepted.json). The client checks that `hostId` is the one in the pairing string.
2. `uh-host pair` shows the device name, tailnet node and user. The owner approves or denies it there.
3. The client polls `GET /v1/pair/<pairingId>` about every two seconds. The answer is [pair-pending.json](../test/fixtures/host-v1/pair-pending.json), then [pair-approved.json](../test/fixtures/host-v1/pair-approved.json) or `{ "state": "denied" }`. A pairing that waits more than five minutes expires.

Both public keys are EC P-256 in SPKI DER, base64. The `sessionKey` must need user authentication on the device. The `alertsKey` does not, so that live alerts can run while the phone is locked.

## Sessions

1. `POST /v1/auth/challenge` with `{ "deviceId": "..." }`. Answer: `{ "nonce": "<base64 32 bytes>", "expiresAt": <ms> }`. A nonce is good for one use and 60 seconds.
2. `POST /v1/auth/session` with [session-request.json](../test/fixtures/host-v1/session-request.json). `purpose` is `session` or `alerts`. The signature is ECDSA with SHA-256, in DER, base64, over the UTF-8 bytes of:

   ```text
   uh-host-v1
   <purpose>
   <hostId>
   <deviceId>
   <nonce>
   ```

   A `session` signature must use the session key, and an `alerts` signature the alerts key. Answer: [session.json](../test/fixtures/host-v1/session.json).

Send the token as `Authorization: Bearer <token>`. A `session` token lasts 15 minutes and opens every operation below except `/v1/alerts`. An `alerts` token lasts 12 hours and opens only `GET /v1/alerts`. A token of the other purpose answers `unauthenticated`. A signature by the wrong key answers `denied`, and a used or expired nonce answers `expired`. After revocation, a token answers `unauthenticated` and a new challenge answers `denied`.

On every request the Host checks that the token is live, that the device is approved and not revoked, and that `tailscale whois` names the same tailnet node as at pairing. A failed whois fails closed. On revocation, the Host closes the device's open streams and page connections at once. It checks the tailnet identity of open streams again every three seconds.

## Inventory

`GET /v1/snapshot` answers [snapshot.json](../test/fixtures/host-v1/snapshot.json). It has only the projects the device may see.

| Field | Meaning |
| --- | --- |
| `revision` | Goes up by one on each change. It starts again from 1 when the Host restarts, with a new `boot`. |
| `boot` | Random. Changes on each Host start. |
| `fresh` | False when the last process scan failed. The list is then the last good one. |
| `projects[].runtime` | `running` or `stopped`. |
| `projects[].status` | Null when the project is not running or Ultimate did not answer. |
| `status.observedAt` | When the Host last read this status. A client treats a status older than 60 seconds as unknown. |
| `status.lastFailureAt` | When the Host first saw the newest failure in this generation. Null if none. |
| `status.lastFinishedAt` | When the Host saw `busy` drop to 0 in this generation. Null if never. |
| `projects[].questions` | Open questions: `questionId`, `conversationId`, `at`. Never the text. |
| `projects[].page` | True when the device may open this project's page. |

`GET /v1/events` is a server-sent event stream. Each `snapshot` event holds a full snapshot. The Host sends one on connect, one on each change, and one at least every 20 seconds, so that `status.observedAt` stays current. It sends a `: heartbeat` comment every 15 seconds. A client replaces its copy of the Host's inventory with each snapshot. A client that sees a new `boot` drops what it knew about generations.

`GET /v1/questions` answers [questions.json](../test/fixtures/host-v1/questions.json). It lists the open questions of every running project the device may see. `available` is false for a running project whose questions the Host could not read.

### Status kind

The client derives each row's kind. `seenAt` is when this client last showed the project in a pane.

1. No status, or `observedAt` older than 60 seconds: `unknown`.
2. `questions > 0`: `needs-you`.
3. `lastFailureAt > seenAt`: `failed`.
4. `busy > 0`: `working`.
5. `lastFinishedAt > seenAt`: `done`.
6. Otherwise `idle`.

The sections show in this order: Needs You, Failed, Working, Done, Idle, Unknown. [status-kind.json](../test/fixtures/host-v1/status-kind.json) has the cases both clients must pass.

## Pages

`POST /v1/projects/<projectId>/session` with [page-request.json](../test/fixtures/host-v1/page-request.json). `target` is one of:

- `{ "kind": "project" }`
- `{ "kind": "conversation", "conversationId": 12 }`
- `{ "kind": "question", "conversationId": 12, "questionId": 340 }`

The Host checks the generation and the device's `page` capability for the project. It answers [page-session.json](../test/fixtures/host-v1/page-session.json). The client stores `cookie` in that project's own WebView profile, for `origin`, then loads `origin + path`. The Host makes the path. It never takes a URL.

The cookie is bound to the device, the project, and the generation. The Host's page proxy checks it, the device, and the tailnet node on every request. It strips the `Cookie`, `Forwarded`, `X-Forwarded-*`, and `Tailscale-*` headers before it forwards the request to Ultimate, keeps `Host`, and closes the connections that it carries when any of these checks stops passing.

A project page that the Host cannot serve answers 403 with a plain **Access unavailable** page.

## Alerts

`GET /v1/alerts` with an `alerts` token is a server-sent event stream of [alert.json](../test/fixtures/host-v1/alert.json) events: `event: alert` when a question opens or a failure occurs, and `event: resolved`, with the same data, when it closes. On connect the Host sends an `alert` for each open one. The `id` is opaque and the same for the same question on every connection, so a client can drop duplicates. An alert has no project, name, or text.

`GET /v1/alerts/<id>` with a `session` token answers [alert-target.json](../test/fixtures/host-v1/alert-target.json), or `not_found` when the alert is resolved.

## Not offered in v1 of the Host

These answer `unsupported` until they are built: `GET`/`PUT /v1/preferences`, `GET`/`PUT /v1/projects/<id>/handoff`, `POST /v1/projects/<id>/actions`, `GET /v1/operations/<id>`, `GET /v1/launch-profiles`, and `POST /v1/projects/<id>/terminal`.
