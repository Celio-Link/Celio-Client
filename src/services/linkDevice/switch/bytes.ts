export const le16 = (b: ArrayLike<number>, at: number): number => b[at] | (b[at + 1] << 8);

export const put16 = (b: Uint8Array, at: number, v: number): void => {
  b[at] = v & 0xff;
  b[at + 1] = (v >> 8) & 0xff;
};
