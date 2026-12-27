export const stickyNotePalette = [
  { name: "Yellow", value: "#FFF1A8" },
  { name: "Pink", value: "#FFE0E6" },
  { name: "Blue", value: "#DCE7FF" },
  { name: "Green", value: "#D8F3DC" },
] as const;

export type StickyNoteColor = (typeof stickyNotePalette)[number]["value"];

export const defaultStickyNoteColor = stickyNotePalette[0].value;
