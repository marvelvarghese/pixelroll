// Modules the API specs import for their types, or for the browser tests.
export const defineConfig = (c) => c;
export const devices = new Proxy({}, { get: () => ({}) });
export const config = () => ({});
export const exiftool = { read: async () => { throw new Error("exiftool is not part of this run"); }, end: async () => {} };
export default { config, exiftool };
