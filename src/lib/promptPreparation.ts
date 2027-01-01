// The native window checks this boolean only when it would suspend WebView2.
// The editor may resolve onStaged before the transport receives the message,
// so track both the editor preflight and each independent transport handoff.
// No session ID or message data crosses this boundary.
let active = 0;
const page = globalThis as typeof globalThis & { __marionettePreparingPrompt?: boolean };

export function whilePreparingPrompt<Args extends unknown[], Result>(
  send: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result> {
  return async (...args) => {
    if (++active === 1) page.__marionettePreparingPrompt = true;
    try {
      return await send(...args);
    } finally {
      if (--active === 0) delete page.__marionettePreparingPrompt;
    }
  };
}
