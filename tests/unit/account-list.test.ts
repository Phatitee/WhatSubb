import { describe, expect, it } from "vitest";
import { AccountList } from "../../lib/account-list";

type Item = { id: string; name: string };

function setup() {
  const pending: ((items: Item[]) => void)[] = [];
  let account: string | null = "a";
  const list = new AccountList<Item>({
    list: () => new Promise((resolve) => pending.push(resolve)),
    account: () => account,
    onChange: () => {},
  });
  return { list, pending, signInAs: (id: string | null) => { account = id; } };
}

const civic = { id: "1", name: "Civic" };
const jazz = { id: "2", name: "Jazz" };

describe("Shared account lists (plan 15: late responses)", () => {
  it("a list requested before an item was added does not drop the new item", async () => {
    const { list, pending } = setup();
    const first = list.load();
    list.store(jazz);
    pending[0]([civic]);
    await Promise.resolve();
    await Promise.resolve();
    expect(pending).toHaveLength(2);
    pending[1]([civic, jazz]);
    expect(await first).toEqual([civic, jazz]);
    expect(list.current()).toEqual([civic, jazz]);
  });

  it("still asks for the full list after an item was added before any answer", async () => {
    const { list, pending } = setup();
    list.store(jazz);
    const all = list.load();
    expect(pending).toHaveLength(1);
    pending[0]([civic, jazz]);
    expect(await all).toEqual([civic, jazz]);
  });

  it("a response for the previous account is never shown to the next one", async () => {
    const { list, pending, signInAs } = setup();
    const first = list.load();
    signInAs("b");
    const second = list.load();
    pending[0]([civic]);
    await first;
    expect(list.current()).toBeNull();
    pending[1]([jazz]);
    expect(await second).toEqual([jazz]);
    expect(list.current()).toEqual([jazz]);
  });

  it("shares one request between views and keeps the copy until asked to refresh", async () => {
    const { list, pending } = setup();
    const both = [list.load(), list.load()];
    pending[0]([civic]);
    expect(await Promise.all(both)).toEqual([[civic], [civic]]);
    expect(await list.load()).toEqual([civic]);
    expect(pending).toHaveLength(1);
  });
});
