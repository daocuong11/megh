/** Hashing is misconfigured, or a value can't be hashed. */
export class HashingError extends Error {
  constructor(message: string) {
    super(`[Megh Hash] ${message}`);
    this.name = "HashingError";
  }
}
