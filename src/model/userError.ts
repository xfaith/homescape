/** An error whose message is translated and meant for the user. Every other message is for developers. */
export class UserError extends Error {}

/** The message to show: the error's own one when it is meant for the user, else `fallback`; the details go to the console */
export function errorText(error: unknown, fallback: string): string {
  if (error instanceof UserError) return error.message
  console.warn(error)
  return fallback
}
