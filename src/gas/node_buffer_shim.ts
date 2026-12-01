// Shim for `node:buffer` / `buffer` inside Code.gs
const Buf = (globalThis as any).Buffer;
export const Buffer = Buf;
export default { Buffer: Buf };
