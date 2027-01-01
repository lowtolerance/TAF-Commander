# TAF-Commander

Two-pane file manager for Node 24 or 26. Uses the bundled MIT-licensed TAF runtime.
From 40×10 through 79 columns the active pane fills the screen and the target
path stays above the list. Tab swaps sides. At 80 columns both panes appear.
Resizing preserves both selections and marks. Below 40×10 commands pause.

```sh
git clone https://github.com/lowtolerance/TAF-Commander.git
cd TAF-Commander
npm ci
npm start
```

Pass two starting directories after --, for example `npm start -- . ..`.
Each pane can show a local directory, a local ZIP, or an FTP server.
Transfers go from the active pane to the opposite pane. Click a row to
select, double-click to open, click the first two columns to mark, or use
the wheel to navigate. Click a footer command if your terminal intercepts F keys.

| Key | Operation |
| --- | --- |
| Tab, Left, Right | Change pane |
| Arrows, Home, End, PgUp, PgDn | Navigate |
| Space | Mark or unmark |
| S, V | Cycle name, size (largest first) or extension, reverse the current order |
| Enter, Backspace | Open or go up |
| /, Esc, R | Filter, clear or refresh |
| F1 | Help |
| F2 | Rename highlighted item |
| F3 | Preview text or hex, H toggles modes |
| F4 | Pack marked local files and folders into a ZIP in the other pane |
| F5 | Copy marked items or current item, including folders |
| F6 | Copy one file then remove its source after confirmation |
| F7 | New directory |
| F8 | Permanently delete one file or empty directory after typing YES |
| F9 | Connect or disconnect the active FTP pane |
| F10, Q | Quit |

Open a ZIP with Enter and extract selected entries with F5. ZIPs are read-only.
Each pane sorts independently, keeping folders above files. In a compact
window the footer offers Help, View, Copy, Swap and Quit. All function keys
remain available. Hex previews fit the byte count to the terminal width.
Encrypted archives, symbolic links, unsafe paths, over 10,000 entries or
512 MiB uncompressed are unsupported. Previews are limited to 64 KiB.
Larger FTP files must be copied locally first.

## FTP

Press F9, supply a host and port, choose explicit FTPS (default), then enter
the username and masked password. Credentials are not saved. Select N only
for plain FTP on a trusted network such as an isolated retro console LAN.
Plain FTP transmits passwords and files without encryption. Passive transfers
require a local or ZIP pane opposite the server. Uploads use temporary names
and require SIZE and rename support. SFTP is a different protocol and is not included.

## Scope

Runs with the local user's filesystem access. Do not expose this directly to
BBS callers. Links are skipped in local listings. Some special filenames are
unsupported and non-ASCII names display with substitutions. Existing destinations
are checked before writes. Avoid concurrent writers, particularly for FTP moves.
Batch copies can leave completed items in place if another item fails.
There is no recycle bin. Only use disposable test files while evaluating moves.

Run npm test for local tests. The CI matrix also installs pyftpdlib 2.2.0 and
sets TEST_FTP=1 to run real loopback transfers in an isolated temporary folder.


## TAF 1.6 client support

Use `npm start -- --detect` at an interactive terminal to negotiate capabilities once.
Startup stays passive by default. Choose `--ansi` instead for keyboard-only CP437
or add `--keyboard-only` to disable pointer input. Add `--client-report` for a
redacted JSON report on stderr after exit. Use a literal `--` before filenames
matching options. Audio, file access and network permissions remain independent.
The vendored runtime source is pinned in `vendor/TAF-REVISION`. Embedded hosts
own their connection and should supply the scoped TAF app view directly.

With `--detect`, a client that supports RBI, such as Relay's experimental build, draws the app from
instructions. Add `--no-rbi` to stay in text, for example to copy from a Relay build without `VIEW1`.
Every other terminal gets the same output as before.

Pass `--bytes-per-second=2400` for adaptive drawing based on an estimated
link speed. File transfers keep their own limits. Use `--reduced-motion`
to set the caller's motion preference. Both work with passive `--ansi`
and with opt-in `--detect`.
