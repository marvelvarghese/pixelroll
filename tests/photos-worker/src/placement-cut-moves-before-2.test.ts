import { restoreGlobals } from "./hub-world";
import { drained, draining } from "./placement-cut-moves";
import { everyCut } from "./placement-cuts";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});

it("a drain cut before every other step, from the second, empties the connection and loses nothing", async () => {
  expect(await everyCut(draining, "before", 2, 2, drained)).toBeGreaterThan(40);
}, 300_000);
