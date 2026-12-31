/** Shell-owned command words. No feature may use one as a command or alias. */
export const RESERVED_WORDS = ["HELP", "GO", "MENU", "LAYOUT", "LOGOUT", "SET", "REFRESH", "CLEAR", "CLR"] as const;

export type ReservedWord = (typeof RESERVED_WORDS)[number];

/** True when `word` (any case) is a reserved shell command. */
export function isReserved(word: string): word is ReservedWord {
  return (RESERVED_WORDS as readonly string[]).includes(word.toUpperCase());
}

/** HELP topic that shows only the Keys section. No feature may use it as a command or alias. */
export const HELP_KEYS_TOPIC = "KEYS";

/** Layout subcommands. A layout cannot be called one of these. */
export const LAYOUT_SUBCOMMANDS = ["SAVE", "DELETE", "RESET"] as const;

/** True when a feature may not use `word` (any case): a shell command or the KEYS help topic. */
export function isReservedForFeature(word: string): boolean {
  return isReserved(word) || word.toUpperCase() === HELP_KEYS_TOPIC;
}
