import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { bumpLocalVersion } from "../local/store";
import { api } from "./client";
import { useApi } from "./useApi";

it("keeps a server-only agenda request alive while the local book syncs", async () => {
  let finish!: (value: unknown) => void;
  const pending = new Promise<unknown>((resolve) => { finish = resolve; });
  const get = vi.spyOn(api, "get").mockReturnValue(pending);
  const { result, unmount } = renderHook(() => useApi("/api/meet"));
  try {
    act(() => bumpLocalVersion());
    finish({ items: [] });
    await waitFor(() => expect(result.current.data).toEqual({ items: [] }));
    expect(get).toHaveBeenCalledTimes(1);
  } finally {
    unmount();
    get.mockRestore();
  }
});
