/**
 * Fixed-capacity O(1) ring buffer for bounded trace event capture.
 *
 * Tracks total events observed and exact evicted (`dropped`) count so causal
 * explain queries can honestly report when history has been evicted.
 */

export interface SequencedRecord {
  readonly seq: number;
}

export class TraceRingBuffer<T extends SequencedRecord> {
  readonly capacity: number;
  private buffer: Array<T | undefined>;
  private head = 0; // index of oldest item when size > 0
  private size = 0;
  private _totalEvents = 0;
  private _droppedEvents = 0;
  private _firstRecordedSeq: number | null = null;
  private _lastRecordedSeq: number | null = null;

  constructor(capacity: number) {
    if (!Number.isFinite(capacity) || capacity < 0) {
      throw new RangeError(`maxTraceEvents must be a non-negative finite number, received ${capacity}`);
    }
    this.capacity = Math.floor(capacity);
    this.buffer = new Array<T | undefined>(this.capacity);
  }

  get length(): number {
    return this.size;
  }

  get totalEvents(): number {
    return this._totalEvents;
  }

  get droppedEvents(): number {
    return this._droppedEvents;
  }

  get oldestSeq(): number | null {
    if (this.size === 0) {
      return null;
    }
    return this.buffer[this.head]?.seq ?? null;
  }

  get newestSeq(): number | null {
    if (this.size === 0) {
      return null;
    }
    const lastIdx = (this.head + this.size - 1) % this.capacity;
    return this.buffer[lastIdx]?.seq ?? null;
  }

  push(item: T): void {
    this._totalEvents += 1;
    if (this._firstRecordedSeq === null) {
      this._firstRecordedSeq = item.seq;
    }
    this._lastRecordedSeq = item.seq;
    if (this.capacity === 0) {
      this._droppedEvents += 1;
      return;
    }
    if (this.size < this.capacity) {
      const insertIdx = (this.head + this.size) % this.capacity;
      this.buffer[insertIdx] = item;
      this.size += 1;
    } else {
      // Overwrite oldest item
      this.buffer[this.head] = item;
      this.head = (this.head + 1) % this.capacity;
      this._droppedEvents += 1;
    }
  }

  toArray(): T[] {
    const out: T[] = [];
    for (let i = 0; i < this.size; i++) {
      const item = this.buffer[(this.head + i) % this.capacity];
      if (item !== undefined) {
        out.push(item);
      }
    }
    return out;
  }

  /**
   * Returns events in chronological order filtered by `sinceSeq` (strictly greater)
   * and bounded by `limit`.
   *
   * - Without `sinceSeq`: returns up to the most recent `limit` events.
   * - With `sinceSeq`: returns up to the first `limit` events strictly after `sinceSeq`
   *   so incremental polling/pagination does not skip events.
   */
  query(options?: { limit?: number; sinceSeq?: number }): T[] {
    const all = this.toArray();
    const sinceSeq = options?.sinceSeq;
    const limit = options?.limit;

    const filtered =
      sinceSeq !== undefined ? all.filter((item) => item.seq > sinceSeq) : all;

    if (limit === undefined) {
      return filtered;
    }
    const safeLimit = Math.max(0, Math.floor(limit));
    if (safeLimit === 0) {
      return [];
    }
    if (sinceSeq !== undefined) {
      return filtered.slice(0, safeLimit);
    }
    return filtered.slice(-safeLimit);
  }

  /**
   * Binary search by strictly increasing `seq`. O(log N).
   */
  findBySeq(seq: number): T | undefined {
    let lo = 0;
    let hi = this.size - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const item = this.buffer[(this.head + mid) % this.capacity];
      if (item === undefined) {
        return undefined;
      }
      if (item.seq === seq) {
        return item;
      }
      if (item.seq < seq) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return undefined;
  }

  /**
   * Checks whether `seq` was previously recorded in this buffer window and has since been evicted.
   */
  isEvicted(seq: number): boolean {
    if (this._droppedEvents === 0 || this._firstRecordedSeq === null) {
      return false;
    }
    const oldest = this.oldestSeq;
    if (oldest === null) {
      // capacity === 0 and at least one event was dropped
      return (
        seq >= this._firstRecordedSeq &&
        this._lastRecordedSeq !== null &&
        seq <= this._lastRecordedSeq
      );
    }
    return seq >= this._firstRecordedSeq && seq < oldest;
  }

  clear(): void {
    this.buffer = new Array<T | undefined>(this.capacity);
    this.head = 0;
    this.size = 0;
    this._totalEvents = 0;
    this._droppedEvents = 0;
    this._firstRecordedSeq = null;
    this._lastRecordedSeq = null;
  }
}
