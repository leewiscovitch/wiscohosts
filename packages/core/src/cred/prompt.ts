// A password asked on the terminal with no echo, and a credential's `command` split into an argv (it runs with no
// shell).

export interface Terminal {
  input: NodeJS.ReadStream;
  output: NodeJS.WriteStream;
}

// Asks once. On a terminal the typing isn't shown (raw mode: Enter ends, Backspace takes one back, Ctrl+C or
// Ctrl+D gives up); when stdin is no terminal (a pipe), the next line is read, so a script can feed it.
export function askHidden(question: string, t: Terminal): Promise<string> {
  t.output.write(question);
  if (!t.input.isTTY) return readLine(t.input);
  return new Promise((resolve, reject) => {
    let typed = "";
    const done = (fn: () => void): void => {
      t.input.setRawMode(false);
      t.input.pause();
      t.input.off("data", onData);
      t.output.write("\n");
      fn();
    };
    const onData = (chunk: Buffer): void => {
      for (const ch of chunk.toString("utf8")) {
        if (ch === "\r" || ch === "\n") return done(() => resolve(typed));
        if (ch === "\u0003" || ch === "\u0004") return done(() => reject(new Error("cred: ask the password: given up")));
        if (ch === "\u007f" || ch === "\b") typed = typed.slice(0, -1);
        else if (ch >= " ") typed += ch;
      }
    };
    t.input.setRawMode(true);
    t.input.resume();
    t.input.on("data", onData);
  });
}

// One line from a stream that is no terminal; the rest stays unread for the next call.
const buffered = new WeakMap<NodeJS.ReadableStream, string[]>();
function readLine(input: NodeJS.ReadableStream): Promise<string> {
  const queue = buffered.get(input);
  if (queue !== undefined && queue.length > 0) return Promise.resolve(queue.shift()!);
  return new Promise((resolve, reject) => {
    let text = "";
    const finish = (): void => {
      input.off("data", onData);
      input.off("end", onEnd);
      input.pause();
    };
    const onData = (chunk: Buffer | string): void => {
      text += chunk.toString();
      const lines = text.split(/\r?\n/);
      if (lines.length < 2) return;
      finish();
      const rest = lines.slice(1);
      if (rest.at(-1) === "") rest.pop();
      buffered.set(input, rest);
      resolve(lines[0]!);
    };
    const onEnd = (): void => {
      finish();
      if (text === "") reject(new Error("cred: ask the password: no input"));
      else resolve(text);
    };
    input.on("data", onData);
    input.on("end", onEnd);
    input.resume();
  });
}

// Words split as a POSIX shell splits them, with no expansion: blanks separate, '...' is literal, "..." keeps
// blanks and takes \" and \\, a \ outside quotes takes the next character. An open quote is an error.
export function splitCommand(command: string): string[] {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === " " || c === "\t") {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) throw new Error("an open ' quote");
      word += command.slice(i + 1, end);
      i = end;
      inWord = true;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < command.length && command[j] !== '"'; j++) {
        if (command[j] === "\\" && (command[j + 1] === '"' || command[j + 1] === "\\")) j++;
        word += command[j];
      }
      if (j >= command.length) throw new Error('an open " quote');
      i = j;
      inWord = true;
    } else if (c === "\\" && i + 1 < command.length) {
      word += command[++i];
      inWord = true;
    } else {
      word += c;
      inWord = true;
    }
  }
  if (inWord) words.push(word);
  if (words.length === 0) throw new Error("it is empty");
  return words;
}
