export function buildExtension(options?: { readonly fallbackDir?: string }): {
  readonly out: string;
  readonly firefox: string;
  readonly safari: string;
  readonly stamp: string;
  readonly fresh: boolean;
};
