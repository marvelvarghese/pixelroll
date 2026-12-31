import { around, FIT, fitted, flight, gives, loosely, MOST, tapped, within } from "@web-console-next/components/photos/zooming";
import { PAGES, sprung, ZOOM } from "@web-console-next/components/photos/spring";

const stage = { w: 400, h: 800 };
const photo = fitted({ w: 4000, h: 3000 }, stage);

describe("looking closer at one photo", () => {
  test("it fits, whatever its shape", () => {
    expect(photo).toEqual({ w: 400, h: 300 });
    expect(fitted({ w: 300, h: 3000 }, stage)).toEqual({ w: 80, h: 800 });
    expect(fitted(null, stage)).toEqual(stage);
    expect(fitted({ w: 0, h: 3 }, stage)).toEqual(stage);
  });

  test("the point under the fingers stays under them", () => {
    const p = { x: 120, y: -60 };
    const c = around({ k: 1.5, x: 10, y: 5 }, 3, p);
    const on = (a: { k: number; x: number; y: number }) => [(p.x - a.x) / a.k, (p.y - a.y) / a.k];
    expect(on(c)[0]).toBeCloseTo(on({ k: 1.5, x: 10, y: 5 })[0]!);
    expect(on(c)[1]).toBeCloseTo(on({ k: 1.5, x: 10, y: 5 })[1]!);
  });

  test("let go, it comes to rest inside the stage and between fit and the most", () => {
    expect(within({ k: 0.6, x: 50, y: 50 }, photo, stage)).toEqual(FIT);
    expect(within({ k: 40, x: 0, y: 0 }, photo, stage).k).toBe(MOST);
    // At twice its size it has 200 to each side, and still room above and below.
    expect(within({ k: 2, x: 900, y: 90 }, photo, stage)).toEqual({ k: 2, x: 200, y: 0 });
    expect(within({ k: 2, x: -100, y: 0 }, photo, stage)).toEqual({ k: 2, x: -100, y: 0 });
  });

  test("beyond an end it follows less and less, and never runs away", () => {
    expect(loosely({ k: 2, x: 150, y: 0 }, photo, stage).x).toBe(150);
    const far = loosely({ k: 2, x: 500, y: 0 }, photo, stage).x;
    expect(far).toBeGreaterThan(200);
    expect(far).toBeLessThan(350);
    expect(loosely({ k: 60, x: 0, y: 0 }, photo, stage).k).toBeLessThan(14);
    expect([gives(0, 400), Math.sign(gives(-30, 400))]).toEqual([0, -1]);
    expect(gives(1e9, 400)).toBeLessThanOrEqual(400);
  });

  test("a double tap goes until the photo fills the stage, and 2.4 times at the least", () => {
    expect(tapped(photo, stage)).toBeCloseTo(800 / 300);
    expect(tapped({ w: 400, h: 780 }, stage)).toBe(2.4);
    expect(tapped({ w: 400, h: 10 }, stage)).toBe(MOST);
  });

  test("it flies from its square: as large as that, cut to it, and whole at the end", () => {
    const tile = { x: 10, y: 600, size: 130 };
    const there = flight(0, tile, photo, stage);
    expect(there.k * 300).toBeCloseTo(130);
    expect([there.x, there.y]).toEqual([10 + 65 - 200, 600 + 65 - 400]);
    expect((stage.w - 2 * there.cut.x) * there.k).toBeCloseTo(130);
    expect((stage.h - 2 * there.cut.y) * there.k).toBeCloseTo(130);
    expect(flight(1, tile, photo, stage)).toEqual({ x: 0, y: 0, k: 1, cut: { x: 0, y: 0 } });
    // A spring that goes a little too far cuts nothing off.
    expect(flight(1.03, tile, photo, stage).cut).toEqual({ x: 0, y: 0 });
  });

  test("a movement starts as fast as the finger was and comes to rest, however few looks there are at it", () => {
    for (const by of [ZOOM, PAGES])
      for (const dt of [0.008, 0.016, 0.05]) {
        let at = { x: 0, v: 900 };
        const first = sprung(at, 100, by, 0.004);
        expect(first.x).toBeGreaterThan(3);
        for (let t = 0; t < 1.2; t += dt) at = sprung(at, 100, by, dt);
        expect(at.x).toBeCloseTo(100, 0);
      }
  });
});
