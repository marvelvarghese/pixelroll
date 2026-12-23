import px4 from "../../immich-conformance/schemas/immich-px4.json";
import pxi from "../../immich-conformance/schemas/immich-pxi.json";
import { validate } from "../../immich-conformance/validate.mjs";

/** Fails unless a body matches a schema of the pinned Immich release. */
export function expectImmich(schema: string, body: unknown): void {
  expect({ schema, problems: validate({ ...px4.schemas, ...pxi.schemas }, { $ref: `#/components/schemas/${schema}` }, body) }).toEqual({ schema, problems: [] });
}
