// The phone's line to this machine, for device.mjs, as a worker. It can be cut in
// the middle of a file, as taking `adb reverse` away cannot: that leaves what is
// open. And it is as slow as a line at home, or 1 GB is there before anything can be cut.
import { createServer, connect } from "node:net";
import { parentPort, workerData } from "node:worker_threads";

const line = { up: true, sockets: new Set(), sent: 0, since: Date.now() };
const wire = ([from, to]) => new Promise((ok) => createServer((phone) => {
  if (!line.up) return phone.destroy();
  const here = connect(to, "127.0.0.1");
  for (const s of [phone, here]) { line.sockets.add(s); s.on("error", () => {}); s.on("close", () => { line.sockets.delete(s); phone.destroy(); here.destroy(); }); }
  here.pipe(phone);
  phone.on("data", (d) => {
    const now = Date.now();
    if (now - line.since > 1000) Object.assign(line, { sent: 0, since: now });
    line.sent += d.length;
    const ahead = line.sent / (workerData.mbPerSecond * 1048.576) - (now - line.since);
    if (!here.write(d) || ahead > 0) { phone.pause(); setTimeout(() => phone.resume(), Math.max(5, ahead)); }
  });
}).listen(from, "127.0.0.1", ok));

parentPort.on("message", (what) => {
  line.up = what === "up";
  if (!line.up) for (const s of line.sockets) s.destroy();
});
await Promise.all(workerData.ports.map(wire));
parentPort.postMessage("ready");
