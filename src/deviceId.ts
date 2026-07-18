const DEVICE_ID_KEY = "spaced-repetition-fsrs-device-id";

export interface LocalStorageHost {
  loadLocalStorage(key: string): unknown | null;
  saveLocalStorage(key: string, data: unknown | null): void;
}

export function loadOrCreateDeviceId(
  host: LocalStorageHost,
  makeId: () => string
): string {
  const existing = host.loadLocalStorage(DEVICE_ID_KEY);
  if (typeof existing === "string" && isValidDeviceId(existing)) {
    return existing;
  }

  const id = makeId();
  if (!isValidDeviceId(id)) throw new Error(`Invalid generated device id ${id}`);
  host.saveLocalStorage(DEVICE_ID_KEY, id);
  return id;
}

export function makeDeviceId(randomBytes: () => Uint8Array = defaultRandomBytes): string {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
  let body = "";
  for (const byte of randomBytes()) {
    body += alphabet[byte % alphabet.length];
  }
  return `dev-${body}`;
}

function isValidDeviceId(id: string): boolean {
  return /^dev-[a-z0-9]{8,}$/.test(id);
}

function defaultRandomBytes(): Uint8Array {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return bytes;
}
