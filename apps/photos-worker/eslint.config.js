import config from "../../tooling/eslint/index.js";

// Tenancy (design §1.5, PX-10): D1 has no row-level security, so this worker
// never writes SQL. Every query goes through @saas/photos-db, which binds the
// tenant from an authenticated context. Calling a D1 method here is an error.
// `exec` is also RegExp.prototype.exec: only a D1 `exec` (not on a `*_RE` pattern) is flagged.
const RAW_SQL =
  "CallExpression[callee.property.name=/^(prepare|batch|dump)$/], CallExpression[callee.property.name='exec']:not([callee.object.name=/_RE$/])";
// The base config's no-restricted-syntax entries, kept: this rule replaces the list.
const baseRestricted = config.flatMap((c) => c.rules?.["no-restricted-syntax"]?.slice(1) ?? []);

export default [
  ...config,
  {
    files: ["src/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...baseRestricted,
        {
          selector: RAW_SQL,
          message:
            "No raw D1 calls in a photos worker: go through @saas/photos-db (indexScope/controlScope), which scopes every query by tenant.",
        },
      ],
    },
  },
];
