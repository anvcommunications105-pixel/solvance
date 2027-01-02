/** G.711, the sound format of telephone lines. */

export function encodeAlaw(sample) {
  let s = sample;
  const sign = s >= 0 ? 0x80 : 0;
  if (s < 0) s = -s - 1;
  s = Math.min(32767, s) >> 3;
  let out;
  if (s < 32) out = s >> 1;
  else {
    const exponent = 31 - Math.clz32(s) - 4;
    out = (exponent << 4) | ((s >> exponent) & 0x0f);
  }
  return (out | sign) ^ 0x55;
}
export function decodeAlaw(byte) {
  const v = byte ^ 0x55;
  const exponent = (v >> 4) & 7;
  const mantissa = v & 0x0f;
  const s = exponent === 0 ? (mantissa << 4) + 8 : ((mantissa << 4) + 0x108) << (exponent - 1);
  return v & 0x80 ? s : -s;
}
export function encodeMulaw(sample) {
  const sign = sample < 0 ? 0x80 : 0;
  const s = Math.min(32635, Math.abs(sample)) + 0x84;
  const exponent = 31 - Math.clz32(s) - 7;
  return ~(sign | (exponent << 4) | ((s >> (exponent + 3)) & 0x0f)) & 0xff;
}
export function decodeMulaw(byte) {
  const v = ~byte & 0xff;
  const s = (((v & 0x0f) << 3) + 0x84) << ((v & 0x70) >> 4);
  return v & 0x80 ? 0x84 - s : s - 0x84;
}

/** By RTP payload type. */
export const CODECS = {
  8: { name: 'PCMA', encode: encodeAlaw, decode: decodeAlaw, silence: 0xd5 },
  0: { name: 'PCMU', encode: encodeMulaw, decode: decodeMulaw, silence: 0xff },
};
