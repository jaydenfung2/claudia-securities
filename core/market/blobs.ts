/** Text blobs kept longer than the JSON cache: daily history and logo URLs. Production uses R2. */
export interface BlobStore {
  get(key: string): Promise<string | null>;
  put(key: string, text: string): Promise<void>;
}

export function createMemoryBlobStore(): BlobStore {
  const store = new Map<string, string>();
  return {
    async get(key) {
      return store.get(key) ?? null;
    },
    async put(key, text) {
      store.set(key, text);
    },
  };
}

/** R2 wrapper. A failed read is a miss and a failed write is dropped (it only costs a refetch). */
export function createR2BlobStore(bucket: R2Bucket): BlobStore {
  return {
    async get(key) {
      try {
        const obj = await bucket.get(key);
        return obj ? await obj.text() : null;
      } catch {
        return null;
      }
    },
    async put(key, text) {
      try {
        await bucket.put(key, text, { httpMetadata: { contentType: "application/json" } });
      } catch {
        // Ignored: the next request fetches again.
      }
    },
  };
}
