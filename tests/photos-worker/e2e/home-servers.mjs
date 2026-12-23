// Real servers of a home network, started for agent.mjs where they are
// installed: Samba and OpenSSH, each with one empty folder.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

const me = userInfo().username;
export const PASSWORD = "conformance-secret";
const freePort = () => new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const answers = async (port) => {
  for (let i = 0; i < 100; i++) {
    if (await new Promise((r) => { const c = connect(port, "127.0.0.1", () => (c.destroy(), r(true))); c.on("error", () => r(false)); })) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`nothing answers at ${port}`);
};
const place = () => { const d = mkdtempSync(join(tmpdir(), "home-")); mkdirSync(join(d, "files")); return { state: d, files: join(d, "files") }; };

/** `add`: the arguments of `folder add NAME`. Null when Samba is not installed. */
export async function samba() {
  if (!existsSync("/usr/sbin/smbd")) return null;
  const { state, files } = place();
  const port = await freePort();
  const conf = join(state, "smb.conf");
  const dirs = ["private dir", "lock directory", "state directory", "cache directory", "pid directory"].map((d) => `${d} = ${state}`).join("\n");
  writeFileSync(conf, `[global]\nserver role = standalone server\nsmb ports = ${port}\ninterfaces = 127.0.0.1\nbind interfaces only = yes\ndisable netbios = yes\npassdb backend = smbpasswd:${state}/smbpasswd\n${dirs}\nncalrpc dir = ${state}/ncalrpc\nlog file = ${state}/log\nload printers = no\nserver min protocol = SMB3\nserver smb encrypt = required\n[nas]\npath = ${files}\nread only = no\n`);
  execFileSync("smbpasswd", ["-c", conf, "-L", "-a", "-s", me], { input: `${PASSWORD}\n${PASSWORD}\n`, stdio: ["pipe", "ignore", "ignore"] });
  // In a group of its own: it ends the whole group when it is stopped, which would be this script too.
  const p = spawn("/usr/sbin/smbd", ["--foreground", "--no-process-group", `--configfile=${conf}`], { stdio: "ignore", detached: true });
  await answers(port);
  return { files, add: [`//127.0.0.1:${port}/nas`, "--user", me], stop: () => p.kill() };
}

export async function openssh() {
  if (!existsSync("/usr/sbin/sshd")) return null;
  const { state, files } = place();
  const port = await freePort();
  for (const k of ["host", "mine"]) execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(state, k)]);
  if (process.getuid() === 0) mkdirSync("/run/sshd", { recursive: true });
  writeFileSync(join(state, "conf"), `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${state}/host\nAuthorizedKeysFile ${state}/mine.pub\nStrictModes no\nPermitRootLogin yes\nPasswordAuthentication no\nPidFile none\nUsePAM no\nSubsystem sftp internal-sftp\n`);
  const p = spawn("/usr/sbin/sshd", ["-D", "-e", "-f", join(state, "conf")], { stdio: "ignore" });
  await answers(port);
  const print = execFileSync("ssh-keygen", ["-lf", join(state, "host.pub")], { encoding: "utf8" }).split(" ")[1];
  return { files, add: [`sftp://${me}@127.0.0.1:${port}${files}`, "--key", join(state, "mine"), "--host-key", print], stop: () => p.kill() };
}
