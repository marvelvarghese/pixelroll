import type { WebDavPreset } from "./webdav-presets.js";

// Where Azure's blob service is for an account. `{account}` is typed into the form.
export const AZURE_PRESETS: WebDavPreset[] = [
  { id: "global", label: "Azure", endpoint: "https://{account}.blob.core.windows.net", variables: [], notes: "In the portal, open the container and choose Shared access tokens. Allow read, add, create, write, delete and list." },
  { id: "us-gov", label: "Azure Government (US)", endpoint: "https://{account}.blob.core.usgovcloudapi.net", variables: [], notes: "In the portal, open the container and choose Shared access tokens." },
  { id: "china", label: "Azure operated by 21Vianet (China)", endpoint: "https://{account}.blob.core.chinacloudapi.cn", variables: [], notes: "In the portal, open the container and choose Shared access tokens." },
  { id: "other", label: "Another address", endpoint: null, variables: [], notes: "For a custom domain or a server that speaks the Blob service's protocol." },
];
