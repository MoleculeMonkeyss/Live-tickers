import crypto from 'node:crypto';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(s) {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) return null; n = n * 58n + BigInt(i); }
  let hex = n.toString(16); if (hex.length % 2) hex = `0${hex}`;
  const zeros = /^1*/.exec(s)[0].length;
  return Buffer.concat([Buffer.alloc(zeros), n ? Buffer.from(hex, 'hex') : Buffer.alloc(0)]);
}
function base58check(s) {
  const b = base58(s);
  if (!b || b.length !== 25) return null;
  const h = (x) => crypto.createHash('sha256').update(x).digest();
  return h(h(b.subarray(0, 21))).subarray(0, 4).equals(b.subarray(21)) ? b : null;
}

// Networks whose address format can be checked. "Other" is allowed but only lightly checked.
export const NETWORKS = {
  Bitcoin: (a) => /^bc1[02-9ac-hj-np-z]{11,71}$/.test(a) || [0, 5].includes(base58check(a)?.[0]),
  Ethereum: (a) => /^0x[0-9a-fA-F]{40}$/.test(a),
  'BNB Smart Chain': (a) => /^0x[0-9a-fA-F]{40}$/.test(a),
  Polygon: (a) => /^0x[0-9a-fA-F]{40}$/.test(a),
  Tron: (a) => a.startsWith('T') && base58check(a)?.[0] === 0x41,
  Solana: (a) => base58(a)?.length === 32,
  Other: (a) => /^[A-Za-z0-9:_.-]{20,120}$/.test(a),
};

// Returns an error message, or null when the address looks right.
export function checkAddress(network, address) {
  if (/\s/.test(address) && address.split(/\s+/).length >= 6) return 'That looks like a recovery (seed) phrase. Never type it into any website. Enter only your public receiving address.';
  if (/^(0x)?[0-9a-fA-F]{64}$/.test(address) || /^[5KL][1-9A-HJ-NP-Za-km-z]{50,51}$/.test(address) || (base58(address)?.length === 64)) {
    return 'That looks like a private key. Never type it into any website. Enter only your public receiving address.';
  }
  if (!NETWORKS[network]) return 'Please choose a network from the list.';
  return NETWORKS[network](address) ? null : `That doesn’t look like a valid ${network === 'Other' ? '' : `${network} `}address. Please copy it again from your wallet.`;
}
