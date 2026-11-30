// npm run mail:sink: a local SMTP server that prints every message instead of sending it.
// Add a mail account with provider "Any SMTP server", host 127.0.0.1, port 2525 (or PORT), secure off, any user/password.
import { SmtpSink } from "@wexmira/mail";

const sink = new SmtpSink();
const port = await sink.listen(Number(process.env.PORT ?? 2525));
console.log(`[mail-sink] SMTP on 127.0.0.1:${port}; nothing leaves this machine`);
let shown = 0;
setInterval(() => {
  for (; shown < sink.messages.length; shown++) {
    const m = sink.messages[shown];
    console.log(`[mail-sink] #${shown + 1} to ${m.to.join(", ")}: ${m.headers.subject ?? ""}`);
  }
}, 500);
