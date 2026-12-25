/** JSON with comments and trailing commas, as Bun reads it. Throws where it does not parse. */
export const jsoncOf = (text: string): unknown => Bun.JSONC.parse(text);
