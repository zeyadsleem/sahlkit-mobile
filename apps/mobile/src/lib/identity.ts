import identityJson from "./identity.json";

/** Per-project identity tokens (docs/identity.md). create-sahlkit --preset
 * rewrites identity.json; components read tokens, never raw brand colors. */
export const identity = identityJson;
