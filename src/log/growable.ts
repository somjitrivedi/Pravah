type NumericArray = Float64Array | Uint32Array | Int32Array | Int8Array;

interface NumericArrayConstructor<T extends NumericArray> {
  new (length: number): T;
}

export class Growable<T extends NumericArray> {
  data: T;
  length = 0;
  private readonly ctor: NumericArrayConstructor<T>;
  private readonly fill: number;

  constructor(ctor: NumericArrayConstructor<T>, fill = 0, capacity = 1024) {
    this.ctor = ctor;
    this.fill = fill;
    this.data = new ctor(capacity);
    if (fill !== 0) this.data.fill(fill);
  }

  private ensure(capacity: number): void {
    if (capacity <= this.data.length) return;
    let size = this.data.length * 2;
    while (size < capacity) size *= 2;
    const next = new this.ctor(size);
    if (this.fill !== 0) next.fill(this.fill);
    (next as Float64Array).set(this.data as ArrayLike<number>);
    this.data = next;
  }

  push(value: number): void {
    if (this.length === this.data.length) this.ensure(this.length + 1);
    this.data[this.length++] = value;
  }

  set(index: number, value: number): void {
    if (index >= this.data.length) this.ensure(index + 1);
    this.data[index] = value;
    if (index >= this.length) this.length = index + 1;
  }

  padTo(length: number): void {
    if (length > this.length) {
      this.ensure(length);
      this.length = length;
    }
  }

  get(index: number): number {
    return this.data[index]!;
  }

  toArray(): T {
    return this.data.slice(0, this.length) as T;
  }
}

export class Interner {
  readonly values: string[] = [];
  private readonly index = new Map<string, number>();

  intern(value: string): number {
    let code = this.index.get(value);
    if (code === undefined) {
      code = this.values.length;
      this.values.push(value);
      this.index.set(value, code);
    }
    return code;
  }

  lookup(value: string): number | undefined {
    return this.index.get(value);
  }

  get size(): number {
    return this.values.length;
  }
}
