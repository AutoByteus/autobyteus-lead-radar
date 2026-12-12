// The wording of a search's first message to its agent, shared by the backend (which writes it) and the page (which
// shows only the user's sentence from it as the chat's first message, DEC-011).

/** How the launch message starts. */
export const REQUEST_PREFIX = "The user's request: ";
/** How a search started by Lead Radar 1.1.0 began its launch message; its conversations are still shown. */
export const TARGET_PREFIX = "Find leads for this target: ";
/** The line after the request; it and the settings lines that follow are not the user's words. */
export const SETTINGS_HEADING = "Settings for this search:";

/** The user's sentence in a launch message; any other text is returned as it is. */
export const requestOfLaunchMessage = (text: string): string => {
  const prefix = [REQUEST_PREFIX, TARGET_PREFIX].find((candidate) => text.startsWith(candidate));
  if (!prefix) return text;
  const settingsAt = text.indexOf(`\n${SETTINGS_HEADING}`);
  return text.slice(prefix.length, settingsAt === -1 ? undefined : settingsAt).trim();
};
