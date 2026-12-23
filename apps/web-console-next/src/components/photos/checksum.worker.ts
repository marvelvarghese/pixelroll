import { checksumOf, fileSource } from "@saas/upload-client";

// Reads a large file for its checksum away from the page, which stays smooth.

const page = self as unknown as { onmessage: (e: MessageEvent<File>) => void; postMessage: (m: { bytes: number } | { sum: string } | { failed: true }) => void };
page.onmessage = (e) => {
  checksumOf(fileSource(e.data), { onBytes: (bytes) => page.postMessage({ bytes }) }).then(
    (sum) => page.postMessage({ sum }),
    () => page.postMessage({ failed: true }),
  );
};
