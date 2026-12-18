import { describe, expect, it } from "vitest";

import { commandProgress } from "./commandProgress";

describe("commandProgress", () => {
  it("reads the latest rsync carriage-return update", () => {
    expect(
      commandProgress(
        "\r  32,768B 0% 0B/s 0:00:00\r 1,081,344B 12% 1,048,576B/s 0:00:06",
        "rsync --info=progress2",
      ),
    ).toEqual({ percent: 12, detail: "1,081,344 B · 1,048,576B/s · 0:00:06 remaining" });
  });

  it("reads curl's meter with or without remaining time", () => {
    expect(
      commandProgress(
        "49 3.00M 49 1.49M 0 0 1.49M 0 00:02 00:01 00:01 1.49M",
        "curl -o input",
      ),
    ).toMatchObject({ percent: 49, detail: expect.stringContaining("00:01 remaining") });
    expect(
      commandProgress(
        "100 3.00M 100 3.00M 0 0 1.00M 0 00:02 00:02          1.19M",
        "curl -o input",
      ),
    ).toEqual({ percent: 100, detail: "3.00M/3.00M transferred · 1.00M/s" });
  });

  it("supports agent reports and falls back to the latest output", () => {
    expect(commandProgress("starting\nPROGRESS 42/100 files", "backup")).toEqual({
      percent: 42,
      detail: "42/100 · files",
    });
    expect(commandProgress("starting\nindexing files", "backup")).toEqual({
      latest: "indexing files",
    });
  });

  it("keeps unbounded dd progress indeterminate", () => {
    expect(
      commandProgress("1048576 bytes (1.0 MB) copied, 1 s, 1.0 MB/s", "dd status=progress"),
    ).toEqual({ detail: "1048576 B · 1.0 MB/s" });
  });
});
