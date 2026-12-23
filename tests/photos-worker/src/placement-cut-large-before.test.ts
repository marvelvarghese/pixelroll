import { TransferQueue } from "@storage-hub-worker/transfer-queue";
import { restoreGlobals } from "./hub-world";
import { busyLarge, busyLargeDone, everyCut } from "./placement-cuts";

const [realWarn, usual] = [console.warn, TransferQueue.largeFrom];
beforeEach(() => {
  console.warn = () => undefined;
  TransferQueue.largeFrom = 0;
});
afterEach(() => {
  console.warn = realWarn;
  TransferQueue.largeFrom = usual;
  restoreGlobals();
});

// Every third step: each takes a large copy's whole time, and the small ones are cut at every step.
it("copies too large for one alarm never leave a photo without a good copy, and leave nothing behind (cut before each step)", async () => {
  expect(await everyCut(busyLarge, "before", 1, 3, busyLargeDone)).toBeGreaterThan(100);
}, 240_000);
