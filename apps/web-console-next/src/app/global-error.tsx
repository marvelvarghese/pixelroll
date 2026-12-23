"use client";

import * as React from "react";

/**
 * Last-resort boundary for errors in the root layout itself. It replaces the
 * whole document, so it can't rely on the app's CSS/providers — inline styles
 * only. This is the safety net that prevents a bare "Application error".
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  React.useEffect(() => {
    console.error("Global error boundary:", error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          background: "#ffffff",
          color: "#04292d",
          fontFamily: "system-ui, sans-serif",
          padding: "1rem",
        }}
      >
        <div style={{ maxWidth: 420, textAlign: "center" }}>
          <h1 style={{ fontSize: 26, fontWeight: 600, margin: "0 0 8px" }}>Something went wrong</h1>
          <p style={{ fontSize: 16, color: "#43606a", margin: "0 0 16px" }}>
            This page stopped working. Your photos are not affected.
          </p>
          <div style={{ display: "flex", gap: 8, justifyContent: "center" }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                height: 44,
                padding: "0 16px",
                borderRadius: 999,
                border: "1px solid #75898c",
                background: "transparent",
                color: "#04292d",
                fontSize: 16,
                cursor: "pointer",
              }}
            >
              Try again
            </button>
            <a
              href="/"
              style={{
                height: 44,
                display: "inline-flex",
                alignItems: "center",
                padding: "0 16px",
                borderRadius: 999,
                background: "#00565f",
                color: "#fff",
                fontSize: 16,
                textDecoration: "none",
              }}
            >
              Go to the start
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
