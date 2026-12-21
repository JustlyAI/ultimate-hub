Lets UH Host open this project's page on your paired phone, through the Host's own HTTPS origin on your tailnet.

UH Host checks the phone's device, its tailnet node and its page cookie on every request, then forwards the request
to this Ultimate with a secret header. This extension reads that secret and the Host's origin from `uh-host.json` in
the project's Ultimate home, and admits only requests that carry the secret, for that origin. It checks the file twice
a second: when the file changes it replaces the rule, and when the file is gone it removes it.

`uh-host install` puts this folder in `~/.ultimate/extensions/uh-host/`. To turn it off, add `"uh-host"` to
`extensions.disable` in `~/.ultimate/settings.json`, or remove the folder.
