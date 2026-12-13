import net from "node:net";
import tls from "node:tls";

export interface NntpOptions {
  host: string;
  port: number;
  tls: boolean;
  starttls?: boolean;
  /** Additional trust roots for private deployments/tests; certificate checks remain enabled. */
  ca?: string | Buffer;
  username: string;
  password: string;
}
export class NntpError extends Error {
  constructor(
    readonly code: number,
    readonly operation = "command",
  ) {
    super(`NNTP ${operation} failed (${code})`);
  }
}

/** Sequential NNTP transport with bounded buffering, dot unstuffing and idle timeout. */
export class NntpClient {
  private socket: net.Socket;
  private buffer = "";
  private failure: Error | undefined;
  private operation = "greeting";
  private overviewCommand: "OVER" | "XOVER" = "OVER";
  private waiter:
    { resolve: () => void; reject: (e: Error) => void } | undefined;

  constructor(private options: NntpOptions) {
    if (options.tls && options.starttls)
      throw new Error("Choose either implicit TLS or STARTTLS");
    this.socket = options.tls
      ? tls.connect(this.tlsOptions())
      : net.connect({ host: options.host, port: options.port });
    this.attach(this.socket);
  }
  private tlsOptions(): tls.ConnectionOptions {
    return {
      host: this.options.host,
      port: this.options.port,
      servername: net.isIP(this.options.host) ? undefined : this.options.host,
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
      ca: this.options.ca,
      checkServerIdentity: (_hostname, cert) =>
        tls.checkServerIdentity(this.options.host, cert),
    };
  }
  private onData = (data: Buffer) => {
    this.buffer += data.toString("latin1");
    if (this.buffer.length > 16 * 1024 * 1024) {
      this.socket.destroy(new Error("NNTP response too large"));
      return;
    }
    this.waiter?.resolve();
    this.waiter = undefined;
  };
  private onError = (error: Error) => this.fail(error);
  private onClose = () => this.fail(new Error("NNTP connection closed"));
  private attach(socket: net.Socket) {
    socket.setTimeout(30000, () =>
      socket.destroy(new Error("NNTP connection timed out")),
    );
    socket.on("data", this.onData);
    socket.on("error", this.onError);
    socket.on("close", this.onClose);
  }
  private async upgrade() {
    this.send("STARTTLS");
    await this.response([382]);
    // No plaintext response bytes may cross the TLS boundary (RFC 4642).
    if (this.buffer.length)
      throw new Error("Unexpected plaintext after NNTP STARTTLS");
    const plain = this.socket;
    plain.off("data", this.onData);
    plain.off("error", this.onError);
    plain.off("close", this.onClose);
    plain.setTimeout(0);
    const secure = tls.connect({ ...this.tlsOptions(), socket: plain });
    this.socket = secure;
    this.attach(secure);
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        secure.off("secureConnect", ready);
        secure.off("error", failed);
        secure.off("close", closed);
      };
      const ready = () => {
        cleanup();
        resolve();
      };
      const failed = (error: Error) => {
        cleanup();
        reject(error);
      };
      const closed = () => failed(new Error("NNTP TLS negotiation closed"));
      secure.once("secureConnect", ready);
      secure.once("error", failed);
      secure.once("close", closed);
    });
    this.overviewCommand = "OVER";
  }
  private fail(error: Error) {
    this.failure ??= error;
    this.waiter?.reject(error);
    this.waiter = undefined;
  }
  close() {
    this.socket.destroy();
  }
  private async multiline(maxBytes: number, maxLines = 200000) {
    const lines: string[] = [];
    let bytes = 0;
    for (;;) {
      const value = await this.line();
      if (value === ".") return lines;
      bytes += value.length + 2;
      if (bytes > maxBytes || lines.length >= maxLines)
        throw new Error("NNTP response exceeds limit");
      lines.push(value.startsWith("..") ? value.slice(1) : value);
    }
  }
  async read(id: string, part: "HEAD" | "BODY" | "ARTICLE") {
    if (id.length > 998 || !/^[^\s<>]+@[^\s<>]+$/.test(id))
      throw new Error("Invalid message ID");
    this.send(`${part} <${id}>`);
    const response = await this.response([
      part === "HEAD" ? 221 : part === "BODY" ? 222 : 220,
      430,
    ]);
    if (response.code === 430) return null;
    return this.multiline(part === "BODY" ? 10 * 1024 * 1024 : 256 * 1024);
  }
  /** No automatic retry: a lost final response leaves delivery uncertain. */
  async post(article: string) {
    if (
      article.length > 128 * 1024 ||
      /[^\x01-\xff]/.test(article) ||
      /(?<!\r)\n|\r(?!\n)/.test(article) ||
      !article.includes("\r\n\r\n") ||
      article.split("\r\n").some((line) => line.length > 998)
    )
      throw new Error("Invalid outgoing article");
    this.send("POST");
    await this.response([340]);
    this.socket.write(
      article.replace(/(^|\r\n)\./g, "$1..") + "\r\n.\r\n",
      "latin1",
    );
    await this.response([240]);
  }
  private async line(): Promise<string> {
    for (;;) {
      if (this.failure) throw this.failure;
      const end = this.buffer.indexOf("\r\n");
      if (end > 128 * 1024 || (end < 0 && this.buffer.length > 128 * 1024))
        throw new Error("NNTP line too long");
      if (end >= 0) {
        const line = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 2);
        return line;
      }
      await new Promise<void>((resolve, reject) => {
        this.waiter = { resolve, reject };
      });
    }
  }
  private async response(accepted: number[]) {
    const line = await this.line();
    const match = /^(\d{3})(?: |$)/.exec(line);
    if (!match) throw new Error("Malformed NNTP response");
    const code = Number(match[1]);
    if (!accepted.includes(code)) throw new NntpError(code, this.operation);
    return { code, line };
  }
  private send(command: string) {
    if (/[\r\n\0]/.test(command) || command.length > 4096)
      throw new Error("Invalid NNTP command");
    if (this.failure) throw this.failure;
    // Record only the command name, never credentials or other arguments.
    this.operation = command.startsWith("AUTHINFO ")
      ? command.split(" ").slice(0, 2).join(" ")
      : command.split(" ")[0]!;
    this.socket.write(command + "\r\n", "latin1");
  }
  async authenticate(username: string, password: string) {
    try {
      await this.response([200, 201]);
      if (this.options.starttls) await this.upgrade();
      if (username) {
        this.send(`AUTHINFO USER ${username}`);
        const reply = await this.response([281, 381]);
        if (reply.code === 381) {
          this.send(`AUTHINFO PASS ${password}`);
          await this.response([281]);
        }
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }
  async group(name: string): Promise<{ low: number; high: number }> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9.+_-]*$/.test(name))
      throw new Error("Invalid newsgroup");
    this.send(`GROUP ${name}`);
    const reply = await this.response([211]);
    const [, count, first, last] = reply.line.split(/\s+/);
    const low = Number(first),
      high = Number(last);
    if (
      ![Number(count), low, high].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      )
    )
      throw new Error("Invalid group bounds");
    return { low, high };
  }
  async overview(first: number, last: number): Promise<string[]> {
    if (
      !Number.isSafeInteger(first) ||
      !Number.isSafeInteger(last) ||
      first < 1 ||
      last < first ||
      last - first >= 5000
    )
      throw new Error("Invalid article range");
    this.send(`${this.overviewCommand} ${first}-${last}`);
    let reply = await this.response(
      this.overviewCommand === "OVER" ? [224, 423, 400, 500, 501] : [224, 423],
    );
    // PureUsenet uses 400 for this unsupported command. Other 400 replies
    // can mean service shutdown: do not treat all of them as a fallback signal.
    if (
      reply.code === 400 &&
      !/^400\s+Unrecognized command[.!]?\s*$/i.test(reply.line)
    ) {
      throw new NntpError(reply.code, this.operation);
    }
    if (reply.code === 400 || reply.code === 500 || reply.code === 501) {
      this.overviewCommand = "XOVER";
      this.send(`XOVER ${first}-${last}`);
      reply = await this.response([224, 423]);
    }
    if (reply.code === 423) return [];
    const lines: string[] = [];
    let bytes = 0;
    for (;;) {
      const line = await this.line();
      if (line === ".") return lines;
      bytes += line.length;
      if (bytes > 16 * 1024 * 1024 || lines.length >= 5000)
        throw new Error("NNTP overview exceeds limit");
      const unstuffed = line.startsWith("..") ? line.slice(1) : line;
      const article = Number(unstuffed.split("\t", 1)[0]);
      if (!Number.isSafeInteger(article) || article < first || article > last)
        throw new Error("NNTP returned an article outside the requested range");
      lines.push(unstuffed);
    }
  }
}
