// What stands in for a thumbnail that will never exist: a video too large to
// take a frame from, a RAW with no preview in it. 250×250 WebP, ours.

const VIDEO = "UklGRi4CAABXRUJQVlA4ICICAADwHACdASr6APoAPrVarE8nJSSiI3JoaOAWiWlu8p8d/mq1fZxHfQOzvMjVA+ARNxwEgJASAkBICQEgJASAkBICQEgJASAkBICQEgJASAkBICQEgI/97AKH/K9ZC9XCWY1I6l78A7Mtolz9Q30z7J0xpiASbLEou4INUs3Jq44AnyQjKTIb/5cw0JmbYvgZhn6Grcwkyb6qbfCOxbyebqQRkIWHF67zeKed7qNDeCXdyz1k7F3wxifDTNotN0Yx2xawYm4ou0dyvuCNSilGQMZAnxKYwxhjDGGMMYYwxhjDGGMMYYwxhjDGGMMYYwxhi6AA/v4YjJ93xMCM2oEAAAAAvlKMtrW2LJJ/yAn5IBhzh9GJEEeHAFBvF9FHwDE+Eh9xJjJpJ7PKqCprlEHz2ISNMapBELBrFLFfCh9kNH2mi/czkWYQILF2Ex+sAN3ItcL7lRteptDloMjudJU0DQkeig3QWnt6SelLR0PKaS2RVjTNbxiQ2BKCDfw1m0ytF6atIypC3cUvHm0YwfkEXv4FqEd0vm83YqV0I75GZkEKc1OhZ8mJunP/tzSaWwYtUIEsFnrxtGTjLEkOAQfZ1GDRZm0FqVUjrXBqAA1U+ge1mmr82wiCwyGK4qWx8B6doC+qvdxJQHrI12MxWIj42f0l1n5Hod9o0uJvUGRL2VmpJJc06QcwXTyBW42U7hBXSasOuOVyLNkmRzQwIgAAAAAAAAA=";
const PHOTO = "UklGRqgCAABXRUJQVlA4IJwCAADQIQCdASr6APoAPrVaqU4nJSQiJxN4MOAWiWlu4XPxCOxgfSaxhJIyPlUThMWhV1gz2VyL5A4GuM0oYUXyBwNcZpQwovkDga4zShhRfGWhQgbxaJCVqRKk0uN0dpQu2dop5cKDnabDVQZ6iB2dZ1nKI2lcduqkfjUoMsS612cMIfzbnDPbUMYr5ABk00uu+3YYiGKSeKUIMM4/xmAGulnuty+QckAERW6SY5eAaO70qXpiZXGWS7s+BSk9mjcKoAw8HIU/q611ftMbFGDLPwRguA4f7z3JjrRcY7Yh30CXtSW9tTzIz2VUtdIgQoxtrHP20fMe8oYUZxasYDW6YDga4zShhRfIHA1xmlDCi+QOBrjNKGFF6wAA/v5RfMPohyExQVaC8oUII03CW1lXUS2zc/IOGQQ0nzcGKg+M9RWT5MGlSpf4fHVogSy5HiVSgyWUwoZmv1TYaZBpyW+Du6AO/KMlJZj0+Ly0GK1tQvk7TzL9RacsIXJIwvBg+QNmtjyQRN70BwDH/0gc34l3uO6p1+LgufITg4AoZIVNx2tN8j9A+2ukrMfMAYK+vANGtsynLYrxrN39OU3roedUNzXH00Ej3ZG7ZEMyRdkALhTsBWBL8peAQZ40lTSDET81jDb7nv+kooXmP1iBGvyuONAJWZS8AgzxjpZhOdNmAcGEgt1H6D7sY2+WVf+4vhE6K0INhGCAQgco2Z5jlEzgQUTcl5RcyyUzQ8grIPU3eoovbSBrigyBahk7HjGlSyoXfm4mVz79JUx74r6CP1uCegGAJxW0ie2jB//sTvP+VldbNE3NpkRqdgpbHbBOq5G5rgqHFJl4cVqCvUzF+NEjszyf7kqH+o8e+Kf8UOyvtDtm0ZGeHAEAOuIAAAAAAA==";

/** An icon as a response a thumbnail's reader can show; clients that draw their own look at the header. */
export function iconResponse(kind: "video" | "photo"): Response {
  const body = Uint8Array.from(atob(kind === "video" ? VIDEO : PHOTO), (c) => c.charCodeAt(0));
  // Kept briefly: running the file again can replace it with a real one.
  return new Response(body, { headers: { "content-type": "image/webp", "cache-control": "private, max-age=300", "x-pixelroll-thumbnail": "icon" } });
}
