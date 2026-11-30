# A suggested name and group

The process that starts an Ultimate can suggest a name and a group for its tab, so that a project arrives named. Hub takes the suggestion once, when the tab first appears. After that, a rename or a move by the user always wins, and Hub never changes the tab again.

## The label file

Write `<home>.hub.json` beside the project's home, not in it:

- For a local Ultimate, `<home>` is the folder in `~/.ultimate/projects/` that holds its `ultimate.lock`, so the file is `~/.ultimate/projects/<home>.hub.json`.
- For an Ultimate in a sandbox, `<home>` is the name of its lock, so `<name>.hub.json` sits beside `<name>.sandbox.lock` (see [sandbox.md](sandbox.md)).

The file is outside the home because a sandbox can write its own home. Keep it out of every sandbox mount, as you do for the token, so that a guest cannot name its own tab. Write a temporary file in the same folder, then rename it.

```json
{ "name": "100001-0001 · Maite", "group": "Maite" }
```

| Field | Value |
| --- | --- |
| `name` | Optional. The tab's name, up to 60 characters, with no control characters. |
| `group` | Optional. The name of the group the tab joins. Hub uses the user's group with that name, in any case, or makes it at the end of the list. |

A file that is not of this form suggests nothing, and Hub logs why in `hub.log`, never its text. Hub ignores other fields.

`uh list` gives the suggested `name` and `group` too (`docs/cli-contract.md`), so a script sees the same label as the tab. The label is only for display: `uh` still finds an Ultimate by its root.
