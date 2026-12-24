# agent: third-party code

Compiled into the program:

| Module | Licence | For |
|---|---|---|
| Go standard library | BSD-3-Clause | everything |
| github.com/coder/websocket | ISC | the channel |
| github.com/hirochachacha/go-smb2 (with github.com/geoffgarside/ber) | BSD-2-Clause, BSD-3-Clause | SMB shares |
| github.com/pkg/sftp (with github.com/kr/fs) | BSD-2-Clause, BSD-3-Clause | SFTP |
| golang.org/x/crypto | BSD-3-Clause | SSH |
| golang.org/x/term, golang.org/x/sys | BSD-3-Clause | typing a password unseen; free disk space; limits on ffmpeg |

Their licence texts are in `third-party.txt`, which is part of the program (`pixelroll-agent licenses`). After a module changes: `node tooling/attribution/notices.mjs --write agent`.
