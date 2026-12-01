export interface XmlHandler {
  open(name: string, attributes: Record<string, string>, selfClosing: boolean): void;
  close(name: string): void;
}

const ENTITY = /&(?:(lt|gt|amp|quot|apos)|#(\d+)|#x([0-9a-fA-F]+));/g;
const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeEntities(value: string): string {
  if (!value.includes('&')) return value;
  return value.replace(ENTITY, (whole, named: string | undefined, dec: string | undefined, hex: string | undefined) => {
    if (named) return NAMED[named]!;
    const code = dec !== undefined ? Number(dec) : parseInt(hex!, 16);
    return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
  });
}

interface Tag {
  end: number;
  name: string;
  attributes: Record<string, string>;
  selfClosing: boolean;
}

function isSpace(c: number): boolean {
  return c === 32 || c === 10 || c === 13 || c === 9;
}

function readTag(buf: string, lt: number): Tag | null {
  const n = buf.length;
  let i = lt + 1;
  while (i < n) {
    const c = buf.charCodeAt(i);
    if (isSpace(c) || c === 47 || c === 62) break;
    i++;
  }
  if (i >= n) return null;
  const name = buf.slice(lt + 1, i);
  const attributes: Record<string, string> = {};
  for (;;) {
    while (i < n && isSpace(buf.charCodeAt(i))) i++;
    if (i >= n) return null;
    const c = buf.charCodeAt(i);
    if (c === 62) return { end: i, name, attributes, selfClosing: false };
    if (c === 47) {
      if (i + 1 >= n) return null;
      if (buf.charCodeAt(i + 1) === 62) return { end: i + 1, name, attributes, selfClosing: true };
      throw new Error(`malformed tag <${name}>`);
    }
    const eq = buf.indexOf('=', i);
    if (eq < 0) return null;
    const key = buf.slice(i, eq).trim();
    if (key === '' || /[\s<>/]/.test(key)) throw new Error(`malformed attribute in <${name}>`);
    i = eq + 1;
    while (i < n && isSpace(buf.charCodeAt(i))) i++;
    if (i >= n) return null;
    const quote = buf.charCodeAt(i);
    if (quote !== 34 && quote !== 39) throw new Error(`malformed attribute ${key} in <${name}>`);
    const close = buf.indexOf(quote === 34 ? '"' : "'", i + 1);
    if (close < 0) return null;
    attributes[key] = decodeEntities(buf.slice(i + 1, close));
    i = close + 1;
  }
}

export class XmlTokenizer {
  private buffer = '';
  private readonly handler: XmlHandler;
  private depth = 0;

  constructor(handler: XmlHandler) {
    this.handler = handler;
  }

  push(chunk: string): void {
    this.buffer = this.buffer.length === 0 ? chunk : this.buffer + chunk;
    const buf = this.buffer;
    let pos = 0;
    for (;;) {
      const lt = buf.indexOf('<', pos);
      if (lt < 0) {
        pos = buf.length;
        break;
      }
      pos = lt;
      if (buf.startsWith('<!--', lt)) {
        const end = buf.indexOf('-->', lt + 4);
        if (end < 0) break;
        pos = end + 3;
      } else if (buf.startsWith('<![CDATA[', lt)) {
        const end = buf.indexOf(']]>', lt + 9);
        if (end < 0) break;
        pos = end + 3;
      } else if (buf.startsWith('<?', lt)) {
        const end = buf.indexOf('?>', lt + 2);
        if (end < 0) break;
        pos = end + 2;
      } else if (buf.startsWith('<!', lt)) {
        const end = buf.indexOf('>', lt + 2);
        if (end < 0) break;
        pos = end + 1;
      } else if (buf.charCodeAt(lt + 1) === 47) {
        const end = buf.indexOf('>', lt + 2);
        if (end < 0) break;
        this.depth--;
        this.handler.close(buf.slice(lt + 2, end).trim());
        pos = end + 1;
      } else {
        const tag = readTag(buf, lt);
        if (!tag) break;
        if (!tag.selfClosing) this.depth++;
        this.handler.open(tag.name, tag.attributes, tag.selfClosing);
        pos = tag.end + 1;
      }
    }
    this.buffer = pos >= buf.length ? '' : buf.slice(pos);
  }

  end(): void {
    if (this.buffer.trim().length > 0 && this.buffer.includes('<')) throw new Error('truncated XML document');
    if (this.depth !== 0) throw new Error(`truncated XML document: ${this.depth} unclosed element(s)`);
  }
}
