# Ultimate Hub for Android · Phase 2: Sandbox connectivity

**Scope:** Extend [v0.1 direct-host access](uh-android-v0.1.md) to sandboxed Ultimates and SSH forwards that use the same lock format. This phase has its own acceptance checks. It does not block v0.1.

## 1. Prove the connection first

Use the actual foldable, an isolated test clone, temporary homes, synthetic projects and a scripted model. Keep the guest off the tailnet. Do not put Host credentials in the guest.

```text
Android → Tailscale → enrolled UH Host → verified local forwarder → Ultimate in a sandbox
```

| Fixture | Required proof |
| --- | --- |
| Ordinary sandbox | Discover the launcher, verify the forwarded destination and open the complete Ultimate page. Restart on another port and reconnect to the same project. |
| Guarded sandbox | Use a test policy equivalent to a real guarded sandbox with the guard enabled. Verify status, page load, live events, submit, question answers, file handling and revocation. A status response alone is not a pass. |
| `bin/remote-ultimate` SSH forward | Verify connection loss and recovery, duplicate handling and disconnect semantics. Confirm the remote Ultimate keeps running when the forward closes. |

For each supported route, change networks during streaming, reconnect and verify the final answer appears once. Test access after revocation, including existing streams. Record versions, route decisions, required guard interfaces and results in `docs/android-connectivity.md` during implementation.

## 2. Discovery and access

- Follow the [sandbox lock and SSH launcher contract](../docs/sandbox.md). Verify the launcher's owner, start time, project and port. Preserve UH's local-versus-sandbox precedence and duplicate-lock rules. Recheck the destination before granting a session. On launcher, forwarder or guest replacement, invalidate the old generation and its grants.
- Keep the [token and connected-peer checks](../docs/cli-contract.md#per-instance-access-token) on the owning Host. A guarded sandbox requires a proven forwarder before a token can be sent. Never use the guest's token file. An SSH lock without a proven forwarder receives no token.
- Apply v0.1 page isolation, device authorization and revocation to every route. Use an approved remote origin or explicit integration with the guard. Never make remote traffic appear to be trusted local browser traffic. A status token does not authorize a web session. Do not disable origin checks, expose a general proxy or send credentials to Android.
- If the guard cannot admit a safe page session, show **Access unavailable** and document the required change for review. Failure to open the guarded fixture blocks **Phase 2**.

## 3. Hub, lifecycle and terminal

- Show a sandbox or tunnel marker beside the host. Include authorized rows in search, groups, favorites, status, questions, notifications, split view and handoff. Keep the project identity stable across port changes. Never restore a draft into a replacement conversation store.
- Prefer a direct origin Host over an SSH connection only when an explicit mapping proves both refer to the same project. Otherwise label the connection separately. Never merge by name or port.
- **Sandbox:** Start only through an approved launcher. Save the verified restart method before Pause. Refuse Pause without a safe restart. Signal only the verified launcher, never a guest PID. Play runs the saved method once. Close stops the launcher. Verify the new generation before reconnecting.
- **SSH forward:** Pause and Close disconnect the tunnel, not the remote Ultimate. Play restores the forward. State this in the confirmation.
- **Terminal:** Require an approved guest terminal entry for a sandbox. Never substitute a Host shell or present a shell in an SSH placeholder folder as a remote terminal. Disable the action when no authorized route exists.

## 4. Phase 2 acceptance

1. Run the v0.1 demonstration with a direct Ultimate on Mac A, a guarded sandbox on Mac B and another direct project on Linux or WSL. Repeat with an ordinary sandbox. Verify that Mac A can sleep without interrupting Mac B.
2. Pause and resume the sandbox, change its port and verify the tab, conversation, group, favorite and pending question still refer to the correct project. Confirm a missing restart method prevents Pause.
3. Reject stale locks, reused PIDs, wrong owners, replaced listeners and unapproved origins. Verify that neither tokens nor page sessions reach a replacement listener. Revoke access during streaming and terminal use.
4. Drop and restore the SSH link, then close it. Verify that the remote work continues and that no duplicate notification or action occurs. Repeat the direct-host release checks to catch regressions.
