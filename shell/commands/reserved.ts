/** Shell-owned command words. No feature may use one as a command or alias. */
export const RESERVED_WORDS = ["HELP", "GO", "MENU", "LAYOUT", "LOGOUT", "SET"] as const;

export type ReservedWord = (typeof RESERVED_WORDS)[number];

/** True when `word` (any case) is a reserved shell command. */
export function isReserved(word: string): word is ReservedWord {
  return (RESERVED_WORDS as readonly string[]).includes(word.toUpperCase());
}
