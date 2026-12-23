// The upstream suite empties Immich's Postgres between files. Here that is a
// request to the local server for a new, empty workspace, or for one kind of
// thing in it to be emptied.
const at = `${process.env.IMMICH_E2E_URL}/__test/sql`;
class Client {
  on() {}
  async connect() {}
  async end() {}
  async query(sql, params = []) {
    const res = await fetch(at, { method: "POST", body: JSON.stringify({ sql, params }) });
    if (!res.ok) throw new Error(`the local server does not know this SQL: ${sql} (${res.status})`);
    return { rows: [] };
  }
}
export default { Client };
