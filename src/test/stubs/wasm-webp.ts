/** Test stand-in for wasm-webp. The real package is only needed to decode or encode animated WebP. */
export function decodeAnimation(): Promise<never[]> {
  return Promise.resolve([]);
}

export function encodeAnimation(): Promise<Uint8Array> {
  return Promise.resolve(new Uint8Array());
}
