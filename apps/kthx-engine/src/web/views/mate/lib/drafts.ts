export class Drafts {
  private readonly memory = new Map<string, string | null>();

  constructor(private readonly person: string) {}

  private key(name: string): string {
    return `mate.draft.${this.person}.${name}`;
  }

  read(name: string): string | null {
    if (this.memory.has(name)) return this.memory.get(name) ?? null;
    try {
      return sessionStorage.getItem(this.key(name));
    } catch {
      return null;
    }
  }

  write(name: string, value: string | null): void {
    this.memory.set(name, value);
    try {
      if (value === null) sessionStorage.removeItem(this.key(name));
      else sessionStorage.setItem(this.key(name), value);
    } catch {}
  }

  sent(name: string, text: string): void {
    if (this.read(name)?.trim() === text.trim()) this.write(name, null);
  }
}
