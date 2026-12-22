import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";

describe("Immich id mapping", () => {
  it("presents a PixelRoll id as a UUID and maps it back", () => {
    const id = "ast_01JFQ8Y0Z2K5N7R9T1V3X5Z7B9";
    const uuid = toImmichId(id);
    expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(fromImmichId(uuid, "ast")).toBe(id);
  });

  it("round-trips the extremes of the ULID range", () => {
    for (const ulid of ["00000000000000000000000000", "7ZZZZZZZZZZZZZZZZZZZZZZZZZ"]) {
      expect(fromImmichId(toImmichId(`alb_${ulid}`), "alb")).toBe(`alb_${ulid}`);
    }
    expect(toImmichId("alb_7ZZZZZZZZZZZZZZZZZZZZZZZZZ")).toBe("ffffffff-ffff-ffff-ffff-ffffffffffff");
  });

  it("round-trips any UUID the app sends", () => {
    const uuid = "3f2a9c1e-7b44-4d0a-9e61-0c5b8d2f7a13";
    expect(toImmichId(fromImmichId(uuid, "ast")!)).toBe(uuid);
    expect(fromImmichId(uuid.toUpperCase(), "ast")).toBe(fromImmichId(uuid, "ast"));
  });

  it("refuses what is not an id", () => {
    expect(() => toImmichId("ast_not-a-ulid")).toThrow();
    expect(() => toImmichId("01JFQ8Y0Z2K5N7R9T1V3X5Z7B9")).toThrow();
    expect(() => toImmichId("ast_81JFQ8Y0Z2K5N7R9T1V3X5Z7B9")).toThrow();
    expect(fromImmichId("not-a-uuid", "ast")).toBeNull();
    expect(fromImmichId("3f2a9c1e-7b44-4d0a-9e61-0c5b8d2f7a13", "AST")).toBeNull();
  });
});
