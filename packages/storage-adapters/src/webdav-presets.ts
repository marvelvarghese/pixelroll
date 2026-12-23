import { PIECES_MAX_BYTES } from "./pieces.js";
import type { S3PresetVariable } from "./s3-presets.js";

// WebDAV servers people connect: how each one builds its address. `{username}`
// is the sign-in name typed into the form.

export interface WebDavPreset {
  id: string;
  label: string;
  endpoint: string | null;
  variables: S3PresetVariable[];
  notes: string;
  /** The largest file it takes from PixelRoll, where that is low enough to matter. */
  maxFileBytes?: number;
}

const host = (placeholder: string): S3PresetVariable => ({ key: "host", label: "Server", placeholder });

export const WEBDAV_PRESETS: WebDavPreset[] = [
  {
    id: "nextcloud",
    label: "Nextcloud",
    endpoint: "https://{host}/remote.php/dav/files/{username}",
    variables: [host("cloud.example.com")],
    notes: "Use an app password from Settings → Security, not your own. If you sign in with an email address, the user name is the one shown in the WebDAV address under Files settings.",
  },
  {
    id: "owncloud",
    label: "ownCloud",
    endpoint: "https://{host}/remote.php/dav/files/{username}",
    variables: [host("cloud.example.com")],
    notes: "Use an app password from Settings → Security, not your own.",
  },
  {
    id: "synology",
    label: "Synology NAS",
    endpoint: "https://{host}/{share}",
    variables: [host("nas.example.com:5006"), { key: "share", label: "Shared folder", placeholder: "photos" }],
    notes: "Install the WebDAV Server package and turn on HTTPS (port 5006 unless you changed it). The NAS needs a valid certificate and must be reachable from the internet.",
    maxFileBytes: PIECES_MAX_BYTES,
  },
  {
    id: "koofr",
    label: "Koofr",
    endpoint: "https://app.koofr.net/dav/Koofr",
    variables: [],
    notes: "The user name is your email address. Create an application password in Koofr's preferences.",
    maxFileBytes: PIECES_MAX_BYTES,
  },
  {
    id: "other",
    label: "Other WebDAV server",
    endpoint: null,
    variables: [],
    notes: "The address of a folder you can write to, over https and with a valid certificate.",
    maxFileBytes: PIECES_MAX_BYTES,
  },
];
