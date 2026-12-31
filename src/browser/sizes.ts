// Sizes the daemon's socket shares with the side panel, which cannot load the socket's own module.
const MB = 1_048_576;
const MAX_MB = 16;
/** The largest text message taken (T3): a page's snapshot is well under it, and anything past it is not a message. */
export const MAX_TEXT = MAX_MB * MB;
/** One line's pictures from a window of Briefy's on this machine, in base64 characters: one message of this socket,
 *  less a megabyte for the line's words and the JSON around them. A relayed line keeps the relay's own cap. */
export const LOCAL_PICTURE_CHARS = MAX_TEXT - MB;
/** At most this many pictures ride one line, as a dropped line's do (`front-images.ts MAX_IMAGES`). */
export const PICTURES_PER_LINE = 4;
