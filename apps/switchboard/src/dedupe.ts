export class FingerprintDedupe {
  private readonly seen = new Set<string>();

  isNew(fingerprint: string): boolean {
    return !this.seen.has(fingerprint);
  }

  markSeen(fingerprint: string): void {
    this.seen.add(fingerprint);
  }

  clear(fingerprint: string): void {
    this.seen.delete(fingerprint);
  }
}
