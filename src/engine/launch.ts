// Draw the saved picture before loading the live client's modules or connecting to its daemon.
import { previewScreen } from './preview.js';

export const launchClient = async (o: { readonly host?: string }): Promise<void> => {
  const preview = o.host === undefined ? previewScreen() : null;
  try {
    const { openClient } = await import('../open.js');
    await openClient(o, preview);
  } finally {
    preview?.close();
  }
};
