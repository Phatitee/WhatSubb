// One shared copy of a small per-account list (vehicles, spaces), so the bill form, the Bills
// page and the Schedule labels agree without each loading on its own.

export type AccountListOptions<T> = {
  list: () => Promise<T[]>;
  account: () => string | null;
  onChange: () => void;
};

export class AccountList<T extends { id: string }> {
  private items: T[] | null = null;
  /** False while the copy holds only items added here, before the first full answer. */
  private complete = false;
  private owner: string | null = null;
  private inflight: Promise<T[] | null> | null = null;
  /** Counts local changes, so a list requested before one cannot overwrite it. */
  private changes = 0;

  constructor(private readonly options: AccountListOptions<T>) {}

  private checkOwner() {
    const account = this.options.account();
    if (this.owner === account) return;
    // Never show one account's list to another account in the same tab.
    this.owner = account;
    this.items = null;
    this.complete = false;
    this.inflight = null;
  }

  current(): T[] | null {
    this.checkOwner();
    return this.items;
  }

  /** Null while the account is unknown: nothing is asked for, and nothing is kept. */
  load(force = false): Promise<T[] | null> {
    this.checkOwner();
    if (this.owner === null) return Promise.resolve(null);
    if (!force && this.items && this.complete) return Promise.resolve(this.items);
    if (this.inflight) return this.inflight;
    const owner = this.owner;
    const request = this.fetchLatest(owner).finally(() => {
      if (this.inflight === request) this.inflight = null;
    });
    this.inflight = request;
    return request;
  }

  private async fetchLatest(owner: string): Promise<T[] | null> {
    for (let attempt = 0; ; attempt++) {
      const changes = this.changes;
      let list: T[];
      try {
        list = await this.options.list();
      } catch (error) {
        this.checkOwner();
        if (this.owner !== owner) return this.items;
        throw error;
      }
      this.checkOwner();
      if (this.owner !== owner) return this.items;
      if (this.changes === changes || attempt > 0) {
        this.items = list;
        this.complete = true;
        return list;
      }
      // Something was added or edited while this list was on its way. Ask once more.
    }
  }

  store(item: T) {
    this.checkOwner();
    this.changes++;
    const list = this.items ?? [];
    this.items = list.some((i) => i.id === item.id)
      ? list.map((i) => (i.id === item.id ? item : i))
      : [...list, item];
    this.options.onChange();
  }

  forget(id: string) {
    this.checkOwner();
    this.changes++;
    this.items = (this.items ?? []).filter((i) => i.id !== id);
    this.options.onChange();
  }
}
