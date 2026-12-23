import { pictureStore } from "./picture-store";

/** The pictures this tab has read, for as long as one person is signed in. */
export const pictures = pictureStore();
export const forgetPictures = (): void => pictures.clear();
