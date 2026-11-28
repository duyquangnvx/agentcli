import {
  type CredentialItem,
  type CredentialStore,
  CredentialStoreUnavailable,
} from "../../src/auth/credential-store.ts";

const keyOf = ({ service, account }: CredentialItem): string => `${service}\n${account}`;

/** An OS credential store held in memory, which a test can make unreachable and whose operations it can count. */
export function memoryCredentials() {
  const items = new Map<string, string>();
  const operations: string[] = [];
  let unreachable: string | undefined;
  const reach = (operation: string): void => {
    operations.push(operation);
    if (unreachable !== undefined) throw new CredentialStoreUnavailable(unreachable);
  };
  const store: CredentialStore = {
    name: "the test's credential store",
    read: async (item) => {
      reach("read");
      return items.get(keyOf(item)) ?? null;
    },
    write: async (item, secret) => {
      reach("write");
      items.set(keyOf(item), secret);
    },
    remove: async (item) => {
      reach("remove");
      return items.delete(keyOf(item));
    },
  };
  return {
    store,
    operations,
    secretOf: (item: CredentialItem): string | undefined => items.get(keyOf(item)),
    put: (item: CredentialItem, secret: string) => items.set(keyOf(item), secret),
    drop: (item: CredentialItem) => items.delete(keyOf(item)),
    size: () => items.size,
    becomeUnreachable: (reason: string) => {
      unreachable = reason;
    },
  };
}
