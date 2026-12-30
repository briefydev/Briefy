// Why a line's sent pictures were refused. `turn.run` refuses them before any turn begins, so the bus never carries
// these: the client that sent the line says them itself (`ui/client.ts saidOnTheBus`).
export const TOO_MANY_PICTURES = 'a line carries at most';
export const PICTURES_TOO_LARGE = 'the pictures are too large to send together: send fewer, or smaller ones';
export const NOT_A_PICTURE = 'one of the pictures is not a JPEG or PNG image';
export const PICTURES_NOT_KEPT = 'the pictures could not be kept';

/** Whether a `turn.run` refusal is one of these. */
export const refusedPictures = (error: string): boolean => [TOO_MANY_PICTURES, PICTURES_TOO_LARGE, NOT_A_PICTURE, PICTURES_NOT_KEPT].some((why) => error.startsWith(why));
