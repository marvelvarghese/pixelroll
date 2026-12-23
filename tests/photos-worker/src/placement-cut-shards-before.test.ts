import { restoreGlobals } from "./hub-world";
import { cutting, emptying, joining, sharded, whole } from "./placement-cut-shards";
import { everyCut } from "./placement-cuts";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});

describe("cut before each step", () => {
  it("a photo becomes shards", async () => void expect(await everyCut(cutting, "before", 1, 1, sharded)).toBeGreaterThan(80), 180_000);
  it("a shard moves off a connection that is being emptied", async () => void expect(await everyCut(emptying, "before", 1, 1, sharded)).toBeGreaterThan(30), 180_000);
  it("shards become a photo again", async () => void expect(await everyCut(joining, "before", 1, 1, whole)).toBeGreaterThan(30), 180_000);
});
