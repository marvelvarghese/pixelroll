// The upstream suite waits for events over Immich's websocket. The gateway has
// none (the app works without it), so the local server answers when the asset
// pipeline has nothing left to do, and tells what it did.
export function io(_url, options) {
  const handlers = {};
  let timer = null;
  const socket = {
    connected: false,
    on(event, fn) {
      (handlers[event] ??= []).push(fn);
      return socket;
    },
    connect() {
      if (timer) return socket;
      const say = (event, data) => (handlers[event] ?? []).forEach((fn) => fn(data));
      let since = null;
      const poll = async () => {
        const res = await fetch(`${process.env.IMMICH_E2E_URL}/__test/events?since=${since ?? "now"}`, { headers: options.extraHeaders }).catch(() => null);
        if (!res?.ok) return;
        const { events, cursor } = await res.json();
        since = cursor;
        for (const e of events) say(e.event, e.data);
        if (!socket.connected) {
          socket.connected = true;
          say("connect");
        }
      };
      void poll();
      timer = setInterval(() => void poll(), 50);
      timer.unref?.();
      return socket;
    },
    disconnect() {
      clearInterval(timer);
      timer = null;
      socket.connected = false;
      return socket;
    },
  };
  return socket;
}
