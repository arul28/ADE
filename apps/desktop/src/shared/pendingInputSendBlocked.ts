// Its own module: error reporting (`sentry/expectedFailure`) matches this
// sentence, and the web client loads error reporting at startup. The rest of
// `./pendingInputAnswers` needs the Mac screen contract and what it imports.

/**
 * The exact sentence every surface uses when a send is refused because a card
 * is still open.
 *
 * One string, because the host refuses with it and the renderer pre-empts that
 * refusal with its own copy — two copies of a user-visible sentence drift, and
 * the drift shows up as the composer saying one thing and the transcript
 * another for the same block.
 */
export const PENDING_INPUT_SEND_BLOCKED_MESSAGE =
  "Answer or decline the pending request before sending another message.";
