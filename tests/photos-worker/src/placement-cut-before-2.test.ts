import { restoreGlobals } from "./hub-world";
import { busy, busyDone, everyCut } from "./placement-cuts";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});

it("filling a backup, repairing and emptying a spare never leave a photo without a good copy (part 2 of 2, cut before each step)", async () => {
  expect(await everyCut(busy, "before", 2, 2, busyDone)).toBeGreaterThan(100);
}, 240_000);
