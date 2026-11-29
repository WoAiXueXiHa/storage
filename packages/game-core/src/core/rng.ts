// Mulberry32 的游标是一个无符号 32 位整数，每次抽样都显式返回新游标。
export function nextRandom(rngState: number): { value: number; rngState: number } {
  const next = (rngState + 0x6d2b79f5) >>> 0;
  let bits = Math.imul(next ^ (next >>> 15), next | 1);
  bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
  return { value: ((bits ^ (bits >>> 14)) >>> 0) / 0x100000000, rngState: next };
}

export function randomInt(rngState: number, min: number, max: number) {
  const draw = nextRandom(rngState);
  return { value: min + Math.floor(draw.value * (max - min + 1)), rngState: draw.rngState };
}
