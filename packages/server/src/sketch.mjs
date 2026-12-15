// Counts different users in little space, and lets counts of several days or pages be joined
// without counting anyone twice (HyperLogLog). Exact up to 512 users; about 1.6% off above that.
import { createHash, randomBytes } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

const EXACT = 512, BITS = 12, SIZE = 1 << BITS, REST = 2 ** (48 - BITS);

/** A user as a 48-bit number. */
export const userHash = (anon) => createHash('sha1').update(anon).digest().readUIntBE(0, 6);
/** Looks like a user but belongs to nobody. */
export const randomHash = () => randomBytes(6).readUIntBE(0, 6);

export class Sketch {
  users = new Set();
  most = null; // once there are many: the longest run of zeros seen per group

  static from(bytes) {
    const s = new Sketch();
    if (!bytes) return s;
    if (bytes[0] === 0) for (let i = 1; i < bytes.length; i += 6) s.users.add(bytes.readUIntBE(i, 6));
    else [s.users, s.most] = [null, new Uint8Array(inflateRawSync(bytes.subarray(1)))];
    return s;
  }
  /** True if this changed anything, so it has to be saved. */
  add(hash) {
    if (this.users) {
      if (this.users.has(hash)) return false;
      this.users.add(hash);
      if (this.users.size > EXACT) this.#spread();
      return true;
    }
    const group = Math.floor(hash / REST), rest = hash % REST, run = rest ? 48 - BITS - Math.floor(Math.log2(rest)) : 48 - BITS + 1;
    if (this.most[group] >= run) return false;
    this.most[group] = run;
    return true;
  }
  /** Puts another number in place of a user. Once there are many, single users are no longer in here. */
  swap(hash, other) {
    if (!this.users?.delete(hash)) return false;
    this.users.add(other);
    return true;
  }
  #spread() {
    const all = this.users;
    [this.users, this.most] = [null, new Uint8Array(SIZE)];
    for (const h of all) this.add(h);
  }
  join(other) {
    if (other.users) for (const h of other.users) this.add(h);
    else {
      if (this.users) this.#spread();
      for (let i = 0; i < SIZE; i++) if (other.most[i] > this.most[i]) this.most[i] = other.most[i];
    }
    return this;
  }
  get exact() { return this.users !== null }
  get size() {
    if (this.users) return this.users.size;
    let sum = 0, empty = 0;
    for (const r of this.most) { sum += 2 ** -r; if (!r) empty++ }
    const guess = ((0.7213 / (1 + 1.079 / SIZE)) * SIZE * SIZE) / sum;
    return Math.round(guess <= 2.5 * SIZE && empty ? SIZE * Math.log(SIZE / empty) : guess);
  }
  bytes() {
    if (!this.users) return Buffer.concat([Buffer.from([1]), deflateRawSync(this.most)]);
    const b = Buffer.alloc(1 + 6 * this.users.size);
    let at = 1;
    for (const h of this.users) at = b.writeUIntBE(h, at, 6);
    return b;
  }
}
