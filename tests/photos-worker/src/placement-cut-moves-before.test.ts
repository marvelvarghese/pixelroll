import { restoreGlobals } from "./hub-world";
import { drained, draining, rebalanced, rebalancing } from "./placement-cut-moves";
import { everyCut } from "./placement-cuts";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});

it("a drain cut before every other step, from the first, empties the connection and loses nothing", async () => {
  expect(await everyCut(draining, "before", 1, 2, drained)).toBeGreaterThan(40);
}, 300_000);
it("a rebalance cut before each step ends, and loses nothing", async () => {
  expect(await everyCut(rebalancing, "before", 1, 1, rebalanced)).toBeGreaterThan(20);
}, 300_000);
