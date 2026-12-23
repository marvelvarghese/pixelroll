// The photos of the landing page and of signing in: by Carol M. Highsmith, from
// her archive in the Library of Congress. Each one's record says "No known
// restrictions on publication"; NOTICE lists them. No people are in them.
// Made smaller: `<id>.webp` whole, `<id>-s.webp` a square.

export interface WallPicture {
  id: string;
  alt: string;
  width: number;
  height: number;
}

export const WALL_PICTURES: WallPicture[] = [
  { id: "pier", alt: "A fishing pier over the sea", width: 960, height: 720 },
  { id: "snapdragons", alt: "Red and yellow snapdragons", width: 960, height: 745 },
  { id: "balloon", alt: "A striped hot air balloon", width: 960, height: 640 },
  { id: "fair", alt: "A Ferris wheel at dusk", width: 960, height: 640 },
  { id: "barn", alt: "A wooden barn in the snow", width: 960, height: 767 },
  { id: "garden", alt: "A garden gate among flowers", width: 960, height: 640 },
  { id: "sunset", alt: "Sunset behind a pier", width: 960, height: 438 },
  { id: "lighthouse", alt: "A lighthouse on a rocky shore", width: 960, height: 761 },
  { id: "red-bridge", alt: "A red covered bridge", width: 960, height: 720 },
  { id: "carousel", alt: "A carousel horse", width: 960, height: 640 },
  { id: "headland", alt: "A headland with a lighthouse", width: 960, height: 754 },
  { id: "beach", alt: "A wide empty beach", width: 960, height: 720 },
  { id: "wheel", alt: "A Ferris wheel against a blue sky", width: 960, height: 640 },
  { id: "night-fair", alt: "A lit Ferris wheel at night", width: 960, height: 501 },
  { id: "palms", alt: "Palm trees beside a lighthouse", width: 960, height: 649 },
  { id: "harbour", alt: "Sailing boats in a bay", width: 960, height: 640 },
  { id: "coast", alt: "A steep green coast", width: 960, height: 752 },
  { id: "autumn-bridge", alt: "A covered bridge in autumn", width: 960, height: 640 },
  { id: "pony", alt: "A painted carousel pony", width: 960, height: 873 },
  { id: "old-bridge", alt: "An old covered bridge in spring", width: 960, height: 760 },
  { id: "dusk", alt: "A pier at dusk", width: 960, height: 413 },
  { id: "burner", alt: "Looking up into a balloon", width: 640, height: 960 },
];

export const picture = (id: string): WallPicture => WALL_PICTURES.find((p) => p.id === id)!;
