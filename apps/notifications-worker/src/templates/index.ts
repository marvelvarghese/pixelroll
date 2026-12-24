/**
 * Static email templates for the notifications worker.
 *
 * Spec 14 allows V1 templates to be static files as long as template
 * versions remain traceable — these renderers are the V1 "static files"
 * form, keyed by the same `templateKey` strings the calling workers pass
 * to POST /v1/notifications.
 *
 * Every substitution is HTML-escaped before it reaches the html body, so a
 * hostile value in `templateData` (or a recipient-controlled field such as
 * an email hint) can never inject markup. Renderers only read the fields
 * they need; unknown extra fields are ignored, and unknown template keys
 * return null so the provider can fail the send with a bounded reason
 * instead of delivering an empty message.
 */

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export type TemplateData = Record<string, string | number | boolean | null>;

export interface TemplateRenderOptions {
  /**
   * Product display name used in subjects/footers (e.g. "PixelRoll").
   * Falls back to neutral copy when not configured so a misconfigured
   * deployment still produces a sensible email.
   */
  brandName?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Stringify a templateData value; null/undefined render as "". */
function str(data: TemplateData, key: string): string {
  const v = data[key];
  if (v === null || v === undefined) return "";
  return String(v);
}

/**
 * Render an ISO timestamp as a human-readable UTC string. Falls back to the
 * raw value when it does not parse — a slightly ugly email beats a failed
 * send.
 */
function formatTimestamp(raw: string): string {
  if (!raw) return "";
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? raw : d.toUTCString();
}

/**
 * Shared shell so all transactional emails look consistent. Body fragments
 * passed in MUST already be escaped.
 */
function htmlShell(title: string, bodyHtml: string, footerLine: string): string {
  return [
    '<!DOCTYPE html><html><body style="margin:0;padding:0;background-color:#f4f4f7;">',
    '<div style="max-width:560px;margin:0 auto;padding:32px 24px;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif;color:#1a1a2e;">',
    '<div style="background:#ffffff;border-radius:8px;padding:32px;">',
    `<h1 style="margin:0 0 16px;font-size:20px;">${title}</h1>`,
    bodyHtml,
    "</div>",
    `<p style="margin:16px 0 0;font-size:12px;color:#6b6b80;text-align:center;">${footerLine}</p>`,
    "</div></body></html>",
  ].join("");
}

type TemplateRenderer = (data: TemplateData, opts: TemplateRenderOptions) => RenderedEmail;

const renderMagicLink: TemplateRenderer = (data, opts) => {
  const code = str(data, "code");
  const expires = formatTimestamp(str(data, "expiresAt"));
  const brand = opts.brandName ?? "";
  const subject = brand ? `Your ${brand} login code` : "Your login code";
  const expiryLineText = expires ? `This code expires at ${expires}.` : "This code expires shortly.";

  const text = [
    "Use this code to finish signing in:",
    "",
    code,
    "",
    expiryLineText,
    "If you did not request this code, you can safely ignore this email.",
  ].join("\n");

  const html = htmlShell(
    "Finish signing in",
    [
      '<p style="margin:0 0 16px;font-size:14px;">Use this code to finish signing in:</p>',
      `<p style="margin:0 0 16px;font-size:28px;font-weight:700;letter-spacing:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(code)}</p>`,
      `<p style="margin:0 0 8px;font-size:13px;color:#6b6b80;">${escapeHtml(expiryLineText)}</p>`,
      '<p style="margin:0;font-size:13px;color:#6b6b80;">If you did not request this code, you can safely ignore this email.</p>',
    ].join(""),
    escapeHtml(brand ? `Sent by ${brand}` : "This is an automated security email."),
  );

  return { subject, html, text };
};

const renderInvitationCreated: TemplateRenderer = (data, opts) => {
  const role = str(data, "role");
  const expires = formatTimestamp(str(data, "expiresAt"));
  const brand = opts.brandName ?? "";
  const subject = brand
    ? `You have been invited to an organization on ${brand}`
    : "You have been invited to an organization";
  const roleLineText = role
    ? `You have been invited to join an organization as ${role}.`
    : "You have been invited to join an organization.";
  const expiryLineText = expires ? `The invitation expires at ${expires}.` : "";

  const text = [
    roleLineText,
    expiryLineText,
    "Sign in with this email address to view and accept the invitation.",
    "If you were not expecting this invitation, you can safely ignore this email.",
  ]
    .filter((line) => line.length > 0)
    .join("\n\n");

  const html = htmlShell(
    "You have been invited",
    [
      `<p style="margin:0 0 16px;font-size:14px;">${escapeHtml(roleLineText)}</p>`,
      expiryLineText
        ? `<p style="margin:0 0 16px;font-size:13px;color:#6b6b80;">${escapeHtml(expiryLineText)}</p>`
        : "",
      '<p style="margin:0 0 8px;font-size:14px;">Sign in with this email address to view and accept the invitation.</p>',
      '<p style="margin:0;font-size:13px;color:#6b6b80;">If you were not expecting this invitation, you can safely ignore this email.</p>',
    ].join(""),
    escapeHtml(brand ? `Sent by ${brand}` : "This is an automated email."),
  );

  return { subject, html, text };
};

const renderInvitationAccepted: TemplateRenderer = (data, opts) => {
  const role = str(data, "role");
  const brand = opts.brandName ?? "";
  const subject = brand ? `You have joined an organization on ${brand}` : "You have joined an organization";
  const bodyLineText = role
    ? `Your invitation was accepted and you are now a member with the ${role} role.`
    : "Your invitation was accepted and you are now a member of the organization.";

  const text = [
    bodyLineText,
    "If this was not you, contact your organization administrator.",
  ].join("\n\n");

  const html = htmlShell(
    "Welcome aboard",
    [
      `<p style="margin:0 0 16px;font-size:14px;">${escapeHtml(bodyLineText)}</p>`,
      '<p style="margin:0;font-size:13px;color:#6b6b80;">If this was not you, contact your organization administrator.</p>',
    ].join(""),
    escapeHtml(brand ? `Sent by ${brand}` : "This is an automated email."),
  );

  return { subject, html, text };
};

const renderStorageReconnect: TemplateRenderer = (data, opts) => {
  const label = str(data, "label") || "A storage connection";
  const since = formatTimestamp(str(data, "trippedAt"));
  const brand = opts.brandName ?? "";
  // A label is typed by a person; a line break in one must not reach the subject.
  const subject = `Reconnect ${label.replace(/[\r\n]+/g, " ").slice(0, 80)}${brand ? ` to ${brand}` : ""}`;
  const what = `${label} stopped accepting its sign-in${since ? ` at ${since}` : ""}, so no new copies are stored there.`;
  const rest = "Photos with another copy still open from it.";
  const how = "To fix it, open Storage in your workspace and reconnect it.";
  const text = [what, rest, how].join("\n\n");
  const html = htmlShell(
    "Reconnect your storage",
    [what, rest, how].map((line) => `<p style="margin:0 0 16px;font-size:14px;">${escapeHtml(line)}</p>`).join(""),
    escapeHtml(brand ? `Sent by ${brand}` : "This is an automated email."),
  );
  return { subject, html, text };
};

const renderCopiesDamaged: TemplateRenderer = (data, opts) => {
  const count = (key: string) => (typeof data[key] === "number" ? (data[key] as number) : 0);
  const label = str(data, "label") || "a storage connection";
  const [copies, lost] = [count("copies"), count("lost")];
  const brand = opts.brandName ?? "";
  const n = `${copies} ${copies === 1 ? "copy" : "copies"}`;
  const subject = `${n} of your photos on ${label.replace(/[\r\n]+/g, " ").slice(0, 80)} ${copies === 1 ? "is" : "are"} missing or damaged`;
  const lines = [
    `A check of ${label} found ${n} of your photos missing or damaged there.`,
    lost < copies ? "They are being put back from your other copies. You need not do anything." : "",
    lost > 0 ? `For ${lost} ${lost === 1 ? "photo" : "photos"} no good copy is left. If you still have ${lost === 1 ? "it" : "them"} somewhere, or can restore the files on ${label}, do that before you change anything else there.` : "",
    "Open Storage in your workspace to see which photos these are.",
  ].filter((l) => l.length > 0);
  const html = htmlShell(
    lost > 0 ? "Some photos may be lost" : "Copies are being repaired",
    lines.map((line) => `<p style="margin:0 0 16px;font-size:14px;">${escapeHtml(line)}</p>`).join(""),
    escapeHtml(brand ? `Sent by ${brand}` : "This is an automated email."),
  );
  return { subject, html, text: lines.join("\n\n") };
};

const renderDeletionCode: TemplateRenderer = (data, opts) => {
  const code = str(data, "code");
  const expires = formatTimestamp(str(data, "expiresAt"));
  const brand = opts.brandName ?? "";
  const subject = brand ? `Your code to delete your ${brand} account` : "Your code to delete your account";
  const lines = ["Use this code to delete your account:", expires ? `It expires at ${expires}.` : "It expires shortly.", "Was this not you? Then somebody is signed in to your account. Do not pass the code on, and end the devices you do not know under Account, Security."];
  const html = htmlShell(
    "Delete your account",
    [
      `<p style="margin:0 0 16px;font-size:14px;">${escapeHtml(lines[0]!)}</p>`,
      `<p style="margin:0 0 16px;font-size:28px;font-weight:700;letter-spacing:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(code)}</p>`,
      ...lines.slice(1).map((l) => `<p style="margin:0 0 8px;font-size:13px;color:#6b6b80;">${escapeHtml(l)}</p>`),
    ].join(""),
    escapeHtml(brand ? `Sent by ${brand}` : "This is an automated security email."),
  );
  return { subject, html, text: [lines[0], "", code, "", ...lines.slice(1)].join("\n") };
};

const renderAccountDeleted: TemplateRenderer = (data, opts) => {
  const brand = opts.brandName ?? "";
  const left = typeof data.filesLeft === "number" ? data.filesLeft : 0;
  const subject = brand ? `Your ${brand} account is deleted` : "Your account is deleted";
  const lines = [
    "Your account and what was in it are deleted. This is the last mail about it.",
    data.files === "delete"
      ? left > 0
        ? `${left} ${left === 1 ? "file" : "files"} on your storage could not be deleted. You can delete ${left === 1 ? "it" : "them"} there yourself.`
        : "The photo files PixelRoll put on your storage are deleted too."
      : "Your photo files are where they were, on your own storage.",
    "Backups of our database still have a copy for up to 30 days. Then it is gone from there as well.",
  ].map((l) => (brand ? l.replaceAll("PixelRoll", brand) : l));
  const html = htmlShell("Your account is deleted", lines.map((l) => `<p style="margin:0 0 16px;font-size:14px;">${escapeHtml(l)}</p>`).join(""), escapeHtml(brand ? `Sent by ${brand}` : "This is an automated email."));
  return { subject, html, text: lines.join("\n\n") };
};

const TEMPLATES: Record<string, TemplateRenderer> = {
  "account.deletion_code": renderDeletionCode,
  "account.deleted": renderAccountDeleted,
  "auth.magic_link": renderMagicLink,
  "invitation.created": renderInvitationCreated,
  "invitation.accepted": renderInvitationAccepted,
  "storage.connection.reconnect": renderStorageReconnect,
  "storage.copies.damaged": renderCopiesDamaged,
};

/**
 * Render the email for a template key, or null when the key has no
 * registered template. Callers (the provider adapters) MUST treat null as a
 * bounded send failure — never deliver an empty or generic body.
 */
export function renderEmailTemplate(
  templateKey: string,
  templateData: TemplateData,
  opts: TemplateRenderOptions = {},
): RenderedEmail | null {
  const renderer = TEMPLATES[templateKey];
  if (!renderer) return null;
  return renderer(templateData, opts);
}
